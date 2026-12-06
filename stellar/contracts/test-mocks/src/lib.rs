#![no_std]
//! Test-only contracts used by the vault and factory tests.
//!
//! `MockPool` reproduces the authorization behavior of an Aquarius
//! constant-product pool exactly: `swap` calls `user.require_auth()` and then
//! pulls `token_in.transfer(user, pool, in_amount)` before paying out. That tree
//! was checked against a live Aquarius Testnet pool. The non-honest modes model
//! a malicious or upgraded pool, so tests can prove the vault refuses them.
//!
//! `MockDecimalsToken` and `MockNoDecimals` exercise the vault's on-chain
//! `decimals` check. `register_enclave_keys` registers enclave keys through the
//! Enclave Registry's timelock, and `governance_tests!` generates the shared
//! admin/upgrade tests for every contract built on `sigmax_types::governance`.

use sigmax_types::{OracleAsset, PriceData};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, testutils::Ledger as _,
    token, vec, Address, BytesN, Env, IntoVal, Map, Symbol, Vec,
};

/// How `MockPool::swap` behaves.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PoolMode {
    /// Behave like an Aquarius constant-product pool.
    Honest,
    /// Pull the input twice (needs a second authorization the vault never gives).
    PullTwice,
    /// Send the pulled input on to another address.
    Divert(Address),
    /// Take the input and pay nothing, ignoring `out_min`.
    PayNothing,
}

#[contracttype]
#[derive(Clone)]
enum PoolKey {
    Tokens,
    FeeBps,
    Mode,
}

/// Errors from `MockPool`.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PoolError {
    BadIndex = 1,
    OutMinNotSatisfied = 2,
    EmptyReserves = 3,
}

/// Aquarius-compatible constant-product pool for tests.
#[contract]
pub struct MockPool;

#[contractimpl]
impl MockPool {
    /// Create a pool over `tokens` (index order) charging `fee_bps` on input.
    pub fn __constructor(env: Env, tokens: Vec<Address>, fee_bps: u32) {
        env.storage().instance().set(&PoolKey::Tokens, &tokens);
        env.storage().instance().set(&PoolKey::FeeBps, &fee_bps);
        env.storage()
            .instance()
            .set(&PoolKey::Mode, &PoolMode::Honest);
    }

    /// Switch the swap behavior (test control, no auth).
    pub fn set_mode(env: Env, mode: PoolMode) {
        env.storage().instance().set(&PoolKey::Mode, &mode);
    }

    /// The pool's tokens in index order.
    pub fn get_tokens(env: Env) -> Vec<Address> {
        tokens(&env)
    }

    /// The pool's reserves (its token balances) in index order.
    pub fn get_reserves(env: Env) -> Vec<u128> {
        let me = env.current_contract_address();
        let mut out = Vec::new(&env);
        for t in tokens(&env).iter() {
            out.push_back(token::Client::new(&env, &t).balance(&me) as u128);
        }
        out
    }

    /// Output of swapping `in_amount` of token `in_idx` for token `out_idx`.
    pub fn estimate_swap(env: Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128 {
        quote(&env, in_idx, out_idx, in_amount)
    }

    /// Swap with Aquarius' authorization pattern (see the module docs).
    pub fn swap(
        env: Env,
        user: Address,
        in_idx: u32,
        out_idx: u32,
        in_amount: u128,
        out_min: u128,
    ) -> u128 {
        user.require_auth();
        let out = quote(&env, in_idx, out_idx, in_amount);
        let me = env.current_contract_address();
        let ts = tokens(&env);
        let token_in = token::Client::new(&env, &ts.get_unchecked(in_idx));
        let token_out = token::Client::new(&env, &ts.get_unchecked(out_idx));
        let amount = in_amount as i128;

        token_in.transfer(&user, &me, &amount);
        let mode: PoolMode = env.storage().instance().get(&PoolKey::Mode).unwrap();
        match mode {
            PoolMode::Honest => {}
            PoolMode::PullTwice => token_in.transfer(&user, &me, &amount),
            PoolMode::Divert(to) => token_in.transfer(&me, &to, &amount),
            PoolMode::PayNothing => return 0,
        }
        if out < out_min {
            panic_with_error!(&env, PoolError::OutMinNotSatisfied);
        }
        token_out.transfer(&me, &user, &(out as i128));
        out
    }
}

fn tokens(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&PoolKey::Tokens).unwrap()
}

