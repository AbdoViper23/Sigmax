//! The enclave's request handlers, independent of the HTTP layer.
//!
//! The caller (the operator's relayer) hands the enclave a sealed signal and,
//! per vault, asks for an authorization. Since December 2026 it no longer decides
//! what the enclave sees: it sends a commitment, a ciphertext, a vault address
//! and a nonce, and nothing else (unknown fields are refused). The enclave
//! reads everything a trade is sized from itself (`chain`): the signal's
//! record, the latest ledger, the vault's code, config, policy, balances and
//! trade window, the pinned pools and the oracle. It holds no signal whose
//! commitment is not on-chain, signs only for vaults running the pinned vault
//! code bound to the pinned registries and oracle, and chooses the ledger each
//! authorization expires at.
//!
//! What the caller can still do (ADR 0002):
//!
//! - **It sees each plan first.** The signed authorization goes back to the
//!   relayer, which builds, pays for and submits the transaction. It learns
//!   the pair, direction and size a few seconds before the chain does.
//! - **It orders or withholds submissions.** It chooses which vaults it asks
//!   for and in what order, and may never submit what it was given. Each
//!   authorization expires 20 ledgers (about 100 seconds) after the ledger
//!   the enclave read, so a withheld plan cannot be used much later.
//!
//! - **It chooses how a fan-out is planned.** Before authorizing, it may ask
//!   for a plan (`POST /plan`) over the vaults it will serve: the enclave
//!   reads them all, works out how much this signal may put through each
//!   pool before the price leaves the vaults' oracle band or the depth cap,
//!   and shares that out pro rata. Each vault's allocation is then a ceiling
//!   on what `/authorize` signs for it. The relayer chooses which vaults it
//!   lists and how it slices them, but no slicing or repetition hands out
//!   more than one plan would, and an allocation never grows.
//!
//! It cannot make a vault trade outside its policy, or change a trade's size,
//! price floor or timing: the vault re-checks every limit on-chain (the
//! enclave's signature, a real commitment from the followed leader, the
//! allowlisted pool and assets, the share, USD and daily caps on entries, the
//! oracle floor on `min_out`, one trade per signal), and every number inside
//! those limits now comes from the chain. An exit (a swap back into the
//! vault's funding asset) is held to none of the three caps; the enclave still
//! bounds it by pool depth and, when planned, by its allocation, so a scaled
//! exit leaves part of the position in place until the leader closes again.
//!
//! The enclave hands back only what goes on-chain anyway: the trade plan and
//! the signed proof. The decrypted signal (including take-profit and
//! stop-loss) never leaves this module.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

use crate::{
    auth::{self, SwapCall},
    chain::{
        ChainError, ChainReader, ChainState, MarketRead, StateQuery, VaultConfigSnap, VaultRead,
    },
    deployment::Pinned,
    ecies,
    keys::EnclaveKeys,
    signal::{commitment_of_plaintext, Signal},
    sizing::{
        pool_budget, price_trade, pro_rata, size_trade_with, OracleSnapshot, Plan, PoolSnapshot,
        SignalRecordSnap, SizedTrade, SizingConfig, Skip, Usage, VaultSnapshot,
    },
};

/// Ledgers an authorization stays valid, about 100 seconds, counted from the
/// latest ledger the enclave read. Both the vault's `expires_at_ledger` and
/// the Soroban `signature_expiration_ledger` are set this far ahead; the vault
/// would allow up to `sigmax_types::MAX_INTENT_LEDGERS`.
pub const INTENT_LEDGERS: u32 = 20;
/// Oldest signal any vault acts on (`sigmax_types::MAX_SIGNAL_AGE_SECS`).
pub const MAX_SIGNAL_AGE_SECS: u64 = 86_400;
/// Longest the enclave keeps a decrypted signal: past this no vault takes it.
const SIGNAL_RETENTION: Duration = Duration::from_secs(MAX_SIGNAL_AGE_SECS);
/// Most decrypted signals held at once. Further submissions are turned away
/// until some expire, so held plaintext cannot grow without bound.
pub const MAX_HELD_SIGNALS: usize = 1024;
/// Times an authorization asks the pool for a quote before giving up because
/// other vaults' authorizations for the same signal keep changing its size.
const QUOTE_ATTEMPTS: usize = 3;

/// Most distinct vaults one `/plan` request may list.
pub const MAX_PLAN_VAULTS: usize = 200;

/// Skip reason for an address that does not run the pinned vault Wasm.
pub const NOT_OFFICIAL_VAULT: &str = "vault is not running the official vault code";
/// Skip reason for a vault whose `config()` is not the pinned registries and oracle.
pub const FOREIGN_CONFIG: &str = "vault is bound to other registries";

/// An error with the HTTP status it maps to.
#[derive(Debug, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub message: String,
}

impl ApiError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(400, message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(404, message)
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self::new(409, message)
    }

    fn too_many_requests(message: impl Into<String>) -> Self {
        Self::new(429, message)
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new(503, message)
    }
}

impl From<ChainError> for ApiError {
    fn from(e: ChainError) -> Self {
        Self::new(502, format!("chain read failed: {e}"))
    }
}

/// `GET /keys`.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct KeysResponse {
    pub mode: String,
    /// ed25519 public key vaults verify against (hex), for `EnclaveRegistry::propose_keys`.
    pub signing_key: String,
    /// The same key as a `G...` strkey, for humans.
    pub signing_key_strkey: String,
    /// 65-byte uncompressed secp256k1 key leaders seal to (hex).
    pub encryption_key: String,
}

impl KeysResponse {
    /// The public halves of `keys`.
    pub fn of(keys: &EnclaveKeys) -> Self {
        let signing = keys.signing_public();
        Self {
            mode: "software".into(),
            signing_key: hex::encode(signing),
            signing_key_strkey: stellar_strkey::ed25519::PublicKey(signing)
                .to_string()
                .as_str()
                .to_owned(),
            encryption_key: hex::encode(keys.encryption_public()),
        }
    }
}

/// `POST /signals`. The record is read from the Signal Registry, never taken
/// from the request.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubmitSignalRequest {
    /// Hex of the 32-byte leader-bound commitment the Signal Registry keys the
    /// record by.
    pub commitment: String,
    /// Hex of the ECIES ciphertext.
    pub ciphertext: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SubmitSignalResponse {
    pub accepted: bool,
}

/// `POST /authorize`. Everything the trade is sized from is read from the
/// chain; the request names only the signal, the vault and the nonce of the
/// Soroban authorization entry the relayer will submit.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuthorizeRequest {
    pub commitment: String,
    /// The vault's `C...` address.
    pub vault: String,
    #[serde(with = "crate::num::i64_str")]
    pub nonce: i64,
}

/// `POST /plan`: the vaults the relayer is about to serve for one signal.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanRequest {
    pub commitment: String,
    /// `C...` addresses; a vault listed twice counts once.
    pub vaults: Vec<String>,
}

/// One vault's line of a plan.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum PlanEntry {
    /// The most `/authorize` will sign for this vault and signal.
    Allocated {
        vault: String,
        #[serde(with = "crate::num::u128_str")]
        amount_in: u128,
    },
    /// No allocation, and why.
    Skipped { vault: String, skipped: String },
}

/// The answer to `POST /plan`. Nothing in it is signed.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanResponse {
    /// One line per distinct vault, in the order first listed.
    pub allocations: Vec<PlanEntry>,
    /// Per pool this plan allocated from: the input it had to share out,
    /// `min(depth cap, band budget)` less what the signal already held.
    #[serde(with = "crate::num::u128_map")]
    pub budget: BTreeMap<String, u128>,
}

/// The enclave's swap authorization, in the shape of `sigmax_types::SwapProof`.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProofOut {
    pub signal: String,
    pub expires_at_ledger: u32,
    pub signature: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum AuthorizeResponse {
    /// Put `proof` in the vault's authorization entry, with the request's
    /// nonce and `signature_expiration_ledger`, and submit `plan`.
    Signed {
        plan: Plan,
        proof: ProofOut,
        /// Hex of the Soroban payload the enclave signed, so the relayer can
        /// check its own encoding matches before submitting.
        auth_payload: String,
        /// The Soroban `signature_expiration_ledger` the payload was built
        /// with, chosen by the enclave.
        signature_expiration_ledger: u32,
    },
    /// No trade for this vault.
    Skipped { reason: String },
}

impl AuthorizeResponse {
    fn skipped(reason: impl ToString) -> Self {
        Self::Skipped {
            reason: reason.to_string(),
        }
    }
}

/// One vault's share of a planned fan-out.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Allocation {
    pool: String,
    /// The most `/authorize` signs for the vault. Never raised.
    amount_in: u128,
    /// The vault's oracle band when it was planned: later plans on the same
    /// pool are held to the tightest band of every vault allocated there,
    /// since the relayer may land this vault last.
    band_bps: u32,
}

struct StoredSignal {
    signal: Signal,
    record: SignalRecordSnap,
    /// When the enclave drops the signal (and its memory is wiped), with its
    /// allocations and its pool accounting.
    expires_at: Instant,
    /// Input authorized per pool across all vaults: the sum of `authorized`.
    /// The pool-deviation guard treats it as traded.
    used_in: BTreeMap<String, u128>,
    /// Latest authorization signed per vault: (pool, amount_in). A vault may be
    /// authorized again when an earlier attempt never landed; the vault itself
    /// executes at most one trade per signal.
    authorized: BTreeMap<String, (String, u128)>,
    /// Fan-out allocations per vault, from `/plan`.
    allocations: BTreeMap<String, Allocation>,
}

impl StoredSignal {
    fn new(signal: Signal, record: SignalRecordSnap) -> Self {
        Self {
            signal,
            record,
            expires_at: Instant::now() + SIGNAL_RETENTION,
            used_in: BTreeMap::new(),
            authorized: BTreeMap::new(),
            allocations: BTreeMap::new(),
        }
    }

    /// What every vault except `except` holds of each pool's per-signal depth:
    /// its allocation or its latest authorization, whichever is larger (both
    /// when they are on different pools). This, not `used_in`, is what the
    /// depth cap and the fan-out budget are counted against, so input set
    /// aside for a planned vault cannot be spent on another.
    fn committed_except(&self, except: Option<&str>) -> BTreeMap<String, u128> {
        let mut committed = BTreeMap::new();
        let mut add = |pool: &str, amount: u128| {
            let total = committed.entry(pool.to_string()).or_insert(0u128);
            *total = total.saturating_add(amount);
        };
        let vaults: BTreeSet<&String> = self
            .authorized
            .keys()
            .chain(self.allocations.keys())
            .collect();
        for vault in vaults {
            if Some(vault.as_str()) == except {
                continue;
            }
            match (self.allocations.get(vault), self.authorized.get(vault)) {
                (Some(a), Some((pool, amount))) if a.pool == *pool => {
                    add(pool, a.amount_in.max(*amount))
                }
                (allocated, authorized) => {
                    if let Some(a) = allocated {
                        add(&a.pool, a.amount_in);
                    }
                    if let Some((pool, amount)) = authorized {
                        add(pool, *amount);
                    }
                }
            }
        }
        committed
    }

    /// Pool usage by every vault except `vault`: what a new authorization for
    /// `vault` is sized against, since it replaces that vault's earlier one.
    fn used_by_others(&self, vault: &str) -> BTreeMap<String, u128> {
        let mut used = self.used_in.clone();
        if let Some((pool, amount)) = self.authorized.get(vault) {
            if let Some(total) = used.get_mut(pool) {
                *total = total.saturating_sub(*amount);
            }
        }
        used
    }
}

