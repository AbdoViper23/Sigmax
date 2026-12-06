//! Interop: the enclave's own code against the real vault contract.
//!
//! A leader seals a signal to the enclave and commits it on-chain. The enclave
//! reads the record, decrypts the signal, checks it against the leader-bound
//! commitment the Signal Registry derived, reads the vault, the pool and the
//! oracle, sizes the trade and signs. The test then submits exactly what a
//! relayer would submit, with the expiry the enclave chose, and the Soroban
//! host runs the vault's `__check_auth` on it. If the enclave's commitment, XDR
//! payload, swap message or sizing drifted from the contracts, this fails.
//!
//! The Soroban test host is not `Send`, so the enclave's chain reader cannot
//! wrap it. Before every enclave call the test copies what a real reader would
//! see, through the contracts' own view functions, into the in-memory chain
//! the enclave reads (`chain::MemoryChain`). The pool's quote is the
//! constant-product formula `MockPool` itself uses, and is checked against the
//! pool's `estimate_swap`.
//!
//! The run is a capped entry followed by a full exit: the entry is held to the
//! vault's USD cap and uses up its daily count and volume, and the exit still
//! sells the whole position back into the funding asset, past the share cap,
//! the USD cap and the spent daily limits.

use std::{collections::BTreeMap, sync::Arc};

use k256::PublicKey;
use sha2::{Digest, Sha256};
use sigmax_enclave::{
    api::{AuthorizeRequest, AuthorizeResponse, Enclave, ProofOut, SubmitSignalRequest},
    chain::{LedgerSnap, MemoryChain, MemoryState, VaultConfigSnap, VaultRead, VaultState},
    deployment::{Pinned, PinnedAsset, PinnedContracts, PinnedVenue, PinnedWasm},
    ecies,
    keys::EnclaveKeys,
    signal,
    sizing::{
        AssetSnap, OracleSnapshot, Plan, PolicySnap, PoolSnapshot, PricePoint, SignalRecordSnap,
        SizingConfig, TradeMark, VaultSnapshot, VenueSnap,
    },
};
use sigmax_enclave_registry::EnclaveRegistry;
use sigmax_signal_registry::{SignalRegistry, SignalRegistryClient};
use sigmax_test_mocks::{
    register_enclave_keys, MockOracle, MockOracleClient, MockPool, MockPoolClient,
};
use sigmax_types::{AssetConfig, OracleAsset, Policy, SwapProof, VaultConfig, Venue};
use sigmax_vault::{Vault, VaultClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    xdr::{self},
    Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val,
};

const TESTNET: &str = "Test SDF Network ; September 2015";
const ONE: i128 = 10_000_000;
/// Ledger time once the enclave keys are registered.
const T0: u64 = 1_800_000_000;
/// The registries' governance timelock (the Testnet value).
const TIMELOCK_SECS: u64 = 60;
const USDC_PRICE: i128 = 100_000_000_000_000;
const XLM_PRICE: i128 = 14_000_000_000_000;
/// The vault code the enclave is pinned to. Natively registered test
/// contracts have no Wasm, so the mirror reports this hash for the vault.
const VAULT_WASM: [u8; 32] = [0x5a; 32];

fn strkey(a: &Address) -> String {
    let s = a.to_string();
    let mut buf = vec![0u8; s.len() as usize];
    s.copy_into_slice(&mut buf);
    String::from_utf8(buf).unwrap()
}

fn sc<T: IntoVal<Env, Val>>(env: &Env, v: T) -> xdr::ScVal {
    xdr::ScVal::try_from_val(env, &v.into_val(env)).unwrap()
}

/// The chain, the enclave and the leader, as a relayer would see them.
struct World {
    env: Env,
    usdc: Address,
    xlm: Address,
    pool: Address,
    signals: Address,
    oracle: Address,
    vault: Address,
    leader: Address,
    leader_g: String,
    enclave: Enclave,
    /// What the enclave reads: a copy of the test chain, refreshed before each call.
    chain: Arc<MemoryChain>,
    encryption: [u8; 65],
}