fn quote(env: &Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128 {
    let ts = tokens(env);
    if in_idx >= ts.len() || out_idx >= ts.len() || in_idx == out_idx {
        panic_with_error!(env, PoolError::BadIndex);
    }
    let me = env.current_contract_address();
    let r_in = token::Client::new(env, &ts.get_unchecked(in_idx)).balance(&me) as u128;
    let r_out = token::Client::new(env, &ts.get_unchecked(out_idx)).balance(&me) as u128;
    if r_in == 0 || r_out == 0 {
        panic_with_error!(env, PoolError::EmptyReserves);
    }
    let fee_bps: u32 = env.storage().instance().get(&PoolKey::FeeBps).unwrap();
    let in_after_fee = in_amount * (10_000 - fee_bps as u128) / 10_000;
    in_after_fee * r_out / (r_in + in_after_fee)
}

#[contracttype]
#[derive(Clone)]
enum OracleKey {
    Decimals,
    Prices,
}

/// SEP-40 price oracle for tests, with prices set by the test.
#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    /// Create an oracle quoting prices with `decimals` decimal places.
    pub fn __constructor(env: Env, decimals: u32) {
        env.storage()
            .instance()
            .set(&OracleKey::Decimals, &decimals);
        env.storage().instance().set(
            &OracleKey::Prices,
            &Map::<OracleAsset, PriceData>::new(&env),
        );
    }

    /// Set (or overwrite) the price of `asset` (test control, no auth).
    pub fn set_price(env: Env, asset: OracleAsset, price: i128, timestamp: u64) {
        let mut prices: Map<OracleAsset, PriceData> =
            env.storage().instance().get(&OracleKey::Prices).unwrap();
        prices.set(asset, PriceData { price, timestamp });
        env.storage().instance().set(&OracleKey::Prices, &prices);
    }

    /// Remove the price of `asset` (test control, no auth).
    pub fn clear_price(env: Env, asset: OracleAsset) {
        let mut prices: Map<OracleAsset, PriceData> =
            env.storage().instance().get(&OracleKey::Prices).unwrap();
        prices.remove(asset);
        env.storage().instance().set(&OracleKey::Prices, &prices);
    }

    /// SEP-40: decimal places of every price.
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&OracleKey::Decimals).unwrap()
    }

    /// SEP-40: most recent price of `asset`.
    pub fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData> {
        let prices: Map<OracleAsset, PriceData> =
            env.storage().instance().get(&OracleKey::Prices).unwrap();
        prices.get(asset)
    }
}

/// A token-like contract that only answers `decimals`, with a chosen value.
#[contract]
pub struct MockDecimalsToken;

#[contractimpl]
impl MockDecimalsToken {
    /// Create a contract that reports `decimals`.
    pub fn __constructor(env: Env, decimals: u32) {
        env.storage()
            .instance()
            .set(&OracleKey::Decimals, &decimals);
    }

    /// The decimals chosen at construction.
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&OracleKey::Decimals).unwrap()
    }
}

/// A contract that does not implement `decimals` (stands in for any address
/// that is not a token).
#[contract]
pub struct MockNoDecimals;

#[contractimpl]
impl MockNoDecimals {
    /// Does nothing.
    pub fn ping(_env: Env) -> u32 {
        1
    }
}