type Signals = HashMap<[u8; 32], StoredSignal>;

/// The pools a vault's policy allows, out of those read: a vault is never
/// sized against more pools than its policy can list.
fn pools_of(vault: &VaultSnapshot, pools: &[PoolSnapshot]) -> Vec<PoolSnapshot> {
    pools
        .iter()
        .filter(|p| vault.policy.venues.iter().any(|v| v.pool == p.pool))
        .cloned()
        .collect()
}

/// What the enclave reads for every authorization, whatever the signal: every
/// pinned asset's balance and price and every pinned pool, so the reads do
/// not reveal which pair a signal trades.
struct ReadSet {
    tokens: Vec<String>,
    pools: Vec<String>,
    symbols: Vec<String>,
}

/// The chain state one vault's trade is planned from, read and checked.
struct Market {
    vault: VaultSnapshot,
    pools: Vec<PoolSnapshot>,
    oracle: OracleSnapshot,
    now: u64,
}

/// Why a vault read gives no trade.
enum Refusal {
    /// The vault is not one to sign for: a skip with this reason.
    Skip(String),
    /// The vault's own state could not be read.
    Chain(ChainError),
}

/// A candidate of a plan: the vault, its desired trade, and the allocation
/// it ends with.
struct Candidate {
    index: usize,
    sized: SizedTrade,
    /// Already signed for this pool before any plan: its allocation is fixed
    /// at most at that amount, and it takes no new share of the budget.
    signed: Option<u128>,
}

/// The enclave: keys, configuration, its chain reader and the decrypted
/// signals it holds.
pub struct Enclave {
    keys: EnclaveKeys,
    network_id: [u8; 32],
    sizing: SizingConfig,
    /// The deployment every read and every authorization is held to.
    pinned: Pinned,
    reads: ReadSet,
    chain: Arc<dyn ChainReader>,
    signals: Mutex<Signals>,
}

fn decode_hex32(s: &str, what: &str) -> Result<[u8; 32], ApiError> {
    let bytes = hex::decode(s.trim_start_matches("0x"))
        .map_err(|_| ApiError::bad_request(format!("{what} is not hex")))?;
    bytes
        .try_into()
        .map_err(|_| ApiError::bad_request(format!("{what} must be 32 bytes")))
}

impl Enclave {
    /// An enclave signing for `network_passphrase`, holding every
    /// authorization to `pinned` and reading the chain through `chain`.
    pub fn new(
        keys: EnclaveKeys,
        network_passphrase: &str,
        sizing: SizingConfig,
        pinned: Pinned,
        chain: Arc<dyn ChainReader>,
    ) -> Self {
        let reads = ReadSet {
            tokens: pinned.assets.values().map(|a| a.token.clone()).collect(),
            pools: pinned.venues.iter().map(|v| v.pool.clone()).collect(),
            symbols: pinned.assets.keys().cloned().collect(),
        };
        Self {
            keys,
            network_id: auth::network_id(network_passphrase),
            sizing,
            pinned,
            reads,
            chain,
            signals: Mutex::new(HashMap::new()),
        }
    }