impl World {
    /// Tokens, a deep 1% pool priced at the oracle, the oracle, both
    /// registries (enclave keys registered through the timelock), and a vault
    /// funded with 4,000 USDC that follows `leader`.
    fn new() -> Self {
        let env = Env::default();
        env.ledger().with_mut(|l| {
            l.timestamp = T0 - TIMELOCK_SECS;
            l.sequence_number = 5_000;
            l.network_id = Sha256::digest(TESTNET.as_bytes()).into();
            l.min_persistent_entry_ttl = 1_000_000;
            l.min_temp_entry_ttl = 1_000;
            l.max_entry_ttl = 3_110_400;
        });
        env.mock_all_auths();

        let issuer = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(issuer.clone())
            .address();
        let xlm = env.register_stellar_asset_contract_v2(issuer).address();
        let pool = env.register(
            MockPool,
            (soroban_sdk::vec![&env, usdc.clone(), xlm.clone()], 100u32),
        );
        StellarAssetClient::new(&env, &usdc).mint(&pool, &(1_000_000 * ONE));
        StellarAssetClient::new(&env, &xlm).mint(&pool, &(7_142_857 * ONE));
        let oracle = env.register(MockOracle, (14u32,));
        let oracle_client = MockOracleClient::new(&env, &oracle);
        oracle_client.set_price(
            &OracleAsset::Other(Symbol::new(&env, "USDC")),
            &USDC_PRICE,
            &T0,
        );
        oracle_client.set_price(
            &OracleAsset::Other(Symbol::new(&env, "XLM")),
            &XLM_PRICE,
            &T0,
        );
        let admin = Address::generate(&env);
        let signals = env.register(SignalRegistry, (admin.clone(), TIMELOCK_SECS));
        let registry = env.register(EnclaveRegistry, (admin, TIMELOCK_SECS));

        // The enclave, pinned to this deployment and registered on-chain by its public keys.
        let pinned = Pinned {
            network_passphrase: TESTNET.into(),
            rpc_url: "http://127.0.0.1:8000".into(),
            admin: "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO".into(),
            wasm: PinnedWasm {
                vault: hex::encode(VAULT_WASM),
            },
            contracts: PinnedContracts {
                signal_registry: strkey(&signals),
                enclave_registry: strkey(&registry),
                // No factory in this test: the vault below is registered directly.
                vault_factory: strkey(&Address::generate(&env)),
            },
            oracle: strkey(&oracle),
            assets: BTreeMap::from([
                (
                    "USDC".to_string(),
                    PinnedAsset {
                        token: strkey(&usdc),
                        decimals: 7,
                    },
                ),
                (
                    "XLM".to_string(),
                    PinnedAsset {
                        token: strkey(&xlm),
                        decimals: 7,
                    },
                ),
            ]),
            venues: vec![PinnedVenue {
                pool: strkey(&pool),
                tokens: vec![strkey(&usdc), strkey(&xlm)],
                fee_bps: 100,
            }],
        };
        let chain = Arc::new(MemoryChain::new(MemoryState {
            ledger: LedgerSnap {
                sequence: 0,
                timestamp: 0,
            },
            records: BTreeMap::new(),
            vaults: BTreeMap::new(),
            pools: vec![],
            oracle: OracleSnapshot {
                decimals: 0,
                prices: BTreeMap::new(),
            },
            estimate: None,
            fail: None,
        }));
        let enclave = Enclave::new(
            EnclaveKeys::generate(),
            TESTNET,
            SizingConfig::default(),
            pinned,
            chain.clone(),
        );
        let keys = enclave.keys();
        let signing: [u8; 32] = hex::decode(&keys.signing_key).unwrap().try_into().unwrap();
        let encryption: [u8; 65] = hex::decode(&keys.encryption_key)
            .unwrap()
            .try_into()
            .unwrap();
        register_enclave_keys(
            &env,
            &registry,
            &BytesN::from_array(&env, &signing),
            &BytesN::from_array(&env, &encryption),
        );
        assert_eq!(env.ledger().timestamp(), T0);

        let leader_secret = [9u8; 32];
        let leader_g = stellar_strkey::ed25519::PublicKey(
            ed25519_dalek::SigningKey::from_bytes(&leader_secret)
                .verifying_key()
                .to_bytes(),
        )
        .to_string()
        .as_str()
        .to_owned();
        let leader = Address::from_str(&env, &leader_g);
        let policy = Policy {
            leader: leader.clone(),
            assets: soroban_sdk::vec![
                &env,
                AssetConfig {
                    token: usdc.clone(),
                    symbol: Symbol::new(&env, "USDC"),
                    decimals: 7
                },
                AssetConfig {
                    token: xlm.clone(),
                    symbol: Symbol::new(&env, "XLM"),
                    decimals: 7
                },
            ],
            venues: soroban_sdk::vec![
                &env,
                Venue {
                    pool: pool.clone(),
                    tokens: soroban_sdk::vec![&env, usdc.clone(), xlm.clone()]
                }
            ],
            funding_asset: usdc.clone(),
            max_trade_bps: 5_000,
            max_trade_usd: 1_000 * ONE,
            // One entry of at most the trade cap per day.
            max_daily_usd: 1_000 * ONE,
            max_daily_trades: 1,
            max_slippage_bps: 250,
            max_signal_age_secs: 3_600,
            max_oracle_age_secs: 900,
            expires_at: T0 + 86_400,
        };
        let config = VaultConfig {
            enclave_registry: registry,
            signal_registry: signals.clone(),
            oracle: oracle.clone(),
        };
        let vault = env.register(Vault, (Address::generate(&env), config, policy.clone()));
        StellarAssetClient::new(&env, &usdc).mint(&vault, &(4_000 * ONE));
        assert_eq!(VaultClient::new(&env, &vault).policy(), policy);
        env.set_auths(&[]);

        Self {
            env,
            usdc,
            xlm,
            pool,
            signals,
            oracle,
            vault,
            leader,
            leader_g,
            enclave,
            chain,
            encryption,
        }
    }