/// Register enclave keys in the Enclave Registry at `registry` the way the
/// deploy scripts do: `propose_keys`, wait out the timelock, `apply_keys`.
///
/// Advances the ledger time by the registry's `timelock_secs` (the sequence
/// number is left alone). The caller must have the admin's authorization
/// mocked, for example with `env.mock_all_auths()`.
pub fn register_enclave_keys(
    env: &Env,
    registry: &Address,
    signing_key: &BytesN<32>,
    encryption_key: &BytesN<65>,
) {
    env.invoke_contract::<()>(
        registry,
        &Symbol::new(env, "propose_keys"),
        vec![env, signing_key.into_val(env), encryption_key.into_val(env)],
    );
    let timelock: u64 =
        env.invoke_contract(registry, &Symbol::new(env, "timelock_secs"), vec![env]);
    env.ledger().with_mut(|l| l.timestamp += timelock);
    env.invoke_contract::<()>(registry, &Symbol::new(env, "apply_keys"), vec![env]);
}

/// Generate the shared tests of the two-step, timelocked admin and upgrade API
/// (`sigmax_types::governance`) for one contract.
///
/// Expand it inside a test module that has `use super::*;`, so `client` and
/// `error` resolve:
///
/// * `client`: the contract's generated client type.
/// * `error`: the contract's error enum, with `NothingPending` and
///   `TimelockNotElapsed` variants.
/// * `setup`: a `fn() -> (Env, Address, Address)` returning the environment
///   (auth not mocked), the contract and its admin. The timelock must be > 1.
/// * `upgrade_wasm`: bytes of a different built contract to upgrade to.
/// * `probe`: a no-argument function that exists in `upgrade_wasm` but not in
///   the contract under test.
#[macro_export]
macro_rules! governance_tests {
    (
        client = $client:ident,
        error = $error:ident,
        setup = $setup:expr,
        upgrade_wasm = $wasm:expr,
        probe = $probe:literal $(,)?
    ) => {
        mod governance {
            extern crate std;

            use super::*;
            use sigmax_types::governance::{
                AdminChanged, AdminProposed, PendingAdmin, PendingUpgrade, ProposalCancelled,
                UpgradeProposed, Upgraded,
            };
            use soroban_sdk::{
                events::Event,
                testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
                vec, Address, BytesN, Env, Error as SdkError, IntoVal, Symbol, Val,
            };

            fn fx() -> (Env, Address, Address) {
                let setup: fn() -> (Env, Address, Address) = $setup;
                setup()
            }

            fn set_time(env: &Env, t: u64) {
                env.ledger().with_mut(|l| l.timestamp = t);
            }

            fn only<'a>(
                env: &Env,
                who: &'a Address,
                contract: &'a Address,
                fn_name: &'a str,
                args: soroban_sdk::Vec<Val>,
            ) {
                env.mock_auths(&[MockAuth {
                    address: who,
                    invoke: &MockAuthInvoke {
                        contract,
                        fn_name,
                        args,
                        sub_invokes: &[],
                    },
                }]);
            }

            fn probe(env: &Env, id: &Address) -> bool {
                env.try_invoke_contract::<Val, SdkError>(id, &Symbol::new(env, $probe), vec![env])
                    .is_ok()
            }

            #[test]
            fn starts_with_the_admin_the_timelock_and_nothing_pending() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                assert_eq!(c.admin(), admin);
                assert!(c.timelock_secs() > 1);
                assert_eq!(c.pending_admin(), None);
                assert_eq!(c.pending_upgrade(), None);
            }

            #[test]
            fn only_the_admin_can_propose_apply_or_cancel() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let new_admin = Address::generate(&env);
                let stranger = Address::generate(&env);
                let wasm = BytesN::from_array(&env, &[3; 32]);

                assert!(c.try_propose_admin(&new_admin).is_err());
                assert!(c.try_propose_upgrade(&wasm).is_err());
                only(
                    &env,
                    &stranger,
                    &id,
                    "propose_admin",
                    vec![&env, new_admin.into_val(&env)],
                );
                assert!(c.try_propose_admin(&new_admin).is_err());
                assert_eq!(c.pending_admin(), None);

                env.mock_all_auths();
                c.propose_admin(&new_admin);
                assert_eq!(env.auths()[0].0, admin);
                c.propose_upgrade(&wasm);
                assert_eq!(env.auths()[0].0, admin);
                env.set_auths(&[]);
                set_time(&env, env.ledger().timestamp() + c.timelock_secs());

                assert!(c.try_cancel_admin().is_err());
                assert!(c.try_cancel_upgrade().is_err());
                assert!(c.try_apply_upgrade().is_err());
                only(&env, &stranger, &id, "cancel_upgrade", vec![&env]);
                assert!(c.try_cancel_upgrade().is_err());
                only(&env, &stranger, &id, "apply_upgrade", vec![&env]);
                assert!(c.try_apply_upgrade().is_err());
                assert!(c.pending_upgrade().is_some());

                env.mock_all_auths();
                c.cancel_upgrade();
                assert_eq!(env.auths()[0].0, admin);
                c.cancel_admin();
                assert_eq!(env.auths()[0].0, admin);
            }

            #[test]
            fn accept_admin_waits_for_the_timelock() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let new_admin = Address::generate(&env);
                let t0 = env.ledger().timestamp();
                let effective_at = t0 + c.timelock_secs();

                env.mock_all_auths();
                c.propose_admin(&new_admin);
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [AdminProposed {
                        admin: new_admin.clone(),
                        effective_at,
                    }
                    .to_xdr(&env, &id)]
                );
                assert_eq!(
                    c.pending_admin(),
                    Some(PendingAdmin {
                        admin: new_admin.clone(),
                        effective_at,
                    })
                );

                set_time(&env, effective_at - 1);
                assert_eq!(
                    c.try_accept_admin(),
                    Err(Ok($error::TimelockNotElapsed.into()))
                );
                assert_eq!(c.admin(), admin);

                set_time(&env, effective_at);
                c.accept_admin();
                assert_eq!(env.auths()[0].0, new_admin);
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [AdminChanged {
                        admin: new_admin.clone(),
                    }
                    .to_xdr(&env, &id)]
                );
                assert_eq!(c.admin(), new_admin);
                assert_eq!(c.pending_admin(), None);
                assert_eq!(c.try_accept_admin(), Err(Ok($error::NothingPending.into())));
            }

            #[test]
            fn only_the_proposed_admin_can_accept() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let new_admin = Address::generate(&env);
                let stranger = Address::generate(&env);
                env.mock_all_auths();
                c.propose_admin(&new_admin);
                env.set_auths(&[]);
                set_time(&env, env.ledger().timestamp() + c.timelock_secs());

                assert!(c.try_accept_admin().is_err());
                only(&env, &admin, &id, "accept_admin", vec![&env]);
                assert!(c.try_accept_admin().is_err());
                only(&env, &stranger, &id, "accept_admin", vec![&env]);
                assert!(c.try_accept_admin().is_err());
                assert_eq!(c.admin(), admin);

                only(&env, &new_admin, &id, "accept_admin", vec![&env]);
                c.accept_admin();
                assert_eq!(c.admin(), new_admin);
            }

            #[test]
            fn the_old_admin_keeps_its_rights_until_acceptance() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let new_admin = Address::generate(&env);
                let wasm = BytesN::from_array(&env, &[4; 32]);
                env.mock_all_auths();
                c.propose_admin(&new_admin);
                set_time(&env, env.ledger().timestamp() + c.timelock_secs());

                c.propose_upgrade(&wasm);
                assert_eq!(env.auths()[0].0, admin);
                c.cancel_upgrade();
                assert_eq!(env.auths()[0].0, admin);

                c.accept_admin();
                c.propose_upgrade(&wasm);
                assert_eq!(env.auths()[0].0, new_admin);
                only(&env, &admin, &id, "cancel_upgrade", vec![&env]);
                assert!(c.try_cancel_upgrade().is_err());
                assert!(c.pending_upgrade().is_some());
            }

            #[test]
            fn nothing_pending_is_reported() {
                let (env, id, _) = fx();
                let c = $client::new(&env, &id);
                env.mock_all_auths();
                let nothing = Err(Ok($error::NothingPending.into()));
                assert_eq!(c.try_accept_admin(), nothing);
                assert_eq!(c.try_cancel_admin(), nothing);
                assert_eq!(c.try_apply_upgrade(), nothing);
                assert_eq!(c.try_cancel_upgrade(), nothing);
            }

            #[test]
            fn cancel_admin_clears_the_proposal() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                env.mock_all_auths();
                c.propose_admin(&Address::generate(&env));
                c.cancel_admin();
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [ProposalCancelled {
                        kind: Symbol::new(&env, "admin"),
                    }
                    .to_xdr(&env, &id)]
                );
                assert_eq!(c.pending_admin(), None);
                set_time(&env, env.ledger().timestamp() + c.timelock_secs());
                assert_eq!(c.try_accept_admin(), Err(Ok($error::NothingPending.into())));
                assert_eq!(c.admin(), admin);
            }

            #[test]
            fn a_new_proposal_replaces_the_pending_one() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let first = Address::generate(&env);
                let second = Address::generate(&env);
                let t0 = env.ledger().timestamp();
                let tl = c.timelock_secs();
                env.mock_all_auths();
                c.propose_admin(&first);
                set_time(&env, t0 + 10);
                c.propose_admin(&second);
                assert_eq!(
                    c.pending_admin(),
                    Some(PendingAdmin {
                        admin: second.clone(),
                        effective_at: t0 + 10 + tl,
                    })
                );
                set_time(&env, t0 + tl);
                assert_eq!(
                    c.try_accept_admin(),
                    Err(Ok($error::TimelockNotElapsed.into()))
                );
                set_time(&env, t0 + 10 + tl);
                c.accept_admin();
                assert_eq!(env.auths()[0].0, second);
                assert_eq!(c.admin(), second);
                assert_ne!(c.admin(), admin);
            }

            #[test]
            fn apply_upgrade_waits_for_the_timelock_and_changes_the_code() {
                let (env, id, admin) = fx();
                let c = $client::new(&env, &id);
                let wasm_hash = env.deployer().upload_contract_wasm($wasm);
                let t0 = env.ledger().timestamp();
                let effective_at = t0 + c.timelock_secs();
                assert!(!probe(&env, &id));

                env.mock_all_auths();
                c.propose_upgrade(&wasm_hash);
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [UpgradeProposed {
                        wasm_hash: wasm_hash.clone(),
                        effective_at,
                    }
                    .to_xdr(&env, &id)]
                );
                assert_eq!(
                    c.pending_upgrade(),
                    Some(PendingUpgrade {
                        wasm_hash: wasm_hash.clone(),
                        effective_at,
                    })
                );

                set_time(&env, effective_at - 1);
                assert_eq!(
                    c.try_apply_upgrade(),
                    Err(Ok($error::TimelockNotElapsed.into()))
                );
                assert!(!probe(&env, &id));

                set_time(&env, effective_at);
                c.apply_upgrade();
                assert_eq!(env.auths()[0].0, admin);
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [Upgraded {
                        wasm_hash: wasm_hash.clone(),
                    }
                    .to_xdr(&env, &id)]
                );
                // The new code answers, and the governance state survived.
                assert!(probe(&env, &id));
                let still_admin: Address =
                    env.invoke_contract(&id, &Symbol::new(&env, "admin"), vec![&env]);
                assert_eq!(still_admin, admin);
            }

            #[test]
            fn cancel_upgrade_clears_the_proposal() {
                let (env, id, _) = fx();
                let c = $client::new(&env, &id);
                env.mock_all_auths();
                c.propose_upgrade(&BytesN::from_array(&env, &[5; 32]));
                c.cancel_upgrade();
                assert_eq!(
                    env.events().all().filter_by_contract(&id),
                    [ProposalCancelled {
                        kind: Symbol::new(&env, "upgrade"),
                    }
                    .to_xdr(&env, &id)]
                );
                assert_eq!(c.pending_upgrade(), None);
                set_time(&env, env.ledger().timestamp() + c.timelock_secs());
                assert_eq!(
                    c.try_apply_upgrade(),
                    Err(Ok($error::NothingPending.into()))
                );
            }
        }
    };
}