    /// The held signals, with the expired ones dropped first. Every request
    /// path goes through here, so plaintext never outlives its retention just
    /// because no new signal arrived.
    ///
    /// A panic while the lock was held does not lock the enclave out: the map
    /// is only changed by single inserts and assignments after all fallible
    /// work, so it is consistent even then. No caller holds it across a chain
    /// read.
    fn signals(&self) -> MutexGuard<'_, Signals> {
        let mut signals = self.signals.lock().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        signals.retain(|_, s| s.expires_at > now);
        signals
    }

    /// The enclave's public keys.
    pub fn keys(&self) -> KeysResponse {
        KeysResponse::of(&self.keys)
    }

    /// Where the enclave reads the chain (for `/health`).
    pub fn rpc_endpoint(&self) -> String {
        self.chain.endpoint()
    }

    /// Decrypt a sealed signal, check it against its on-chain commitment and
    /// hold it. Submitting a signal that is already held changes nothing.
    ///
    /// The enclave reads the commitment's record from the Signal Registry
    /// first: none yet is a 409 (the relayer may retry once its own RPC has
    /// seen the commit), a failed read a 502. Then, in order, each failure
    /// answered with a 400:
    ///
    /// 1. `sha256(ciphertext)` must equal the record's `ciphertext_hash`, the
    ///    hash the leader committed. Checked before decrypting.
    /// 2. The ciphertext must open with this enclave's key.
    /// 3. The plaintext must name a `G...` leader whose leader-bound commitment
    ///    of `sha256(plaintext)` is `commitment`. Until it does, the only
    ///    answer is "plaintext does not match the commitment": nothing about
    ///    the plaintext (not even whether it parses) is revealed.
    /// 4. Only then is the signal fully parsed, and its errors reported.
    /// 5. Its leader must be the record's leader.
    pub fn submit_signal(
        &self,
        req: SubmitSignalRequest,
    ) -> Result<SubmitSignalResponse, ApiError> {
        let id = decode_hex32(&req.commitment, "commitment")?;
        let ciphertext = hex::decode(req.ciphertext.trim_start_matches("0x"))
            .map_err(|_| ApiError::bad_request("ciphertext is not hex"))?;
        let record = self
            .chain
            .signal_record(&id)?
            .ok_or_else(|| ApiError::conflict("commitment is not on-chain yet"))?;
        let committed_hash = decode_hex32(&record.ciphertext_hash, "record.ciphertext_hash")?;
        if <[u8; 32]>::from(Sha256::digest(&ciphertext)) != committed_hash {
            return Err(ApiError::bad_request(
                "ciphertext does not match the hash the leader committed",
            ));
        }
        let mut plaintext =
            ecies::decrypt(self.keys.encryption_secret(), &ciphertext).map_err(|_| {
                ApiError::bad_request("ciphertext does not open with this enclave's key")
            })?;
        let matches = commitment_of_plaintext(&plaintext) == Some(id);
        let parsed = matches.then(|| Signal::parse(&plaintext));
        plaintext.zeroize();
        let Some(parsed) = parsed else {
            return Err(ApiError::bad_request(
                "plaintext does not match the commitment",
            ));
        };
        let signal = parsed.map_err(|e| ApiError::bad_request(format!("invalid signal: {e}")))?;
        if signal.leader != record.leader {
            return Err(ApiError::bad_request(
                "signal leader does not match the on-chain commitment",
            ));
        }

        let mut signals = self.signals();
        if !signals.contains_key(&id) {
            if signals.len() >= MAX_HELD_SIGNALS {
                return Err(ApiError::too_many_requests(
                    "the enclave holds as many signals as it can; retry when one expires",
                ));
            }
            signals.insert(id, StoredSignal::new(signal, record));
        }
        Ok(SubmitSignalResponse { accepted: true })
    }

    /// Read `vault` and the market, and check the vault is one this
    /// deployment made. `Err(reason)` inside is a skip.
    fn read_market(
        &self,
        vault: &str,
        commitment: &[u8; 32],
    ) -> Result<Result<(Market, u32), String>, ApiError> {
        let ChainState {
            ledger,
            vault: read,
            pools,
            oracle,
        } = self.chain.state(&StateQuery {
            vault,
            commitment,
            tokens: &self.reads.tokens,
            pools: &self.reads.pools,
            oracle: &self.pinned.oracle,
            symbols: &self.reads.symbols,
        })?;
        let snapshot = match self.vet(read) {
            Ok(snapshot) => snapshot,
            Err(Refusal::Skip(reason)) => return Ok(Err(reason)),
            Err(Refusal::Chain(e)) => return Err(e.into()),
        };
        let sequence = ledger
            .sequence
            .checked_add(INTENT_LEDGERS)
            .ok_or_else(|| ApiError::from(ChainError("ledger sequence out of range".into())))?;
        Ok(Ok((
            Market {
                pools: pools_of(&snapshot, &pools),
                vault: snapshot,
                oracle,
                now: ledger.timestamp,
            },
            sequence,
        )))
    }

    /// The vault's state, if it is one this deployment made: the pinned code
    /// bound to the pinned registries and oracle.
    fn vet(&self, read: VaultRead) -> Result<VaultSnapshot, Refusal> {
        // The code decides first: a contract that is not the vault may answer
        // the vault's views with anything, or fail them.
        if read.wasm_hash.is_none() || read.wasm_hash != self.pinned.vault_wasm() {
            return Err(Refusal::Skip(NOT_OFFICIAL_VAULT.into()));
        }
        let state = read.state.map_err(Refusal::Chain)?;
        if !self.is_pinned_config(&state.config) {
            return Err(Refusal::Skip(FOREIGN_CONFIG.into()));
        }
        Ok(state.snapshot)
    }

    fn is_pinned_config(&self, config: &VaultConfigSnap) -> bool {
        config.signal_registry == self.pinned.contracts.signal_registry
            && config.enclave_registry == self.pinned.contracts.enclave_registry
            && config.oracle == self.pinned.oracle
    }

    /// Size `market.vault`'s trade for the held signal `id`, with the pool
    /// usage of every other vault as it is now. Takes the lock briefly.
    fn size(&self, id: &[u8; 32], market: &Market) -> Result<Result<SizedTrade, Skip>, ApiError> {
        let signals = self.signals();
        let stored = signals
            .get(id)
            .ok_or_else(|| ApiError::not_found("unknown signal"))?;
        Ok(self.size_held(stored, market))
    }

    /// Size `market.vault`'s trade for `stored`: the depth cap counts what
    /// every other vault holds (authorized or allocated), the deviation guard
    /// what was authorized, and the vault's allocation, if it has one, caps
    /// the trade.
    fn size_held(&self, stored: &StoredSignal, market: &Market) -> Result<SizedTrade, Skip> {
        let vault = market.vault.vault.as_str();
        let usage = Usage {
            traded: &stored.used_by_others(vault),
            reserved: Some(&stored.committed_except(Some(vault))),
            allocation: stored.allocations.get(vault).map(|a| a.amount_in),
        };
        size_trade_with(
            &stored.signal,
            &stored.record,
            &market.vault,
            &market.pools,
            &market.oracle,
            market.now,
            usage,
            &self.sizing,
            Some(&self.pinned),
        )
    }

    /// Size one vault's trade for a held signal, from the chain, and sign its
    /// authorization.
    ///
    /// In order: a malformed request is a 400, a signal the enclave does not
    /// hold a 404 (before any chain read), a failed chain read a 502. A vault
    /// that does not run the pinned vault code, or is bound to other
    /// registries or another oracle, is skipped. Then the trade is sized from
    /// the chain, the pool is asked for its own quote of exactly that trade,
    /// and the plan is priced and signed.
    ///
    /// A vault with an allocation from `/plan` trades at most that allocation;
    /// any vault's trade is held to the depth cap less what every other vault
    /// holds of it, authorized or allocated.
    ///
    /// No chain read happens under the signals lock. Sizing and the pool-usage
    /// update happen under it, in two short holds around the quote: the trade
    /// is sized, quoted, then sized again under the lock that signs it, and
    /// signed only if nothing changed in between (another vault's
    /// authorization for the same signal can take pool depth meanwhile; then
    /// it is quoted again). So concurrent requests for one signal cannot both
    /// spend the same pool depth, and a quote is never applied to another
    /// amount. A new authorization for a vault replaces that vault's earlier
    /// one in the accounting; a request that is skipped or refused leaves the
    /// accounting as it was, because the earlier signature is still out there
    /// and may have landed.
    pub fn authorize(&self, req: AuthorizeRequest) -> Result<AuthorizeResponse, ApiError> {
        let id = decode_hex32(&req.commitment, "commitment")?;
        let vault_id = auth::contract_id(&req.vault)
            .ok_or_else(|| ApiError::bad_request("vault is not a contract address"))?;
        if !self.signals().contains_key(&id) {
            return Err(ApiError::not_found("unknown signal"));
        }
        let (market, expires_at_ledger) = match self.read_market(&req.vault, &id)? {
            Ok(read) => read,
            Err(reason) => return Ok(AuthorizeResponse::skipped(reason)),
        };

        for _ in 0..QUOTE_ATTEMPTS {
            let sized = match self.size(&id, &market)? {
                Ok(sized) => sized,
                Err(skip) => return Ok(AuthorizeResponse::skipped(skip)),
            };
            let estimate = self.chain.estimate_swap(
                &sized.pool,
                sized.in_idx,
                sized.out_idx,
                sized.amount_in,
            )?;

            let mut signals = self.signals();
            let stored = signals
                .get_mut(&id)
                .ok_or_else(|| ApiError::not_found("unknown signal"))?;
            let now_sized = self.size_held(stored, &market);
            if now_sized.as_ref() != Ok(&sized) {
                continue;
            }
            let plan = match price_trade(&sized, estimate, &self.sizing) {
                Ok(plan) => plan,
                Err(skip) => return Ok(AuthorizeResponse::skipped(skip)),
            };
            let (payload, signature) =
                self.sign(&id, vault_id, &plan, req.nonce, expires_at_ledger)?;

            let mut used_in = stored.used_by_others(&req.vault);
            let pool_total = used_in.entry(plan.pool.clone()).or_insert(0);
            *pool_total = pool_total.saturating_add(plan.amount_in);
            stored.used_in = used_in;
            stored
                .authorized
                .insert(req.vault.clone(), (plan.pool.clone(), plan.amount_in));

            return Ok(AuthorizeResponse::Signed {
                proof: ProofOut {
                    signal: hex::encode(id),
                    expires_at_ledger,
                    signature: hex::encode(signature),
                },
                auth_payload: hex::encode(payload),
                signature_expiration_ledger: expires_at_ledger,
                plan,
            });
        }
        Err(ApiError::unavailable(
            "other authorizations for this signal kept changing the trade; retry",
        ))
    }

    /// Plan one signal's fan-out over `req.vaults`: read every vault, size
    /// what each would trade on its own, and share each pool's budget for the
    /// signal between them pro rata. Signs nothing.
    ///
    /// In order: a malformed request (a vault that is not a `C...` address,
    /// more than [`MAX_PLAN_VAULTS`] distinct vaults) is a 400, a signal the
    /// enclave does not hold a 404, both before any chain read. A vault
    /// already allocated for the signal keeps its allocation, unread. The
    /// others are read ([`ChainReader::vaults`], bounded concurrency, no lock
    /// held), then the ledger, pools and oracle once. A read that fails
    /// outright is a 502 and stores nothing; a vault whose own state the node
    /// would not give is skipped with "chain read failed: ...".
    ///
    /// Then, under the lock:
    ///
    /// 1. Each vault's **desired** amount is sized with every vault limit and
    ///    every enclave guard except the per-signal depth cap.
    /// 2. Per pool, the **budget** is [`pool_budget`]: `min(depth cap, band
    ///    budget)` less what the signal already holds of the pool (other
    ///    vaults' allocations and authorizations), the band being the
    ///    tightest of the vaults allocated now or before on that pool.
    /// 3. When the desired amounts fit the budget, each vault gets its own;
    ///    otherwise each gets `desired * budget / sum` ([`pro_rata`]).
    /// 4. A share under `min_trade_usd` is not allocated ("allocation below
    ///    the minimum trade"); what it would have had is not handed to others.
    ///
    /// A vault already signed for this signal without a plan takes no new
    /// share: its allocation is its desired amount up to what it was signed
    /// for, already counted in what the signal holds.
    pub fn plan(&self, req: PlanRequest) -> Result<PlanResponse, ApiError> {
        let id = decode_hex32(&req.commitment, "commitment")?;
        let mut seen = HashSet::new();
        let mut vaults = Vec::new();
        for vault in req.vaults {
            if seen.contains(&vault) {
                continue;
            }
            if auth::contract_id(&vault).is_none() {
                return Err(ApiError::bad_request(format!(
                    "vault {vault:?} is not a contract address"
                )));
            }
            seen.insert(vault.clone());
            vaults.push(vault);
        }
        if vaults.len() > MAX_PLAN_VAULTS {
            return Err(ApiError::bad_request(format!(
                "a plan lists at most {MAX_PLAN_VAULTS} vaults"
            )));
        }
        let to_read: Vec<String> = {
            let signals = self.signals();
            let stored = signals
                .get(&id)
                .ok_or_else(|| ApiError::not_found("unknown signal"))?;
            vaults
                .iter()
                .filter(|v| !stored.allocations.contains_key(*v))
                .cloned()
                .collect()
        };

        let mut reads: HashMap<String, Result<VaultSnapshot, String>> = HashMap::new();
        let mut market = None;
        if !to_read.is_empty() {
            let answers = self.chain.vaults(&to_read, &id, &self.reads.tokens)?;
            if answers.len() != to_read.len() {
                return Err(ChainError("vault reads are incomplete".into()).into());
            }
            for (vault, answer) in to_read.iter().zip(answers) {
                let vetted = answer.map_err(Refusal::Chain).and_then(|r| self.vet(r));
                let vetted = vetted.map_err(|refusal| match refusal {
                    Refusal::Skip(reason) => reason,
                    Refusal::Chain(e) => ApiError::from(e).message,
                });
                reads.insert(vault.clone(), vetted);
            }
            market = Some(self.chain.market(
                &self.reads.pools,
                &self.pinned.oracle,
                &self.reads.symbols,
            )?);
        }

        let mut signals = self.signals();
        let stored = signals
            .get_mut(&id)
            .ok_or_else(|| ApiError::not_found("unknown signal"))?;
        let mut lines: Vec<Option<PlanEntry>> = Vec::with_capacity(vaults.len());
        let mut candidates: BTreeMap<String, Vec<Candidate>> = BTreeMap::new();
        for (index, vault) in vaults.iter().enumerate() {
            // Allocated earlier, possibly by a plan that ran while this one read.
            if let Some(a) = stored.allocations.get(vault) {
                lines.push(Some(PlanEntry::Allocated {
                    vault: vault.clone(),
                    amount_in: a.amount_in,
                }));
                continue;
            }
            let (Some(read), Some(market)) = (reads.remove(vault), market.as_ref()) else {
                return Err(ApiError::unavailable(
                    "another plan changed this signal's allocations; retry",
                ));
            };
            let desired = read.and_then(|snapshot| {
                self.desired(stored, snapshot, market)
                    .map_err(|skip| skip.to_string())
            });
            match desired {
                Ok(sized) => {
                    let signed = stored
                        .authorized
                        .get(vault)
                        .filter(|(pool, _)| *pool == sized.pool)
                        .map(|(_, amount)| *amount);
                    candidates
                        .entry(sized.pool.clone())
                        .or_default()
                        .push(Candidate {
                            index,
                            sized,
                            signed,
                        });
                    lines.push(None);
                }
                Err(reason) => lines.push(Some(PlanEntry::Skipped {
                    vault: vault.clone(),
                    skipped: reason,
                })),
            }
        }

        let committed = stored.committed_except(None);
        let mut budgets = BTreeMap::new();
        let mut allocated = Vec::new();
        for (pool, group) in candidates {
            let band_bps = group
                .iter()
                .map(|c| c.sized.max_slippage_bps)
                .chain(
                    stored
                        .allocations
                        .values()
                        .filter(|a| a.pool == pool)
                        .map(|a| a.band_bps),
                )
                .min()
                .unwrap_or(0);
            let held = committed.get(&pool).copied().unwrap_or(0);
            let shares =
                pool_budget(&group[0].sized, held, band_bps, &self.sizing).and_then(|budget| {
                    budgets.insert(pool.clone(), budget);
                    let open: Vec<u128> = group
                        .iter()
                        .filter(|c| c.signed.is_none())
                        .map(|c| c.sized.amount_in)
                        .collect();
                    pro_rata(&open, budget)
                });
            let mut shares = match shares {
                Ok(shares) => shares.into_iter(),
                Err(skip) => {
                    for c in &group {
                        lines[c.index] = Some(PlanEntry::Skipped {
                            vault: vaults[c.index].clone(),
                            skipped: skip.to_string(),
                        });
                    }
                    continue;
                }
            };
            for c in group {
                let amount = match c.signed {
                    Some(signed) => c.sized.amount_in.min(signed),
                    None => shares.next().unwrap_or(0),
                };
                let vault = vaults[c.index].clone();
                let usd = c.sized.price.usd_value(amount);
                lines[c.index] = Some(match usd {
                    Ok(usd) if amount > 0 && usd >= self.sizing.min_trade_usd => {
                        allocated.push((
                            vault.clone(),
                            Allocation {
                                pool: pool.clone(),
                                amount_in: amount,
                                band_bps: c.sized.max_slippage_bps,
                            },
                        ));
                        PlanEntry::Allocated {
                            vault,
                            amount_in: amount,
                        }
                    }
                    Ok(_) => PlanEntry::Skipped {
                        vault,
                        skipped: Skip::AllocationTooSmall.to_string(),
                    },
                    Err(skip) => PlanEntry::Skipped {
                        vault,
                        skipped: skip.to_string(),
                    },
                });
            }
        }
        stored.allocations.extend(allocated);
        Ok(PlanResponse {
            allocations: lines.into_iter().flatten().collect(),
            budget: budgets,
        })
    }

    /// What one vault would trade on its own: every vault limit and enclave
    /// guard, but no per-signal depth cap and no allocation.
    fn desired(
        &self,
        stored: &StoredSignal,
        vault: VaultSnapshot,
        market: &MarketRead,
    ) -> Result<SizedTrade, Skip> {
        let pools = pools_of(&vault, &market.pools);
        let usage = Usage {
            traded: &stored.used_by_others(&vault.vault),
            reserved: None,
            allocation: None,
        };
        size_trade_with(
            &stored.signal,
            &stored.record,
            &vault,
            &pools,
            &market.oracle,
            market.ledger.timestamp,
            usage,
            &self.sizing,
            Some(&self.pinned),
        )
    }

    /// The Soroban payload for `plan` and the enclave's signature over it.
    fn sign(
        &self,
        id: &[u8; 32],
        vault: [u8; 32],
        plan: &Plan,
        nonce: i64,
        expires_at_ledger: u32,
    ) -> Result<([u8; 32], [u8; 64]), ApiError> {
        let decode = |s: &str, what: &str| {
            auth::contract_id(s)
                .ok_or_else(|| ApiError::bad_request(format!("{what} is not a contract address")))
        };
        let call = SwapCall {
            vault,
            pool: decode(&plan.pool, "pool")?,
            token_in: decode(&plan.token_in, "token")?,
            in_idx: plan.in_idx,
            out_idx: plan.out_idx,
            amount_in: plan.amount_in,
            min_out: plan.min_out,
        };
        let payload = auth::auth_payload(
            &self.network_id,
            nonce,
            expires_at_ledger,
            &auth::swap_invocation(&call),
        );
        let signature = auth::sign_swap(self.keys.signing_key(), &payload, id, expires_at_ledger);
        Ok((payload, signature))
    }

    /// Input already authorized from `pool` for a held signal (tests and diagnostics).
    pub fn pool_usage(&self, commitment: &str, pool: &str) -> Option<u128> {
        let id = decode_hex32(commitment, "commitment").ok()?;
        let signals = self.signals();
        Some(signals.get(&id)?.used_in.get(pool).copied().unwrap_or(0))
    }

    /// A vault's fan-out allocation for a held signal (tests and diagnostics).
    pub fn allocation(&self, commitment: &str, vault: &str) -> Option<u128> {
        let id = decode_hex32(commitment, "commitment").ok()?;
        let signals = self.signals();
        Some(signals.get(&id)?.allocations.get(vault)?.amount_in)
    }

    /// What a held signal holds of a pool's depth: every vault's allocation or
    /// authorization, whichever is larger (tests and diagnostics).
    pub fn committed(&self, commitment: &str, pool: &str) -> Option<u128> {
        let id = decode_hex32(commitment, "commitment").ok()?;
        let signals = self.signals();
        let stored = signals.get(&id)?;
        Some(
            stored
                .committed_except(None)
                .get(pool)
                .copied()
                .unwrap_or(0),
        )
    }

    /// Number of decrypted signals currently held (for `/health`).
    pub fn held_signals(&self) -> usize {
        self.signals().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::{LedgerSnap, MemoryChain, MemoryState, VaultRead, VaultState};
    use crate::deployment::tests::{
        pinned, ORACLE, POOL, REGISTRY, TESTNET, USDC, VAULT_WASM, XLM,
    };
    use crate::signal::tests::{commitment_for, entry_json, LEADER, OTHER_LEADER};
    use crate::sizing::{AssetSnap, PolicySnap, PricePoint, Skip, VenueSnap};
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    use k256::PublicKey;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock, Weak,
    };

    const VAULT: &str = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
    const OTHER_VAULT: &str = "CBLKYPDVZ67CXU75VLYSY2HW6HDUZVPURYKL67ZLHZ56WXQOO2SURG3C";
    const NOW: u64 = 1_795_060_300;
    const ONE: i128 = 10_000_000;
    const SEQUENCE: u32 = 5_000;

    /// A vault of the pinned deployment holding 2,000 USDC.
    fn vault_snapshot(vault: &str) -> VaultSnapshot {
        VaultSnapshot {
            vault: vault.into(),
            paused: false,
            policy: PolicySnap {
                leader: LEADER.into(),
                assets: vec![
                    AssetSnap {
                        token: USDC.into(),
                        symbol: "USDC".into(),
                        decimals: 7,
                    },
                    AssetSnap {
                        token: XLM.into(),
                        symbol: "XLM".into(),
                        decimals: 7,
                    },
                ],
                venues: vec![VenueSnap {
                    pool: POOL.into(),
                    tokens: vec![USDC.into(), XLM.into()],
                }],
                funding_asset: USDC.into(),
                max_trade_bps: 5_000,
                max_trade_usd: 1_000 * ONE,
                max_daily_usd: 3_000 * ONE,
                max_daily_trades: 5,
                // The pool below charges 1% (like the Testnet demo pool), so
                // the oracle band has to leave room for fee plus slippage.
                max_slippage_bps: 250,
                max_signal_age_secs: 3_600,
                max_oracle_age_secs: 900,
                expires_at: NOW + 86_400,
            },
            balances: BTreeMap::from([(USDC.into(), 2_000 * ONE), (XLM.into(), 0)]),
            recent: vec![],
            signal_used: false,
        }
    }

    fn official(vault: &str) -> VaultRead {
        VaultRead {
            wasm_hash: Some(VAULT_WASM),
            state: Ok(VaultState {
                snapshot: vault_snapshot(vault),
                config: VaultConfigSnap {
                    enclave_registry: REGISTRY.into(),
                    signal_registry: REGISTRY.into(),
                    oracle: ORACLE.into(),
                },
            }),
        }
    }

    /// The chain the fixtures describe: two official vaults, a deep 1% pool
    /// priced at the oracle, fresh prices, and no signal committed yet.
    fn chain_state(pool_usdc: i128) -> MemoryState {
        MemoryState {
            ledger: LedgerSnap {
                sequence: SEQUENCE,
                timestamp: NOW,
            },
            records: BTreeMap::new(),
            vaults: BTreeMap::from([
                (VAULT.into(), official(VAULT)),
                (OTHER_VAULT.into(), official(OTHER_VAULT)),
            ]),
            pools: vec![PoolSnapshot {
                pool: POOL.into(),
                tokens: vec![USDC.into(), XLM.into()],
                // Priced at the oracle's 0.14 USD per XLM.
                reserves: vec![
                    (pool_usdc * ONE) as u128,
                    (pool_usdc * 50 / 7 * ONE) as u128,
                ],
                fee_bps: 100,
            }],
            oracle: OracleSnapshot {
                decimals: 14,
                prices: BTreeMap::from([
                    (
                        "USDC".into(),
                        PricePoint {
                            price: 100_000_000_000_000,
                            timestamp: NOW - 60,
                        },
                    ),
                    (
                        "XLM".into(),
                        PricePoint {
                            price: 14_000_000_000_000,
                            timestamp: NOW - 60,
                        },
                    ),
                ]),
            },
            estimate: None,
            fail: None,
        }
    }

    /// An enclave pinned to the fixture deployment, as the serving binary
    /// always is, and the in-memory chain it reads.
    struct Fx {
        e: Enclave,
        chain: Arc<MemoryChain>,
    }

    impl Fx {
        fn new() -> Self {
            Self::with_chain(chain_state(1_000_000))
        }

        fn with_chain(state: MemoryState) -> Self {
            Self::with(state, SizingConfig::default())
        }

        fn with(state: MemoryState, sizing: SizingConfig) -> Self {
            let chain = Arc::new(MemoryChain::new(state));
            Self {
                e: Enclave::new(
                    EnclaveKeys::generate(),
                    TESTNET,
                    sizing,
                    pinned(100),
                    chain.clone(),
                ),
                chain,
            }
        }

        /// Put `n` more official vaults on the chain, each holding 2,000 USDC
        /// (and `xlm` XLM), and return their addresses.
        fn add_vaults(&self, n: u8, xlm: i128) -> Vec<String> {
            let vaults: Vec<String> = (1..=n).map(vault_address).collect();
            self.chain.update(|c| {
                for v in &vaults {
                    let mut read = official(v);
                    read.state
                        .as_mut()
                        .unwrap()
                        .snapshot
                        .balances
                        .insert(XLM.into(), xlm);
                    c.vaults.insert(v.clone(), read);
                }
            });
            vaults
        }

        /// Change one vault on the chain.
        fn vault_at(&self, vault: &str, change: impl FnOnce(&mut VaultSnapshot)) {
            self.chain.update(|c| {
                let read = c.vaults.get_mut(vault).unwrap();
                change(&mut read.state.as_mut().unwrap().snapshot);
            });
        }

        fn plan(&self, id: &str, vaults: &[String]) -> Result<PlanResponse, ApiError> {
            self.e.plan(PlanRequest {
                commitment: id.into(),
                vaults: vaults.to_vec(),
            })
        }

        fn seal(&self, plaintext: &str) -> String {
            let key = hex::decode(self.e.keys().encryption_key).unwrap();
            let pk = PublicKey::from_sec1_bytes(&key).unwrap();
            hex::encode(ecies::encrypt(&pk, plaintext.as_bytes(), None))
        }

        /// Put a Signal Registry record for `commitment` on the chain, by `leader`,
        /// committing to `ciphertext` (hex).
        fn put_record(&self, commitment: &str, ciphertext: &str, leader: &str) {
            let id = decode_hex32(commitment, "commitment").unwrap();
            let record = SignalRecordSnap {
                leader: leader.into(),
                seq: 1,
                ledger: SEQUENCE - 10,
                timestamp: NOW - 10,
                ciphertext_hash: hex::encode(Sha256::digest(hex::decode(ciphertext).unwrap())),
            };
            self.chain.update(|c| {
                c.records.insert(id, record);
            });
        }

        /// `LEADER` seals `plaintext` and commits it; the relayer's submission.
        fn commit(&self, plaintext: &str) -> SubmitSignalRequest {
            let req = SubmitSignalRequest {
                commitment: hex::encode(commitment_for(plaintext.as_bytes())),
                ciphertext: self.seal(plaintext),
            };
            self.put_record(&req.commitment, &req.ciphertext, LEADER);
            req
        }

        fn submit(&self, plaintext: &str) -> (String, Result<SubmitSignalResponse, ApiError>) {
            let req = self.commit(plaintext);
            let id = req.commitment.clone();
            (id, self.e.submit_signal(req))
        }

        fn authorize_vault(&self, id: &str, vault: &str) -> Result<AuthorizeResponse, ApiError> {
            self.e.authorize(AuthorizeRequest {
                commitment: id.into(),
                vault: vault.into(),
                nonce: 42,
            })
        }

        fn authorize(&self, id: &str) -> Result<AuthorizeResponse, ApiError> {
            self.authorize_vault(id, VAULT)
        }

        /// Change `VAULT` on the chain.
        fn vault(&self, change: impl FnOnce(&mut VaultSnapshot)) {
            self.chain.update(|c| {
                let read = c.vaults.get_mut(VAULT).unwrap();
                change(&mut read.state.as_mut().unwrap().snapshot);
            });
        }
    }

    /// A distinct `C...` address for fixture vault `n`.
    fn vault_address(n: u8) -> String {
        stellar_strkey::Contract([n; 32])
            .to_string()
            .as_str()
            .to_owned()
    }

    /// A close of `size_bps` of the XLM position back into USDC: an exit.
    fn close_json(size_bps: u32) -> String {
        format!(
            r#"{{"v":1,"kind":"close","leader":"{LEADER}","base":"XLM","quote":"USDC","size_bps":{size_bps},"entry_ref":"{}","salt":"{}","ts":1795060600}}"#,
            "cd".repeat(32),
            "ef".repeat(32)
        )
    }

    /// The fixture pool's input reserve: 1,000,000 USDC.
    const DEEP_USDC: u128 = 1_000_000 * ONE as u128;

    /// The band budget of the fixture pool (1% fee, at the oracle) for an
    /// entry of USDC into XLM, vaults with a `band_bps` band, the default
    /// slippage and margin, up to the default 2% depth cap.
    fn entry_band_budget(band_bps: u32) -> u128 {
        crate::sizing::band_budget(
            DEEP_USDC,
            1_000_000 * 50 / 7 * ONE as u128,
            100,
            50,
            &crate::sizing::FairPrice {
                p_in: 100_000_000_000_000,
                p_out: 14_000_000_000_000,
                in_decimals: 7,
                out_decimals: 7,
                oracle_decimals: 14,
            },
            band_bps - 50,
            DEEP_USDC * 200 / 10_000,
        )
        .unwrap()
    }

    fn amounts(plan: &PlanResponse) -> BTreeMap<String, u128> {
        plan.allocations
            .iter()
            .filter_map(|a| match a {
                PlanEntry::Allocated { vault, amount_in } => Some((vault.clone(), *amount_in)),
                PlanEntry::Skipped { .. } => None,
            })
            .collect()
    }

    fn skips(plan: &PlanResponse) -> BTreeMap<String, String> {
        plan.allocations
            .iter()
            .filter_map(|a| match a {
                PlanEntry::Skipped { vault, skipped } => Some((vault.clone(), skipped.clone())),
                PlanEntry::Allocated { .. } => None,
            })
            .collect()
    }

    fn message<T: std::fmt::Debug>(res: Result<T, ApiError>) -> (u16, String) {
        let err = res.unwrap_err();
        (err.status, err.message)
    }

    fn signed(response: Result<AuthorizeResponse, ApiError>) -> (Plan, ProofOut, String, u32) {
        match response {
            Ok(AuthorizeResponse::Signed {
                plan,
                proof,
                auth_payload,
                signature_expiration_ledger,
            }) => (plan, proof, auth_payload, signature_expiration_ledger),
            other => panic!("expected a signed authorization, got {other:?}"),
        }
    }

    fn is_signed(response: Result<AuthorizeResponse, ApiError>) -> bool {
        matches!(response, Ok(AuthorizeResponse::Signed { .. }))
    }

    fn skip_reason(response: Result<AuthorizeResponse, ApiError>) -> String {
        match response {
            Ok(AuthorizeResponse::Skipped { reason }) => reason,
            other => panic!("expected a skip, got {other:?}"),
        }
    }

    #[test]
    fn accepts_a_sealed_signal_and_signs_a_verifiable_authorization() {
        let fx = Fx::new();
        let (id, res) = fx.submit(&entry_json(2_500));
        assert_eq!(res, Ok(SubmitSignalResponse { accepted: true }));

        let (plan, proof, auth_payload, expiration) = signed(fx.authorize(&id));
        assert_eq!(plan.amount_in, (500 * ONE) as u128);
        assert_eq!(proof.signal, id);
        // The enclave chose the expiry: the ledger it read, plus 20.
        assert_eq!(proof.expires_at_ledger, SEQUENCE + INTENT_LEDGERS);
        assert_eq!(expiration, SEQUENCE + INTENT_LEDGERS);

        // Recompute the payload independently and verify the signature over it.
        let call = SwapCall {
            vault: auth::contract_id(VAULT).unwrap(),
            pool: auth::contract_id(POOL).unwrap(),
            token_in: auth::contract_id(USDC).unwrap(),
            in_idx: 0,
            out_idx: 1,
            amount_in: plan.amount_in,
            min_out: plan.min_out,
        };
        let payload = auth::auth_payload(
            &auth::network_id(TESTNET),
            42,
            expiration,
            &auth::swap_invocation(&call),
        );
        assert_eq!(auth_payload, hex::encode(payload));
        let vk = VerifyingKey::from_bytes(
            &hex::decode(fx.e.keys().signing_key)
                .unwrap()
                .try_into()
                .unwrap(),
        )
        .unwrap();
        let sig =
            Signature::from_bytes(&hex::decode(&proof.signature).unwrap().try_into().unwrap());
        let signal: [u8; 32] = hex::decode(&id).unwrap().try_into().unwrap();
        vk.verify(
            &auth::swap_message(&payload, &signal, proof.expires_at_ledger),
            &sig,
        )
        .unwrap();
    }

    #[test]
    fn the_plan_follows_the_chain() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let (first, ..) = signed(fx.authorize(&id));
        assert_eq!(first.amount_in, (500 * ONE) as u128);

        // The vault's balance on the chain sizes the trade.
        fx.vault(|v| {
            v.balances.insert(USDC.into(), 1_000 * ONE);
        });
        // The pool's own quote prices it: min_out is that quote less 0.5%.
        let quote = 3_500 * ONE as u128;
        fx.chain.update(|c| {
            c.estimate = Some(quote);
            c.ledger.sequence = 7_777;
        });
        let (plan, proof, _, expiration) = signed(fx.authorize(&id));
        assert_eq!(plan.amount_in, (250 * ONE) as u128);
        assert_eq!(plan.min_out, quote * 9_950 / 10_000);
        assert_eq!((proof.expires_at_ledger, expiration), (7_797, 7_797));

        // A quote below the vault's oracle band is not signed.
        fx.chain.update(|c| c.estimate = Some(1_000 * ONE as u128));
        assert_eq!(
            skip_reason(fx.authorize(&id)),
            Skip::PoolOutsideOracleBand.to_string()
        );
        // Nor is one the pool could not pay.
        fx.chain
            .update(|c| c.estimate = Some(c.pools[0].reserves[1]));
        assert!(skip_reason(fx.authorize(&id)).contains("snapshot is invalid"));
    }

    #[test]
    fn requests_cannot_carry_chain_state() {
        // The earlier request shapes, carrying snapshots, are refused outright.
        let old_signal = serde_json::json!({
            "commitment": "ab".repeat(32),
            "ciphertext": "00",
            "record": { "leader": LEADER, "seq": 1, "ledger": 1, "timestamp": 1, "ciphertext_hash": "00".repeat(32) },
        });
        assert!(serde_json::from_value::<SubmitSignalRequest>(old_signal).is_err());
        for extra in [
            "ledger",
            "pools",
            "oracle",
            "auth",
            "signature_expiration_ledger",
        ] {
            let mut body =
                serde_json::json!({ "commitment": "ab".repeat(32), "vault": VAULT, "nonce": "42" });
            body[extra] = serde_json::json!({});
            assert!(
                serde_json::from_value::<AuthorizeRequest>(body).is_err(),
                "{extra}"
            );
        }
        let body =
            serde_json::json!({ "commitment": "ab".repeat(32), "vault": VAULT, "nonce": "42" });
        let req: AuthorizeRequest = serde_json::from_value(body).unwrap();
        assert_eq!(req.nonce, 42);
    }

    #[test]
    fn a_signal_that_is_not_on_chain_is_not_held() {
        let fx = Fx::new();
        let plaintext = entry_json(2_500);
        let req = SubmitSignalRequest {
            commitment: hex::encode(commitment_for(plaintext.as_bytes())),
            ciphertext: fx.seal(&plaintext),
        };
        assert_eq!(
            message(fx.e.submit_signal(req)),
            (409, "commitment is not on-chain yet".into())
        );
        assert_eq!(fx.e.held_signals(), 0);
        // Once the leader's commit lands, the same submission is accepted.
        assert_eq!(
            fx.submit(&plaintext).1,
            Ok(SubmitSignalResponse { accepted: true })
        );
    }

    #[test]
    fn signs_only_for_the_official_vault_code_and_config() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));

        // Another contract's code, even with a perfect vault state.
        fx.chain.update(|c| {
            c.vaults.get_mut(VAULT).unwrap().wasm_hash = Some([0xee; 32]);
        });
        assert_eq!(skip_reason(fx.authorize(&id)), NOT_OFFICIAL_VAULT);
        // Code that does not even answer the vault's views is skipped, not a 502.
        fx.chain.update(|c| {
            c.vaults.get_mut(VAULT).unwrap().state = Err(ChainError("no such function".into()));
        });
        assert_eq!(skip_reason(fx.authorize(&id)), NOT_OFFICIAL_VAULT);
        // No contract at all.
        let nowhere = "CB6QQMGGQB775GZVLW3SPGNXNXRLSQXRE36EICLMFGFAORW2JVFLWG6C";
        assert_eq!(
            skip_reason(fx.authorize_vault(&id, nowhere)),
            NOT_OFFICIAL_VAULT
        );

        // The official code bound to another registry, or another oracle.
        type Rebind = fn(&mut VaultConfigSnap);
        let rebinds: [Rebind; 3] = [
            |c| c.signal_registry = USDC.into(),
            |c| c.enclave_registry = USDC.into(),
            |c| c.oracle = USDC.into(),
        ];
        for rebind in rebinds {
            fx.chain.update(|c| {
                let mut read = official(VAULT);
                rebind(&mut read.state.as_mut().unwrap().config);
                c.vaults.insert(VAULT.into(), read);
            });
            assert_eq!(skip_reason(fx.authorize(&id)), FOREIGN_CONFIG);
        }
        assert_eq!(fx.e.pool_usage(&id, POOL), Some(0));

        // The official vault reading fails only once its code is known to be the vault's.
        fx.chain.update(|c| {
            let mut read = official(VAULT);
            read.state = Err(ChainError("RPC timed out".into()));
            c.vaults.insert(VAULT.into(), read);
        });
        assert_eq!(fx.authorize(&id).unwrap_err().status, 502);
        fx.chain.update(|c| {
            c.vaults
                .insert(VAULT.into(), official(VAULT))
                .map(|_| ())
                .unwrap()
        });
        assert!(is_signed(fx.authorize(&id)));
    }

    #[test]
    fn a_failed_chain_read_is_a_502_and_changes_nothing() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        assert!(is_signed(fx.authorize(&id)));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));

        fx.chain.update(|c| c.fail = Some("RPC timed out".into()));
        let (status, msg) = message(fx.authorize_vault(&id, OTHER_VAULT));
        assert_eq!(
            (status, msg.as_str()),
            (502, "chain read failed: RPC timed out")
        );
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
        let req = fx.commit(&entry_json(100));
        assert_eq!(fx.e.submit_signal(req).unwrap_err().status, 502);
        assert_eq!(fx.e.held_signals(), 1);

        // A ledger the expiry would overflow is a bad read too.
        fx.chain.update(|c| {
            c.fail = None;
            c.ledger.sequence = u32::MAX - INTENT_LEDGERS + 1;
        });
        assert_eq!(fx.authorize(&id).unwrap_err().status, 502);
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
    }

    #[test]
    fn an_unknown_signal_is_a_404_before_any_chain_read() {
        let fx = Fx::new();
        fx.chain
            .update(|c| c.fail = Some("must not be read".into()));
        assert_eq!(
            message(fx.authorize(&"00".repeat(32))),
            (404, "unknown signal".into())
        );
        // A malformed request is refused before that.
        assert_eq!(fx.authorize("zz").unwrap_err().status, 400);
        assert_eq!(
            fx.authorize_vault(&"00".repeat(32), "CVAULT")
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            fx.authorize_vault(&"00".repeat(32), LEADER)
                .unwrap_err()
                .status,
            400
        );
    }

    #[test]
    fn re_authorizing_a_vault_replaces_its_pool_depth_usage() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        assert!(is_signed(fx.authorize(&id)));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
        // A retry (the first transaction never landed) is signed again, without double counting.
        assert!(is_signed(fx.authorize(&id)));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
        // The vault's one-trade-per-signal rule is what stops a second execution.
        fx.vault(|v| v.signal_used = true);
        assert_eq!(skip_reason(fx.authorize(&id)), Skip::SignalUsed.to_string());
        // That skip means the trade landed, so its input still counts against the pool.
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
    }

    #[test]
    fn a_refused_request_leaves_the_pool_usage_as_it_was() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        assert!(is_signed(fx.authorize(&id)));

        // The same vault asks again while the chain shows a state the enclave
        // refuses: its signed authorization is still out there, and stays in the accounting.
        fx.vault(|v| v.policy.assets[0].decimals = 300);
        assert!(skip_reason(fx.authorize(&id)).contains("snapshot is invalid"));
        assert_eq!(fx.authorize_vault(&id, "CVAULT").unwrap_err().status, 400);
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));

        // A second vault adds to it.
        assert!(is_signed(fx.authorize_vault(&id, OTHER_VAULT)));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((1_000 * ONE) as u128));
    }

    /// A chain whose first quote lets another vault take the signal's pool
    /// depth before the quoted vault is signed, as a concurrent request could.
    struct RacingChain {
        inner: MemoryChain,
        enclave: OnceLock<Weak<Enclave>>,
        raced: AtomicBool,
        signal: String,
    }

    impl ChainReader for RacingChain {
        fn ledger(&self) -> Result<LedgerSnap, ChainError> {
            self.inner.ledger()
        }
        fn signal_record(&self, c: &[u8; 32]) -> Result<Option<SignalRecordSnap>, ChainError> {
            self.inner.signal_record(c)
        }
        fn vault(
            &self,
            v: &str,
            c: &[u8; 32],
            t: &[String],
        ) -> Result<crate::chain::VaultRead, ChainError> {
            self.inner.vault(v, c, t)
        }
        fn pools(&self, p: &[String]) -> Result<Vec<PoolSnapshot>, ChainError> {
            self.inner.pools(p)
        }
        fn oracle(&self, o: &str, s: &[String]) -> Result<OracleSnapshot, ChainError> {
            self.inner.oracle(o, s)
        }
        fn estimate_swap(
            &self,
            pool: &str,
            i: u32,
            o: u32,
            amount: u128,
        ) -> Result<u128, ChainError> {
            if !self.raced.swap(true, Ordering::SeqCst) {
                let enclave = self.enclave.get().unwrap().upgrade().unwrap();
                let other = enclave.authorize(AuthorizeRequest {
                    commitment: self.signal.clone(),
                    vault: OTHER_VAULT.into(),
                    nonce: 7,
                });
                assert!(
                    matches!(other, Ok(AuthorizeResponse::Signed { .. })),
                    "{other:?}"
                );
            }
            self.inner.estimate_swap(pool, i, o, amount)
        }
    }

    #[test]
    fn a_quote_is_never_applied_to_a_trade_whose_size_changed() {
        // A pool of 30,000 USDC: one signal may take 2% of it, 600 USDC, across all vaults.
        // Its price impact needs the vaults' widest oracle band.
        let mut shallow = chain_state(30_000);
        for read in shallow.vaults.values_mut() {
            read.state
                .as_mut()
                .unwrap()
                .snapshot
                .policy
                .max_slippage_bps = 500;
        }
        let plaintext = entry_json(2_500);
        let id = hex::encode(commitment_for(plaintext.as_bytes()));
        let racing = Arc::new(RacingChain {
            inner: MemoryChain::new(shallow),
            enclave: OnceLock::new(),
            raced: AtomicBool::new(false),
            signal: id.clone(),
        });
        // The other vault's authorization never lands here, so the enclave's
        // estimate of the pool before this signal is off by twice its share
        // (see `check_pool_deviation`): allow for it.
        let sizing = SizingConfig {
            max_pool_deviation_bps: 1_000,
            ..SizingConfig::default()
        };
        let e = Arc::new(Enclave::new(
            EnclaveKeys::generate(),
            TESTNET,
            sizing,
            pinned(100),
            racing.clone(),
        ));
        racing.enclave.set(Arc::downgrade(&e)).unwrap();
        let key = hex::decode(e.keys().encryption_key).unwrap();
        let sealed = ecies::encrypt(
            &PublicKey::from_sec1_bytes(&key).unwrap(),
            plaintext.as_bytes(),
            None,
        );
        let record = SignalRecordSnap {
            leader: LEADER.into(),
            seq: 1,
            ledger: SEQUENCE - 10,
            timestamp: NOW - 10,
            ciphertext_hash: hex::encode(Sha256::digest(&sealed)),
        };
        racing.inner.update(|c| {
            c.records
                .insert(commitment_for(plaintext.as_bytes()), record);
        });
        let req = SubmitSignalRequest {
            commitment: id.clone(),
            ciphertext: hex::encode(&sealed),
        };
        assert!(e.submit_signal(req).is_ok());

        // VAULT is sized at 500 USDC and quoted; meanwhile OTHER_VAULT takes 500
        // of the 600. VAULT is sized again, quoted again, and signed for the 100 left.
        let (plan, ..) = signed(e.authorize(AuthorizeRequest {
            commitment: id.clone(),
            vault: VAULT.into(),
            nonce: 42,
        }));
        assert_eq!(plan.amount_in, (100 * ONE) as u128);
        let quote = racing
            .inner
            .estimate_swap(POOL, 0, 1, plan.amount_in)
            .unwrap();
        assert_eq!(plan.min_out, quote * 9_950 / 10_000);
        assert_eq!(e.pool_usage(&id, POOL), Some((600 * ONE) as u128));
    }

    /// A chain whose reads all succeed but whose pool will not quote.
    struct NoQuote(MemoryChain);

    impl ChainReader for NoQuote {
        fn ledger(&self) -> Result<LedgerSnap, ChainError> {
            self.0.ledger()
        }
        fn signal_record(&self, c: &[u8; 32]) -> Result<Option<SignalRecordSnap>, ChainError> {
            self.0.signal_record(c)
        }
        fn vault(&self, v: &str, c: &[u8; 32], t: &[String]) -> Result<VaultRead, ChainError> {
            self.0.vault(v, c, t)
        }
        fn pools(&self, p: &[String]) -> Result<Vec<PoolSnapshot>, ChainError> {
            self.0.pools(p)
        }
        fn oracle(&self, o: &str, s: &[String]) -> Result<OracleSnapshot, ChainError> {
            self.0.oracle(o, s)
        }
        fn estimate_swap(&self, _: &str, _: u32, _: u32, _: u128) -> Result<u128, ChainError> {
            Err(ChainError("estimate_swap timed out".into()))
        }
    }

    #[test]
    fn a_failed_quote_is_a_502_and_changes_nothing() {
        let chain = Arc::new(NoQuote(MemoryChain::new(chain_state(1_000_000))));
        let e = Enclave::new(
            EnclaveKeys::generate(),
            TESTNET,
            SizingConfig::default(),
            pinned(100),
            chain.clone(),
        );
        let plaintext = entry_json(2_500);
        let key = hex::decode(e.keys().encryption_key).unwrap();
        let sealed = ecies::encrypt(
            &PublicKey::from_sec1_bytes(&key).unwrap(),
            plaintext.as_bytes(),
            None,
        );
        let id = commitment_for(plaintext.as_bytes());
        let record = SignalRecordSnap {
            leader: LEADER.into(),
            seq: 1,
            ledger: SEQUENCE - 10,
            timestamp: NOW - 10,
            ciphertext_hash: hex::encode(Sha256::digest(&sealed)),
        };
        chain.0.update(|c| {
            c.records.insert(id, record);
        });
        e.submit_signal(SubmitSignalRequest {
            commitment: hex::encode(id),
            ciphertext: hex::encode(&sealed),
        })
        .unwrap();

        // Everything else reads; the trade is sized; the pool will not quote it.
        let res = e.authorize(AuthorizeRequest {
            commitment: hex::encode(id),
            vault: VAULT.into(),
            nonce: 42,
        });
        assert_eq!(
            message(res),
            (502, "chain read failed: estimate_swap timed out".into())
        );
        assert_eq!(e.pool_usage(&hex::encode(id), POOL), Some(0));
        assert_eq!(e.held_signals(), 1);
    }

    #[test]
    fn refuses_pools_and_assets_outside_the_pinned_deployment() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));

        // A pool the deployment file does not list: the enclave does not even read it.
        fx.vault(|v| v.policy.venues[0].pool = OTHER_VAULT.into());
        assert_eq!(skip_reason(fx.authorize(&id)), Skip::NoVenue.to_string());
        fx.vault(|v| v.policy.venues[0].pool = POOL.into());

        // The pinned pool, charging another fee than the deployment pins.
        fx.chain.update(|c| c.pools[0].fee_bps = 30);
        assert!(skip_reason(fx.authorize(&id)).contains("snapshot is invalid"));
        fx.chain.update(|c| c.pools[0].fee_bps = 100);

        // The supported ticker, pointing at another token.
        fx.vault(|v| {
            v.policy.assets[0].token = OTHER_VAULT.into();
            v.policy.funding_asset = OTHER_VAULT.into();
            v.balances = BTreeMap::from([(OTHER_VAULT.into(), 2_000 * ONE)]);
        });
        assert_eq!(
            skip_reason(fx.authorize(&id)),
            Skip::UnsupportedAsset("USDC".into()).to_string()
        );

        assert_eq!(fx.e.pool_usage(&id, POOL), Some(0));
        fx.chain.update(|c| {
            c.vaults
                .insert(VAULT.into(), official(VAULT))
                .map(|_| ())
                .unwrap()
        });
        assert!(is_signed(fx.authorize(&id)));
    }

    #[test]
    fn drops_signals_when_they_expire() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let (other, _) = fx.submit(&entry_json(100));
        assert_eq!(fx.e.held_signals(), 2);

        // Time passes for the first signal only. No new signal has to arrive for it to go.
        let key: [u8; 32] = hex::decode(&id).unwrap().try_into().unwrap();
        fx.e.signals
            .lock()
            .unwrap()
            .get_mut(&key)
            .unwrap()
            .expires_at = Instant::now();
        assert_eq!(fx.e.held_signals(), 1);
        assert_eq!(fx.authorize(&id).unwrap_err().status, 404);
        assert!(is_signed(fx.authorize(&other)));
    }

    #[test]
    fn holds_a_bounded_number_of_signals() {
        let fx = Fx::new();
        let (held, _) = fx.submit(&entry_json(2_500));
        {
            let mut signals = fx.e.signals.lock().unwrap();
            let template = Signal::parse(entry_json(1).as_bytes()).unwrap();
            let record = SignalRecordSnap {
                leader: LEADER.into(),
                seq: 1,
                ledger: 1,
                timestamp: NOW,
                ciphertext_hash: "00".repeat(32),
            };
            for n in 1..MAX_HELD_SIGNALS as u64 {
                let mut id = [0u8; 32];
                id[..8].copy_from_slice(&n.to_be_bytes());
                signals.insert(id, StoredSignal::new(template.clone(), record.clone()));
            }
        }
        assert_eq!(fx.e.held_signals(), MAX_HELD_SIGNALS);

        // Full: a new signal is turned away, with a status that says "later".
        let (_, refused) = fx.submit(&entry_json(100));
        let refused = refused.unwrap_err();
        assert_eq!(refused.status, 429);
        assert!(refused.message.contains("retry"), "{}", refused.message);
        assert_eq!(fx.e.held_signals(), MAX_HELD_SIGNALS);

        // A signal that is already held is still acknowledged and still usable.
        assert_eq!(
            fx.submit(&entry_json(2_500)).1,
            Ok(SubmitSignalResponse { accepted: true })
        );
        assert!(is_signed(fx.authorize(&held)));
    }

    #[test]
    fn keeps_working_after_a_panic_poisoned_the_lock() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let panicked = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _held = fx.e.signals.lock().unwrap();
                    panic!("forced, while holding the signals lock");
                })
                .join()
        });
        assert!(panicked.is_err() && fx.e.signals.is_poisoned());

        assert_eq!(fx.e.held_signals(), 1);
        assert!(is_signed(fx.authorize(&id)));
        assert_eq!(
            fx.submit(&entry_json(100)).1,
            Ok(SubmitSignalResponse { accepted: true })
        );
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((500 * ONE) as u128));
    }

    #[test]
    fn refuses_a_ciphertext_that_does_not_match_its_commitment() {
        let fx = Fx::new();
        let mut req = fx.commit(&entry_json(2_500));
        // Another commitment that is on-chain, for this very ciphertext.
        req.commitment = hex::encode(commitment_for(entry_json(100).as_bytes()));
        fx.put_record(&req.commitment, &req.ciphertext, LEADER);
        assert_eq!(
            message(fx.e.submit_signal(req)),
            (400, "plaintext does not match the commitment".into())
        );
        assert_eq!(fx.e.held_signals(), 0);
    }

    #[test]
    fn refuses_the_same_plaintext_committed_by_another_leader() {
        // The leader-bound commitment of these exact bytes under another account:
        // what someone front-running the leader's commit would have registered.
        let fx = Fx::new();
        let plaintext = entry_json(2_500);
        let other = crate::signal::account_key(OTHER_LEADER).unwrap();
        let inner = crate::signal::inner_hash(plaintext.as_bytes());
        let req = SubmitSignalRequest {
            commitment: hex::encode(crate::signal::commitment(&other, &inner).unwrap()),
            ciphertext: fx.seal(&plaintext),
        };
        fx.put_record(&req.commitment, &req.ciphertext, OTHER_LEADER);
        assert_eq!(
            message(fx.e.submit_signal(req)),
            (400, "plaintext does not match the commitment".into())
        );
        assert_eq!(fx.e.held_signals(), 0);
    }

    #[test]
    fn reveals_nothing_about_the_plaintext_before_the_commitment_matches() {
        let fx = Fx::new();
        let good = entry_json(2_500);
        let plaintexts = [
            good.clone(),
            // Parses as JSON, names the leader, fails validation.
            good.replace(r#""size_bps":2500"#, r#""size_bps":0"#),
            // A leader that is not a G... strkey.
            good.replace(LEADER, "GBAD"),
            // No leader at all, and not JSON.
            r#"{"v":1}"#.to_string(),
            "not json".to_string(),
        ];
        for plaintext in &plaintexts {
            let req = SubmitSignalRequest {
                commitment: "ab".repeat(32),
                ciphertext: fx.seal(plaintext),
            };
            fx.put_record(&req.commitment, &req.ciphertext, LEADER);
            assert_eq!(
                message(fx.e.submit_signal(req)),
                (400, "plaintext does not match the commitment".into()),
                "{plaintext}"
            );
        }

        // Once the commitment matches, the parse error is reported.
        let (_, res) = fx.submit(&plaintexts[1]);
        assert_eq!(
            message(res),
            (400, "invalid signal: size_bps must be 1..=10000".into())
        );
        assert_eq!(fx.e.held_signals(), 0);
    }

    #[test]
    fn refuses_a_ciphertext_that_is_not_the_one_the_leader_committed() {
        let fx = Fx::new();
        let plaintext = entry_json(2_500);
        let committed = fx.commit(&plaintext);

        // The same signal sealed again: it decrypts to the committed plaintext,
        // but it is not the ciphertext whose hash is on-chain.
        let resealed = SubmitSignalRequest {
            commitment: committed.commitment.clone(),
            ciphertext: fx.seal(&plaintext),
        };
        assert_eq!(
            message(fx.e.submit_signal(resealed)),
            (
                400,
                "ciphertext does not match the hash the leader committed".into()
            )
        );

        // Checked before decrypting: bytes that would not even open get the same answer.
        let garbage = SubmitSignalRequest {
            commitment: committed.commitment.clone(),
            ciphertext: "00".repeat(200),
        };
        assert_eq!(
            message(fx.e.submit_signal(garbage)),
            (
                400,
                "ciphertext does not match the hash the leader committed".into()
            )
        );
        assert_eq!(fx.e.held_signals(), 0);

        assert_eq!(
            fx.e.submit_signal(committed),
            Ok(SubmitSignalResponse { accepted: true })
        );
    }

    #[test]
    fn refuses_a_signal_from_a_different_leader_than_its_commitment() {
        let fx = Fx::new();
        let req = fx.commit(&entry_json(2_500));
        fx.put_record(&req.commitment, &req.ciphertext, OTHER_LEADER);
        assert!(fx
            .e
            .submit_signal(req)
            .unwrap_err()
            .message
            .contains("leader"));
        assert_eq!(fx.e.held_signals(), 0);
    }

    #[test]
    fn refuses_garbage_and_foreign_ciphertexts() {
        let fx = Fx::new();
        let other = Fx::new();
        let plaintext = entry_json(2_500);
        let foreign = other.commit(&plaintext);
        fx.put_record(&foreign.commitment, &foreign.ciphertext, LEADER);
        assert_eq!(
            message(fx.e.submit_signal(foreign)),
            (
                400,
                "ciphertext does not open with this enclave's key".into()
            )
        );
        let res = fx.e.submit_signal(SubmitSignalRequest {
            commitment: "zz".into(),
            ciphertext: "00".into(),
        });
        assert_eq!(res.unwrap_err().status, 400);
        let res = fx.e.submit_signal(SubmitSignalRequest {
            commitment: "ab".repeat(32),
            ciphertext: "not hex".into(),
        });
        assert_eq!(res.unwrap_err().status, 400);
    }

    #[test]
    fn responses_never_contain_private_levels() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let res = serde_json::to_string(&fx.authorize(&id).unwrap()).unwrap();
        assert!(
            !res.contains("0.16") && !res.contains("0.12") && !res.contains("take_profit"),
            "{res}"
        );
    }

    // --- Fan-out: /plan ---

    #[test]
    fn plan_scales_pro_rata_when_the_band_binds() {
        // Ten vaults each want 500 USDC (25% of 2,000). The 1% pool is deep
        // (2% depth cap = 20,000 USDC), but after its fee and the enclave's
        // slippage a 2.5% band less the 0.5% margin leaves room for only
        // about 2,600 USDC before the last unit's fill leaves the band.
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        let plan = fx.plan(&id, &vaults).unwrap();

        let budget = entry_band_budget(250);
        assert!((2_500 * ONE as u128..2_700 * ONE as u128).contains(&budget));
        assert_eq!(plan.budget, BTreeMap::from([(POOL.to_string(), budget)]));
        let got = amounts(&plan);
        assert_eq!(got.len(), 10);
        let share = 500 * ONE as u128 * budget / (5_000 * ONE as u128);
        assert!(got.values().all(|a| *a == share), "{got:?}");
        assert!(got.values().sum::<u128>() <= budget);
        // Stored, and it is what the signal now holds of the pool.
        assert_eq!(fx.e.allocation(&id, &vaults[0]), Some(share));
        assert_eq!(fx.e.committed(&id, POOL), Some(share * 10));
        // Planning signs nothing and leaves the authorized flow alone.
        assert_eq!(fx.e.pool_usage(&id, POOL), Some(0));
    }

    #[test]
    fn plan_allocates_in_full_when_the_budget_allows() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let plan = fx.plan(&id, &[VAULT.into(), OTHER_VAULT.into()]).unwrap();
        assert_eq!(
            plan.allocations,
            vec![
                PlanEntry::Allocated {
                    vault: VAULT.into(),
                    amount_in: (500 * ONE) as u128
                },
                PlanEntry::Allocated {
                    vault: OTHER_VAULT.into(),
                    amount_in: (500 * ONE) as u128
                },
            ]
        );
        assert_eq!(plan.budget[POOL], entry_band_budget(250));
    }

    #[test]
    fn the_budget_is_the_depth_cap_when_it_binds_first() {
        // A depth cap of 0.1% of the reserve (1,000 USDC) is below the band
        // budget (about 2,600 USDC): the cap decides.
        let sizing = SizingConfig {
            max_pool_share_bps: 10,
            ..SizingConfig::default()
        };
        let fx = Fx::with(chain_state(1_000_000), sizing);
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        let plan = fx.plan(&id, &vaults).unwrap();
        let cap = (1_000 * ONE) as u128;
        assert!(cap < entry_band_budget(250));
        assert_eq!(plan.budget[POOL], cap);
        assert!(amounts(&plan).values().all(|a| *a == (100 * ONE) as u128));

        // The cap holds against /authorize too: a vault outside the plan finds
        // the whole depth set aside for the planned ones.
        assert_eq!(
            skip_reason(fx.authorize(&id)),
            Skip::PoolDepthExhausted.to_string()
        );
        // A planned vault is signed for its allocation, and the total stays at the cap.
        let (plan, ..) = signed(fx.authorize_vault(&id, &vaults[0]));
        assert_eq!(plan.amount_in, (100 * ONE) as u128);
        assert_eq!(fx.e.committed(&id, POOL), Some(cap));
    }

    #[test]
    fn a_re_plan_never_grows_an_allocation() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        let first = amounts(&fx.plan(&id, &vaults[..4]).unwrap());
        assert!(first.values().all(|a| *a == (500 * ONE) as u128));

        // The vault now holds four times as much, and the plan is asked again,
        // alone and among others: it keeps what it was given, unread.
        fx.vault_at(&vaults[0], |v| {
            v.balances.insert(USDC.into(), 8_000 * ONE);
        });
        fx.chain
            .update(|c| c.fail = Some("must not be read".into()));
        let again = fx.plan(&id, &vaults[..1]).unwrap();
        assert_eq!(amounts(&again)[&vaults[0]], (500 * ONE) as u128);
        assert!(again.budget.is_empty());
        fx.chain.update(|c| c.fail = None);
        let wider = fx.plan(&id, &vaults).unwrap();
        for v in &vaults[..4] {
            assert_eq!(amounts(&wider)[v], first[v], "{v}");
        }
        // The six new vaults share what the first four left.
        let left = entry_band_budget(250) - 2_000 * ONE as u128;
        assert_eq!(wider.budget[POOL], left);
        let share = 500 * ONE as u128 * left / (3_000 * ONE as u128);
        for v in &vaults[4..] {
            assert_eq!(amounts(&wider)[v], share, "{v}");
        }
    }

    #[test]
    fn a_vault_listed_twice_counts_once() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        let mut doubled: Vec<String> = vaults.iter().flat_map(|v| [v.clone(), v.clone()]).collect();
        doubled.extend(vec![vaults[0].clone(); 50]);
        let plan = fx.plan(&id, &doubled).unwrap();
        assert_eq!(plan.allocations.len(), 10);
        let order: Vec<&String> = plan
            .allocations
            .iter()
            .map(|a| match a {
                PlanEntry::Allocated { vault, .. } | PlanEntry::Skipped { vault, .. } => vault,
            })
            .collect();
        assert_eq!(order, vaults.iter().collect::<Vec<_>>());
        // The same shares as listing each once.
        let share = 500 * ONE as u128 * entry_band_budget(250) / (5_000 * ONE as u128);
        assert!(amounts(&plan).values().all(|a| *a == share));

        // Duplicates do not count towards the limit either; distinct vaults do.
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let many: Vec<String> = (1..=200).map(vault_address).collect();
        let mut listed = many.clone();
        listed.extend(many.iter().cloned());
        assert!(fx.plan(&id, &listed).is_ok());
        listed.push(vault_address(201));
        assert_eq!(fx.plan(&id, &listed).unwrap_err().status, 400);
    }

    #[test]
    fn slicing_or_repeating_plans_cannot_exceed_the_budget() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(12, 0);
        let budget = entry_band_budget(250);

        // Slices of three, then the whole list twice more, then once more in reverse.
        for slice in vaults.chunks(3) {
            fx.plan(&id, slice).unwrap();
            assert!(fx.e.committed(&id, POOL).unwrap() <= budget);
        }
        let all = fx.plan(&id, &vaults).unwrap();
        fx.plan(&id, &vaults).unwrap();
        let mut reversed = vaults.clone();
        reversed.reverse();
        fx.plan(&id, &reversed).unwrap();
        let total: u128 = amounts(&all).values().sum();
        assert!(total <= budget, "{total} > {budget}");
        assert_eq!(fx.e.committed(&id, POOL), Some(total));
        // The first slices took what they wanted; the budget ran out on the way.
        assert_eq!(amounts(&all)[&vaults[0]], (500 * ONE) as u128);
        assert!(skips(&all)
            .values()
            .all(|r| r == "allocation below the minimum trade"));

        // Authorizing every planned vault keeps the total where the plans put it.
        for v in amounts(&all).keys() {
            assert!(is_signed(fx.authorize_vault(&id, v)), "{v}");
        }
        assert_eq!(fx.e.committed(&id, POOL), Some(total));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some(total));
    }

    #[test]
    fn authorizing_between_slices_cannot_exceed_the_budget() {
        // Plan a slice, sign it (the fills have not landed yet), plan the next:
        // signed input must not be counted as already in the pool's price and
        // then again as committed, which would leave it free.
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(12, 0);
        let budget = entry_band_budget(250);
        for slice in vaults.chunks(3) {
            let plan = fx.plan(&id, slice).unwrap();
            for v in amounts(&plan).keys() {
                assert!(is_signed(fx.authorize_vault(&id, v)), "{v}");
            }
            let committed = fx.e.committed(&id, POOL).unwrap();
            assert!(committed <= budget, "{committed} > {budget}");
        }
    }

    #[test]
    fn a_later_plan_is_held_to_the_tightest_band_already_planned() {
        // The first vault accepts 2.5%, the next 5%: the second plan is still
        // held to 2.5%, since the relayer may land the first vault last.
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        for v in &vaults[1..] {
            fx.vault_at(v, |s| s.policy.max_slippage_bps = 500);
        }
        fx.plan(&id, &vaults[..1]).unwrap();
        let rest = fx.plan(&id, &vaults[1..]).unwrap();
        assert_eq!(
            rest.budget[POOL],
            entry_band_budget(250) - (500 * ONE) as u128
        );
        // On their own, the 5% vaults would have had the full 4,500 they asked.
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        for v in &vaults[1..] {
            fx.vault_at(v, |s| s.policy.max_slippage_bps = 500);
        }
        let alone = fx.plan(&id, &vaults[1..]).unwrap();
        assert!(alone.budget[POOL] >= 4_500 * ONE as u128);
        assert!(amounts(&alone).values().all(|a| *a == (500 * ONE) as u128));
    }

    #[test]
    fn an_allocation_below_the_minimum_trade_is_skipped() {
        // A $300 minimum. The first vault wants 1,000 USDC, the nine others
        // 500: scaled by about 2,600 / 5,500, the first gets about 472 and is
        // allocated; the others get about 236 and are not.
        let sizing = SizingConfig {
            min_trade_usd: 300 * ONE as u128,
            ..SizingConfig::default()
        };
        let fx = Fx::with(chain_state(1_000_000), sizing);
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(10, 0);
        fx.vault_at(&vaults[0], |v| {
            v.balances.insert(USDC.into(), 4_000 * ONE);
        });
        let plan = fx.plan(&id, &vaults).unwrap();
        let budget = entry_band_budget(250);
        let big = 1_000 * ONE as u128 * budget / (5_500 * ONE as u128);
        assert_eq!(amounts(&plan), BTreeMap::from([(vaults[0].clone(), big)]));
        let skipped = skips(&plan);
        assert_eq!(skipped.len(), 9);
        assert!(skipped
            .values()
            .all(|r| r == "allocation below the minimum trade"));
        // What they would have had is not handed to anyone, and nothing is stored for them.
        assert_eq!(fx.e.committed(&id, POOL), Some(big));
        assert_eq!(fx.e.allocation(&id, &vaults[1]), None);
    }

    #[test]
    fn authorize_honours_the_allocation() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let mut vaults = fx.add_vaults(8, 0);
        vaults.extend([VAULT.to_string(), OTHER_VAULT.to_string()]);
        fx.plan(&id, &vaults).unwrap();
        let allocation = fx.e.allocation(&id, VAULT).unwrap();
        assert!(allocation < (500 * ONE) as u128);

        // Sized at 500, signed for the allocation, quoted for exactly that.
        let (plan, ..) = signed(fx.authorize(&id));
        assert_eq!(plan.amount_in, allocation);
        let quote = fx.chain.estimate_swap(POOL, 0, 1, allocation).unwrap();
        assert_eq!(plan.min_out, quote * 9_950 / 10_000);
        // A retry is signed for the same, never more.
        let (again, ..) = signed(fx.authorize(&id));
        assert_eq!(again.amount_in, allocation);
        // When the vault now sizes smaller, the smaller amount is signed.
        fx.vault(|v| {
            v.balances.insert(USDC.into(), 400 * ONE);
        });
        let (smaller, ..) = signed(fx.authorize(&id));
        assert_eq!(smaller.amount_in, (100 * ONE) as u128);
        // The allocation still holds its place in the pool.
        assert_eq!(fx.e.allocation(&id, VAULT), Some(allocation));
        assert_eq!(fx.e.pool_usage(&id, POOL), Some((100 * ONE) as u128));
    }

    #[test]
    fn a_vault_signed_before_any_plan_takes_no_new_share() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        assert!(is_signed(fx.authorize(&id)));
        let vaults = fx.add_vaults(4, 0);
        let mut listed = vec![VAULT.to_string()];
        listed.extend(vaults.iter().cloned());
        let plan = fx.plan(&id, &listed).unwrap();
        assert_eq!(amounts(&plan)[VAULT], (500 * ONE) as u128);
        // Its 500 is not in the pool yet; it comes off the budget once.
        assert_eq!(
            plan.budget[POOL],
            entry_band_budget(250) - (500 * ONE) as u128
        );
        assert_eq!(fx.e.committed(&id, POOL), Some(2_500 * ONE as u128));
    }

    #[test]
    fn exits_share_the_budget() {
        // Ten vaults close their whole 10,000 XLM (1,400 USD each, no vault
        // cap on an exit). The band lets about 0.26% of the 7.1M XLM reserve
        // through: each gets the same fraction, and keeps the rest.
        let fx = Fx::new();
        let (id, _) = fx.submit(&close_json(10_000));
        let vaults = fx.add_vaults(10, 10_000 * ONE);
        let plan = fx.plan(&id, &vaults).unwrap();
        let budget = plan.budget[POOL];
        let reserve_xlm = 1_000_000 * 50 / 7 * ONE as u128;
        assert!(budget < reserve_xlm * 30 / 10_000 && budget > reserve_xlm * 20 / 10_000);
        let share = 10_000 * ONE as u128 * budget / (100_000 * ONE as u128);
        assert!(amounts(&plan).values().all(|a| *a == share));
        assert!(share < (10_000 * ONE) as u128);

        // The vault is signed for its share only: a partial exit.
        let (signed_plan, ..) = signed(fx.authorize_vault(&id, &vaults[0]));
        assert_eq!(signed_plan.amount_in, share);
        assert_eq!(signed_plan.token_out, USDC);
    }

    #[test]
    fn plan_skips_each_vault_for_its_own_reason() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        let vaults = fx.add_vaults(4, 0);
        fx.vault_at(&vaults[0], |v| v.signal_used = true);
        fx.chain.update(|c| {
            c.vaults.get_mut(&vaults[1]).unwrap().wasm_hash = Some([0xee; 32]);
            c.vaults.get_mut(&vaults[2]).unwrap().state =
                Err(ChainError("simulation failed".into()));
        });
        let nowhere = vault_address(99);
        let mut listed = vaults.clone();
        listed.push(nowhere.clone());
        let plan = fx.plan(&id, &listed).unwrap();
        let skipped = skips(&plan);
        assert_eq!(skipped[&vaults[0]], Skip::SignalUsed.to_string());
        assert_eq!(skipped[&vaults[1]], NOT_OFFICIAL_VAULT);
        assert_eq!(skipped[&vaults[2]], "chain read failed: simulation failed");
        assert_eq!(skipped[&nowhere], NOT_OFFICIAL_VAULT);
        assert_eq!(amounts(&plan)[&vaults[3]], (500 * ONE) as u128);
    }

    #[test]
    fn a_plan_that_cannot_read_the_chain_is_a_502_and_stores_nothing() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        fx.chain.update(|c| c.fail = Some("RPC timed out".into()));
        assert_eq!(
            message(fx.plan(&id, &[VAULT.into()])),
            (502, "chain read failed: RPC timed out".into())
        );
        assert_eq!(fx.e.allocation(&id, VAULT), None);
        assert_eq!(fx.e.committed(&id, POOL), Some(0));
    }

    #[test]
    fn plan_requests_are_checked_before_any_read() {
        let fx = Fx::new();
        fx.chain
            .update(|c| c.fail = Some("must not be read".into()));
        assert_eq!(
            message(fx.plan(&"00".repeat(32), &[VAULT.into()])),
            (404, "unknown signal".into())
        );
        assert_eq!(fx.plan("zz", &[VAULT.into()]).unwrap_err().status, 400);
        assert_eq!(
            fx.plan(&"00".repeat(32), &[LEADER.into()])
                .unwrap_err()
                .status,
            400
        );
        let too_many: Vec<String> = (1..=201).map(vault_address).collect();
        assert_eq!(
            fx.plan(&"00".repeat(32), &too_many).unwrap_err().status,
            400
        );
        let extra = serde_json::json!({ "commitment": "ab".repeat(32), "vaults": [], "pools": [] });
        assert!(serde_json::from_value::<PlanRequest>(extra).is_err());

        // An empty plan reads nothing and allocates nothing.
        fx.chain.update(|c| c.fail = None);
        let (id, _) = fx.submit(&entry_json(2_500));
        fx.chain
            .update(|c| c.fail = Some("must not be read".into()));
        let empty = fx.plan(&id, &[]).unwrap();
        assert!(empty.allocations.is_empty() && empty.budget.is_empty());
    }

    #[test]
    fn allocations_expire_with_the_signal() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        fx.plan(&id, &[VAULT.into()]).unwrap();
        assert_eq!(fx.e.allocation(&id, VAULT), Some((500 * ONE) as u128));

        let key: [u8; 32] = hex::decode(&id).unwrap().try_into().unwrap();
        fx.e.signals
            .lock()
            .unwrap()
            .get_mut(&key)
            .unwrap()
            .expires_at = Instant::now();
        assert_eq!(fx.e.allocation(&id, VAULT), None);
        assert_eq!(fx.plan(&id, &[VAULT.into()]).unwrap_err().status, 404);
        // Held again, the signal starts with no allocations.
        let (again, _) = fx.submit(&entry_json(2_500));
        assert_eq!(again, id);
        assert_eq!(fx.e.allocation(&id, VAULT), None);
        assert_eq!(fx.e.committed(&id, POOL), Some(0));
    }

    #[test]
    fn plan_responses_have_the_documented_shape() {
        let fx = Fx::new();
        let (id, _) = fx.submit(&entry_json(2_500));
        fx.vault_at(OTHER_VAULT, |v| v.paused = true);
        let plan = fx.plan(&id, &[VAULT.into(), OTHER_VAULT.into()]).unwrap();
        let json = serde_json::to_value(&plan).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "allocations": [
                    { "vault": VAULT, "amount_in": "5000000000" },
                    { "vault": OTHER_VAULT, "skipped": "vault is paused" },
                ],
                "budget": { POOL: entry_band_budget(250).to_string() },
            })
        );
        let back: PlanResponse = serde_json::from_value(json).unwrap();
        assert_eq!(back, plan);
        // Nothing about the signal's private levels.
        let text = serde_json::to_string(&plan).unwrap();
        assert!(!text.contains("0.16") && !text.contains("0.12"), "{text}");
    }
}