    fn vault_client(&self) -> VaultClient<'_> {
        VaultClient::new(&self.env, &self.vault)
    }

    fn balance(&self, token: &Address) -> i128 {
        TokenClient::new(&self.env, token).balance(&self.vault)
    }

    /// Leader: seal `plaintext` to the registered key and commit it. Relayer:
    /// hand the enclave the ciphertext and the on-chain record. Returns the
    /// commitment the registry derived.
    fn commit(&self, plaintext: &str) -> [u8; 32] {
        let env = &self.env;
        let ciphertext = ecies::encrypt(
            &PublicKey::from_sec1_bytes(&self.encryption).unwrap(),
            plaintext.as_bytes(),
            None,
        );
        let inner = signal::inner_hash(plaintext.as_bytes());
        let ciphertext_hash: [u8; 32] = Sha256::digest(&ciphertext).into();

        env.mock_all_auths();
        let registry = SignalRegistryClient::new(env, &self.signals);
        let derived = registry.commit(
            &self.leader,
            &BytesN::from_array(env, &inner),
            &BytesN::from_array(env, &ciphertext_hash),
        );
        env.set_auths(&[]);
        // The enclave derives the same id the registry stored the record under.
        let leader_key = signal::account_key(&self.leader_g).unwrap();
        let commitment = signal::commitment(&leader_key, &inner).unwrap();
        assert_eq!(derived.to_array(), commitment);

        let record = registry.get(&derived).unwrap();
        assert_eq!(record.ciphertext_hash.to_array(), ciphertext_hash);

        // Relayer: hand the enclave the commitment and the ciphertext. The
        // enclave reads the record itself.
        self.mirror(&commitment);
        self.enclave
            .submit_signal(SubmitSignalRequest {
                commitment: hex::encode(commitment),
                ciphertext: hex::encode(&ciphertext),
            })
            .unwrap();
        commitment
    }

    /// Copy what a chain reader would see into the enclave's chain: the
    /// ledger, every Signal Registry record of `commitment`, the vault, the
    /// pool and the oracle, each through the contracts' own view functions.
    fn mirror(&self, commitment: &[u8; 32]) {
        let env = &self.env;
        let record = SignalRegistryClient::new(env, &self.signals)
            .get(&BytesN::from_array(env, commitment))
            .map(|r| SignalRecordSnap {
                leader: strkey(&r.leader),
                seq: r.seq,
                ledger: r.ledger,
                timestamp: r.timestamp,
                ciphertext_hash: hex::encode(r.ciphertext_hash.to_array()),
            });
        let config = self.vault_client().config();
        let vault = VaultRead {
            wasm_hash: Some(VAULT_WASM),
            state: Ok(VaultState {
                snapshot: self.snapshot(commitment),
                config: VaultConfigSnap {
                    enclave_registry: strkey(&config.enclave_registry),
                    signal_registry: strkey(&config.signal_registry),
                    oracle: strkey(&config.oracle),
                },
            }),
        };
        let pool = MockPoolClient::new(env, &self.pool);
        let oracle = MockOracleClient::new(env, &self.oracle);
        let price = |symbol: &str| {
            let p = oracle
                .lastprice(&OracleAsset::Other(Symbol::new(env, symbol)))
                .unwrap();
            (
                symbol.to_string(),
                PricePoint {
                    price: p.price,
                    timestamp: p.timestamp,
                },
            )
        };
        let state = MemoryState {
            ledger: LedgerSnap {
                sequence: env.ledger().sequence(),
                timestamp: env.ledger().timestamp(),
            },
            records: record.map(|r| (*commitment, r)).into_iter().collect(),
            vaults: BTreeMap::from([(strkey(&self.vault), vault)]),
            pools: vec![PoolSnapshot {
                pool: strkey(&self.pool),
                tokens: pool.get_tokens().iter().map(|t| strkey(&t)).collect(),
                reserves: pool.get_reserves().iter().collect(),
                fee_bps: 100,
            }],
            oracle: OracleSnapshot {
                decimals: oracle.decimals(),
                prices: BTreeMap::from([price("USDC"), price("XLM")]),
            },
            estimate: None,
            fail: None,
        };
        self.chain.update(|c| *c = state);
    }

    /// The vault as a chain reader sees it, through its own view functions.
    fn snapshot(&self, commitment: &[u8; 32]) -> VaultSnapshot {
        let vault = self.vault_client();
        let p = vault.policy();
        VaultSnapshot {
            vault: strkey(&self.vault),
            paused: vault.paused(),
            policy: PolicySnap {
                leader: strkey(&p.leader),
                assets: p
                    .assets
                    .iter()
                    .map(|a| AssetSnap {
                        token: strkey(&a.token),
                        symbol: a.symbol.to_string(),
                        decimals: a.decimals,
                    })
                    .collect(),
                venues: p
                    .venues
                    .iter()
                    .map(|v| VenueSnap {
                        pool: strkey(&v.pool),
                        tokens: v.tokens.iter().map(|t| strkey(&t)).collect(),
                    })
                    .collect(),
                funding_asset: strkey(&p.funding_asset),
                max_trade_bps: p.max_trade_bps,
                max_trade_usd: p.max_trade_usd,
                max_daily_usd: p.max_daily_usd,
                max_daily_trades: p.max_daily_trades,
                max_slippage_bps: p.max_slippage_bps,
                max_signal_age_secs: p.max_signal_age_secs,
                max_oracle_age_secs: p.max_oracle_age_secs,
                expires_at: p.expires_at,
            },
            balances: BTreeMap::from([
                (strkey(&self.usdc), self.balance(&self.usdc)),
                (strkey(&self.xlm), self.balance(&self.xlm)),
            ]),
            recent: vault
                .recent_trades()
                .iter()
                .map(|m| TradeMark {
                    timestamp: m.timestamp,
                    usd: m.usd,
                })
                .collect(),
            signal_used: vault.is_signal_used(&BytesN::from_array(&self.env, commitment)),
        }
    }

    /// Relayer: ask the enclave to size and sign this vault's trade. Returns
    /// the plan, the proof and the Soroban signature expiration the enclave chose.
    fn authorize(&self, commitment: &[u8; 32], nonce: i64) -> (Plan, ProofOut, u32) {
        self.mirror(commitment);
        let response = self
            .enclave
            .authorize(AuthorizeRequest {
                commitment: hex::encode(commitment),
                vault: strkey(&self.vault),
                nonce,
            })
            .unwrap();
        let AuthorizeResponse::Signed {
            plan,
            proof,
            signature_expiration_ledger,
            ..
        } = response
        else {
            panic!("enclave skipped: {response:?}");
        };
        // The enclave chose both expiries, 20 ledgers past the ledger it read.
        let expiry = self.env.ledger().sequence() + 20;
        assert_eq!(
            (proof.expires_at_ledger, signature_expiration_ledger),
            (expiry, expiry)
        );
        // min_out is the pool's own quote less the enclave's 0.5%.
        let quote = MockPoolClient::new(&self.env, &self.pool).estimate_swap(
            &plan.in_idx,
            &plan.out_idx,
            &plan.amount_in,
        );
        assert_eq!(plan.min_out, quote * 9_950 / 10_000);
        (plan, proof, signature_expiration_ledger)
    }

    /// Relayer: build the vault's authorization entry from the plan and proof
    /// and submit the swap. The host runs the vault's `__check_auth` on it.
    fn swap(&self, plan: &Plan, proof: &ProofOut, nonce: i64, expiration: u32) -> u128 {
        let env = &self.env;
        let token_in = if plan.in_idx == 0 {
            self.usdc.clone()
        } else {
            self.xlm.clone()
        };
        assert_eq!(strkey(&token_in), plan.token_in);
        let transfer = xdr::SorobanAuthorizedInvocation {
            function: xdr::SorobanAuthorizedFunction::ContractFn(xdr::InvokeContractArgs {
                contract_address: (&token_in).into(),
                function_name: xdr::ScSymbol("transfer".try_into().unwrap()),
                args: std::vec![
                    sc(env, self.vault.clone()),
                    sc(env, self.pool.clone()),
                    sc(env, plan.amount_in as i128)
                ]
                .try_into()
                .unwrap(),
            }),
            sub_invocations: xdr::VecM::default(),
        };
        let root = xdr::SorobanAuthorizedInvocation {
            function: xdr::SorobanAuthorizedFunction::ContractFn(xdr::InvokeContractArgs {
                contract_address: (&self.pool).into(),
                function_name: xdr::ScSymbol("swap".try_into().unwrap()),
                args: std::vec![
                    sc(env, self.vault.clone()),
                    sc(env, plan.in_idx),
                    sc(env, plan.out_idx),
                    sc(env, plan.amount_in),
                    sc(env, plan.min_out)
                ]
                .try_into()
                .unwrap(),
            }),
            sub_invocations: std::vec![transfer].try_into().unwrap(),
        };
        let swap_proof = SwapProof {
            signal: BytesN::from_array(
                env,
                &hex::decode(&proof.signal).unwrap().try_into().unwrap(),
            ),
            expires_at_ledger: proof.expires_at_ledger,
            signature: BytesN::from_array(
                env,
                &hex::decode(&proof.signature).unwrap().try_into().unwrap(),
            ),
        };
        env.set_auths(&[xdr::SorobanAuthorizationEntry {
            credentials: xdr::SorobanCredentials::Address(xdr::SorobanAddressCredentials {
                address: (&self.vault).into(),
                nonce,
                signature_expiration_ledger: expiration,
                signature: sc(env, swap_proof),
            }),
            root_invocation: root,
        }]);
        let out = MockPoolClient::new(env, &self.pool).swap(
            &self.vault,
            &plan.in_idx,
            &plan.out_idx,
            &plan.amount_in,
            &plan.min_out,
        );
        env.set_auths(&[]);
        assert!(out >= plan.min_out);
        out
    }
}

#[test]
fn a_capped_entry_then_a_full_exit_pass_the_vault() {
    let w = World::new();

    // Entry: the leader puts the whole USDC balance in. The vault's 1,000 USD
    // trade cap (also its whole daily volume) holds it to 1,000 of 4,000 USDC.
    let entry = format!(
        r#"{{"v":1,"kind":"entry","leader":"{}","base":"XLM","quote":"USDC","size_bps":10000,"take_profit":"0.16","stop_loss":"0.12","salt":"{}","ts":{T0}}}"#,
        w.leader_g,
        "5a".repeat(32)
    );
    let entry_id = w.commit(&entry);
    let (plan, proof, expiration) = w.authorize(&entry_id, 314_159);
    assert_eq!(plan.token_out, strkey(&w.xlm));
    assert_eq!(plan.amount_in, (1_000 * ONE) as u128);
    let bought = w.swap(&plan, &proof, 314_159, expiration);
    assert_eq!(w.balance(&w.usdc), 3_000 * ONE);
    assert_eq!(w.balance(&w.xlm), bought as i128);
    assert!(w
        .vault_client()
        .is_signal_used(&BytesN::from_array(&w.env, &entry_id)));
    // The entry used up the day: one trade of the 1,000 USD allowed.
    let recent = w.vault_client().recent_trades();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent.get_unchecked(0).usd, 1_000 * ONE);

    // The follower also deposits 5,000 XLM, so the position (about 12,000 XLM,
    // some 1,690 USD) is worth more than the per-trade USD cap.
    w.env.mock_all_auths();
    StellarAssetClient::new(&w.env, &w.xlm).mint(&w.vault, &(5_000 * ONE));
    w.env.set_auths(&[]);
    let position = w.balance(&w.xlm);
    assert_eq!(position, bought as i128 + 5_000 * ONE);

    // A minute later the leader closes the position.
    w.env.ledger().with_mut(|l| {
        l.timestamp += 60;
        l.sequence_number += 12;
    });
    let close = format!(
        r#"{{"v":1,"kind":"close","leader":"{}","base":"XLM","quote":"USDC","size_bps":10000,"entry_ref":"{}","salt":"{}","ts":{}}}"#,
        w.leader_g,
        hex::encode(entry_id),
        "6b".repeat(32),
        T0 + 60
    );
    let exit_id = w.commit(&close);
    assert_ne!(exit_id, entry_id);

    // Exit: the whole position, past the 50% share cap, the USD cap and the
    // spent daily count and volume.
    let (plan, proof, expiration) = w.authorize(&exit_id, 271_828);
    assert_eq!(plan.token_out, strkey(&w.usdc));
    assert_eq!(plan.amount_in, position as u128);
    assert!(plan.usd_value > (1_000 * ONE) as u128);
    let received = w.swap(&plan, &proof, 271_828, expiration);

    assert_eq!(w.balance(&w.xlm), 0);
    assert_eq!(w.balance(&w.usdc), 3_000 * ONE + received as i128);
    assert!(w
        .vault_client()
        .is_signal_used(&BytesN::from_array(&w.env, &exit_id)));
    // The exit is not recorded in the rolling window.
    assert_eq!(w.vault_client().recent_trades().len(), 1);
}
