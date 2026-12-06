//! The enclave's own view of the chain.
//!
//! Every value a trade is sized from is read here, from Stellar RPC, and none
//! of it from the caller (ADR 0002, decision 1): the signal's record in the
//! Signal Registry, the latest ledger, the vault (code, config, policy,
//! balances, trade window, whether it already traded the signal), the pinned
//! pools and the oracle. `sizing::plan_trade` stays a pure function of the
//! snapshot types; [`ChainReader`] is the seam between the two, so tests can
//! put a fake chain behind the same API.
//!
//! [`RpcChain`] is the real reader. Contract views are run with
//! `simulateTransaction` (an unsigned `InvokeHostFunction` envelope from the
//! deployment's admin account, which simulation does not check), the vault's
//! code is the Wasm hash in its contract-instance entry (`getLedgerEntries`),
//! and the ledger sequence and close time come from `getHealth`. All the reads
//! one authorization needs go out as a single JSON-RPC batch, so they are
//! answered by one RPC node a few milliseconds apart; RPC offers nothing more
//! atomic than that. Every request has a 10 second budget, and TLS is
//! required for any RPC host that is not loopback.
//!
//! What the enclave does reveal to the RPC provider: which vault it is serving
//! and the commitment (both public), and, through `estimate_swap`, the pool,
//! direction and size of the trade a few seconds before the relayer submits
//! it through RPC anyway. Which pair a signal trades is not revealed by the
//! other reads: they cover every pinned asset and pool, whatever the signal.

use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex, PoisonError,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use stellar_xdr::{
    AccountId, ContractDataDurability, ContractExecutable, ContractId, Hash, HostFunction,
    InvokeContractArgs, InvokeHostFunctionOp, LedgerEntryData, LedgerKey, LedgerKeyContractData,
    Limits, Memo, MuxedAccount, Operation, OperationBody, Preconditions, PublicKey, ReadXdr,
    ScAddress, ScBytes, ScSymbol, ScVal, SequenceNumber, Transaction, TransactionEnvelope,
    TransactionExt, TransactionV1Envelope, UInt128Parts, Uint256, VecM, WriteXdr,
};

use crate::{
    auth,
    deployment::Pinned,
    sizing::{
        AssetSnap, OracleSnapshot, PolicySnap, PoolSnapshot, PricePoint, SignalRecordSnap,
        TradeMark, VaultSnapshot, VenueSnap,
    },
};

/// Budget of one RPC request, connection and TLS handshake included.
pub const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// Largest RPC response read. One batch for a vault is a few tens of kB.
const MAX_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;
/// Furthest the RPC's latest ledger may close behind the local clock before
/// the node is treated as stuck: signing against it would produce
/// authorizations that have expired before they are submitted.
const MAX_LEDGER_LAG_SECS: u64 = 120;
/// Most calls in one JSON-RPC batch: the limit SDF's Testnet RPC enforces
/// (`batch exceeds the limit of 10 calls`). Longer reads are split into
/// batches of this size, sent at the same time.
const MAX_BATCH: usize = 10;
/// Most ledgers apart the replies of one read may have been answered at.
const MAX_LEDGER_SPREAD: u32 = 2;
/// Longest RPC error text passed on in a `ChainError`.
const MAX_ERROR_TEXT: usize = 300;
/// Most vault reads one plan has in flight at once. Each is one JSON-RPC batch
/// (one connection), so a 200-vault plan is 20 rounds of 10, a few seconds on
/// a healthy node, without opening hundreds of connections to it.
pub const PLAN_READ_WORKERS: usize = 10;
/// No vault read of a plan starts after this. Reads already in flight finish
/// within [`READ_TIMEOUT`], so a plan holds a worker for at most about
/// 50 seconds even when the node is slow, never minutes.
pub const PLAN_READ_DEADLINE: Duration = Duration::from_secs(40);
/// JSON-RPC error code Stellar RPC answers a simulation with when its
/// preflight queue is full ("retry later"). SDF's Testnet node does so under
/// a 200-vault plan's burst of simulations.
const RPC_BUSY_CODE: i64 = -32004;
/// How a busy reply starts its `ChainError`.
const RPC_BUSY: &str = "RPC busy";
/// Times a plan's read is retried after a busy reply, waiting
/// `BUSY_BACKOFF`, twice that, and so on, in between.
const BUSY_RETRIES: u32 = 4;
const BUSY_BACKOFF: Duration = Duration::from_millis(300);

/// A read that failed or returned something the enclave cannot use. The
/// request that needed it is answered with a 502 and changes nothing.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct ChainError(pub String);

impl ChainError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

/// The latest closed ledger.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LedgerSnap {
    pub sequence: u32,
    /// Close time, unix seconds.
    pub timestamp: u64,
}

/// A vault's `config()`: the registries and the oracle it is bound to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultConfigSnap {
    pub enclave_registry: String,
    pub signal_registry: String,
    pub oracle: String,
}

/// A vault's state as its own view functions report it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultState {
    pub snapshot: VaultSnapshot,
    pub config: VaultConfigSnap,
}

/// Everything read about one vault address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultRead {
    /// Wasm hash of the contract instance at the address, `None` when no Wasm
    /// contract lives there.
    pub wasm_hash: Option<[u8; 32]>,
    /// The vault's state. Kept apart from `wasm_hash` because a contract that
    /// is not the pinned vault code may answer the views with anything or
    /// nothing: that is a reason to skip it, not a failed read.
    pub state: Result<VaultState, ChainError>,
}

/// What one authorization is planned from.
pub struct StateQuery<'a> {
    pub vault: &'a str,
    pub commitment: &'a [u8; 32],
    /// Tokens whose vault balance to read.
    pub tokens: &'a [String],
    pub pools: &'a [String],
    pub oracle: &'a str,
    /// Oracle tickers to price.
    pub symbols: &'a [String],
}

/// The answer to a [`StateQuery`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChainState {
    pub ledger: LedgerSnap,
    pub vault: VaultRead,
    pub pools: Vec<PoolSnapshot>,
    pub oracle: OracleSnapshot,
}

/// What a fan-out plan reads once, for all its vaults.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketRead {
    pub ledger: LedgerSnap,
    pub pools: Vec<PoolSnapshot>,
    pub oracle: OracleSnapshot,
}

/// One read per item of `items`, at most `workers` at a time, answers in the
/// order of `items`.
///
/// The first failure stops the rest: no new read starts and the failure is
/// returned. So does `deadline`, counted from the call: a read not started by
/// then is not started at all, and the whole call fails.
pub fn read_bounded<T: Send>(
    items: &[String],
    workers: usize,
    deadline: Duration,
    read: impl Fn(&str) -> Result<T, ChainError> + Sync,
) -> Result<Vec<T>, ChainError> {
    let started = Instant::now();
    let next = AtomicUsize::new(0);
    let failed: Mutex<Option<ChainError>> = Mutex::new(None);
    let slots: Vec<Mutex<Option<T>>> = items.iter().map(|_| Mutex::new(None)).collect();
    let fail = |e: ChainError| {
        failed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert(e);
    };
    let has_failed = || {
        failed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    };
    thread::scope(|scope| {
        for _ in 0..workers.clamp(1, items.len().max(1)) {
            scope.spawn(|| loop {
                if has_failed() {
                    return;
                }
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some(item) = items.get(i) else {
                    return;
                };
                if started.elapsed() > deadline {
                    return fail(ChainError::new(format!(
                        "reads did not finish within {} s",
                        deadline.as_secs()
                    )));
                }
                match read(item) {
                    Ok(value) => {
                        *slots[i].lock().unwrap_or_else(PoisonError::into_inner) = Some(value)
                    }
                    Err(e) => return fail(e),
                }
            });
        }
    });
    if let Some(e) = failed.into_inner().unwrap_or_else(PoisonError::into_inner) {
        return Err(e);
    }
    slots
        .into_iter()
        .map(|slot| {
            slot.into_inner()
                .unwrap_or_else(PoisonError::into_inner)
                .ok_or_else(|| ChainError::new("a read was left out"))
        })
        .collect()
}

/// Read access to the chain, as the enclave needs it.
pub trait ChainReader: Send + Sync {
    /// Latest closed ledger: sequence and close time.
    fn ledger(&self) -> Result<LedgerSnap, ChainError>;
    /// The Signal Registry's record of `commitment`, `None` when it has none.
    fn signal_record(&self, commitment: &[u8; 32]) -> Result<Option<SignalRecordSnap>, ChainError>;
    /// The code, config, policy, pause flag, trade window and balances (of
    /// `tokens`) of `vault`, and whether it already traded `commitment`.
    fn vault(
        &self,
        vault: &str,
        commitment: &[u8; 32],
        tokens: &[String],
    ) -> Result<VaultRead, ChainError>;
    /// Tokens, reserves and fee of each pool, in the order given.
    fn pools(&self, pools: &[String]) -> Result<Vec<PoolSnapshot>, ChainError>;
    /// The oracle's decimals and its last price of each ticker it has one for.
    fn oracle(&self, oracle: &str, symbols: &[String]) -> Result<OracleSnapshot, ChainError>;
    /// The pool's own quote: what `amount_in` of token `in_idx` buys of `out_idx`.
    fn estimate_swap(
        &self,
        pool: &str,
        in_idx: u32,
        out_idx: u32,
        amount_in: u128,
    ) -> Result<u128, ChainError>;

    /// Everything an authorization is planned from. The default reads the
    /// parts one after another; [`RpcChain`] sends them as one batch.
    fn state(&self, q: &StateQuery) -> Result<ChainState, ChainError> {
        Ok(ChainState {
            ledger: self.ledger()?,
            vault: self.vault(q.vault, q.commitment, q.tokens)?,
            pools: self.pools(q.pools)?,
            oracle: self.oracle(q.oracle, q.symbols)?,
        })
    }

    /// Many vaults at once, for a fan-out plan: one answer per vault, in the
    /// order given. The outer error is a read that failed outright (nothing
    /// may be planned from it); an inner one is a vault the node answered with
    /// an error, which skips that vault alone. The default reads them one
    /// after another; [`RpcChain`] reads [`PLAN_READ_WORKERS`] at a time.
    fn vaults(
        &self,
        vaults: &[String],
        commitment: &[u8; 32],
        tokens: &[String],
    ) -> Result<Vec<Result<VaultRead, ChainError>>, ChainError> {
        vaults
            .iter()
            .map(|v| self.vault(v, commitment, tokens).map(Ok))
            .collect()
    }

    /// The latest ledger, the pools and the oracle, read once for a plan. The
    /// default reads them one after another; [`RpcChain`] sends one batch.
    fn market(
        &self,
        pools: &[String],
        oracle: &str,
        symbols: &[String],
    ) -> Result<MarketRead, ChainError> {
        Ok(MarketRead {
            ledger: self.ledger()?,
            pools: self.pools(pools)?,
            oracle: self.oracle(oracle, symbols)?,
        })
    }

    /// Where the reads go, for `/health` (no credentials, no path).
    fn endpoint(&self) -> String {
        String::new()
    }
}

/// The host of an RPC URL, if the enclave may read the chain through it:
/// `https://`, or `http://` to a loopback host only, so nobody on the path
/// can change what the enclave sees.
pub fn rpc_host(url: &str) -> Result<String, String> {
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| format!("RPC URL {url:?} has no scheme"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(format!(
            "RPC URL {url:?} needs a host and no credentials in it"
        ));
    }
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    let loopback = host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    match scheme {
        "https" => Ok(host.to_string()),
        "http" if loopback => Ok(host.to_string()),
        _ => Err(format!(
            "RPC URL {url:?} must use https (plain http only to a loopback host)"
        )),
    }
}

/// One request of a JSON-RPC batch.
enum Req {
    Health,
    Instance([u8; 32]),
    Call {
        contract: [u8; 32],
        method: &'static str,
        args: Vec<ScVal>,
    },
}

/// The decoded answer to a [`Req`].
enum Got {
    Ledger(LedgerSnap),
    Instance(Option<[u8; 32]>),
    Val(ScVal),
}

type Answers = Vec<Result<Got, ChainError>>;

/// The lowest and highest ledger a set of replies was answered at.
#[derive(Clone, Copy, Debug, Default)]
struct Span(Option<(u32, u32)>);

impl Span {
    fn join(self, other: Span) -> Span {
        match (self.0, other.0) {
            (Some((a, b)), Some((c, d))) => Span(Some((a.min(c), b.max(d)))),
            (one, None) | (None, one) => Span(one),
        }
    }
}

/// Stellar RPC, over HTTPS.
pub struct RpcChain {
    agent: ureq::Agent,
    url: String,
    host: String,
    /// Source account of the simulated envelopes.
    source: [u8; 32],
    signal_registry: [u8; 32],
}

impl RpcChain {
    /// A reader of `deployment`'s chain through the RPC at `url`. Views are
    /// simulated from the deployment's admin account, which exists on the
    /// network the file names.
    pub fn new(url: &str, deployment: &Pinned) -> Result<Self, String> {
        let host = rpc_host(url)?;
        let source = stellar_strkey::ed25519::PublicKey::from_string(&deployment.admin)
            .map_err(|_| "the deployment's admin is not a G... account".to_string())?
            .0;
        let signal_registry = auth::contract_id(&deployment.contracts.signal_registry)
            .ok_or("the deployment's signal registry is not a contract")?;
        // ring rather than rustls' default aws-lc-rs, a far larger library (see
        // Cargo.toml). rustls 0.23.48 deprecates ring for lacking post-quantum
        // key exchange, which buys nothing here: the enclave reads public chain
        // state, so TLS protects its integrity now, not its secrecy for years.
        #[allow(deprecated)]
        let crypto = rustls::crypto::ring::default_provider();
        let tls = ureq::tls::TlsConfig::builder()
            .provider(ureq::tls::TlsProvider::Rustls)
            .root_certs(ureq::tls::RootCerts::WebPki)
            .unversioned_rustls_crypto_provider(Arc::new(crypto))
            .build();
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(READ_TIMEOUT))
            .max_redirects(0)
            .user_agent("sigmax-enclave")
            .tls_config(tls)
            .build()
            .new_agent();
        Ok(Self {
            agent,
            url: url.to_string(),
            host,
            source,
            signal_registry,
        })
    }

    /// Send `reqs` as JSON-RPC batches of at most [`MAX_BATCH`] calls, all at
    /// once. The outer error is a failed exchange; each inner one is a request
    /// the node answered with an error or with something that does not decode.
    ///
    /// Also returns the lowest and highest ledger the node said it answered at.
    fn batch(&self, reqs: &[Req]) -> Result<(Answers, Span), ChainError> {
        if reqs.len() <= MAX_BATCH {
            return self.send(reqs, 0);
        }
        let parts: Vec<Result<(Answers, Span), ChainError>> = thread::scope(|scope| {
            let running: Vec<_> = reqs
                .chunks(MAX_BATCH)
                .enumerate()
                .map(|(i, chunk)| scope.spawn(move || self.send(chunk, i * MAX_BATCH)))
                .collect();
            running
                .into_iter()
                .map(|t| {
                    t.join()
                        .unwrap_or_else(|_| Err(ChainError::new("RPC read panicked")))
                })
                .collect()
        });
        let mut answers = Vec::with_capacity(reqs.len());
        let mut span = Span::default();
        for part in parts {
            let (part, part_span) = part?;
            answers.extend(part);
            span = span.join(part_span);
        }
        Ok((answers, span))
    }

    /// One JSON-RPC batch; request ids start at `first_id`.
    fn send(&self, reqs: &[Req], first_id: usize) -> Result<(Answers, Span), ChainError> {
        let body: Vec<Value> = reqs
            .iter()
            .enumerate()
            .map(|(i, req)| self.request(first_id + i, req))
            .collect::<Result<_, _>>()?;
        let text = self
            .agent
            .post(&self.url)
            .header("Content-Type", "application/json")
            .send(Value::Array(body).to_string())
            .and_then(|mut r| {
                r.body_mut()
                    .with_config()
                    .limit(MAX_RESPONSE_BYTES)
                    .read_to_string()
            })
            .map_err(|e| ChainError::new(format!("RPC {}: {e}", self.host)))?;
        let refused = || {
            ChainError::new(format!(
                "RPC {} refused the batch: {}",
                self.host,
                short(&text)
            ))
        };
        let replies: Vec<Value> = serde_json::from_str(&text).map_err(|_| refused())?;
        let mut by_id: BTreeMap<u64, Value> = BTreeMap::new();
        for reply in replies {
            match reply.get("id").and_then(Value::as_u64) {
                Some(id) => {
                    by_id.insert(id, reply);
                }
                // An error not tied to one request is about the whole batch.
                None => return Err(refused()),
            }
        }
        let mut span = Span::default();
        let answers = reqs
            .iter()
            .enumerate()
            .map(|(i, req)| {
                let reply = by_id
                    .remove(&((first_id + i) as u64))
                    .ok_or_else(|| ChainError::new("RPC left a request unanswered"))?;
                if let Some(ledger) = reply
                    .pointer("/result/latestLedger")
                    .and_then(Value::as_u64)
                    .and_then(|l| u32::try_from(l).ok())
                {
                    span = span.join(Span(Some((ledger, ledger))));
                }
                if let Some(err) = reply.get("error") {
                    let busy = err.get("code").and_then(Value::as_i64) == Some(RPC_BUSY_CODE);
                    return Err(ChainError::new(format!(
                        "{}: {}",
                        if busy { RPC_BUSY } else { "RPC error" },
                        short(&err.to_string())
                    )));
                }
                let result = reply
                    .get("result")
                    .ok_or_else(|| ChainError::new("RPC reply has no result"))?;
                decode_reply(req, result)
            })
            .collect();
        Ok((answers, span))
    }

    /// The JSON-RPC request for `req`.
    fn request(&self, id: usize, req: &Req) -> Result<Value, ChainError> {
        let (method, params) = match req {
            Req::Health => ("getHealth", Value::Null),
            Req::Instance(contract) => (
                "getLedgerEntries",
                json!({ "keys": [instance_key(contract)?] }),
            ),
            Req::Call {
                contract,
                method,
                args,
            } => (
                "simulateTransaction",
                json!({ "transaction": self.envelope(contract, method, args)? }),
            ),
        };
        let mut request = json!({ "jsonrpc": "2.0", "id": id, "method": method });
        if !params.is_null() {
            request["params"] = params;
        }
        Ok(request)
    }

    /// An unsigned envelope invoking `contract.method(args)`, base64.
    fn envelope(
        &self,
        contract: &[u8; 32],
        method: &str,
        args: &[ScVal],
    ) -> Result<String, ChainError> {
        let invalid = |_| ChainError::new(format!("cannot encode a call to {method}"));
        let call = InvokeContractArgs {
            contract_address: contract_address(contract),
            function_name: ScSymbol(method.try_into().map_err(invalid)?),
            args: args.to_vec().try_into().map_err(invalid)?,
        };
        let op = Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                host_function: HostFunction::InvokeContract(call),
                auth: VecM::default(),
            }),
        };
        let tx = Transaction {
            source_account: MuxedAccount::Ed25519(Uint256(self.source)),
            fee: 100,
            seq_num: SequenceNumber(0),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![op].try_into().map_err(invalid)?,
            ext: TransactionExt::V0,
        };
        TransactionEnvelope::Tx(TransactionV1Envelope {
            tx,
            signatures: VecM::default(),
        })
        .to_xdr_base64(Limits::none())
        .map_err(invalid)
    }

    /// Send `reqs` and fail on the first answer that is an error.
    fn all(&self, reqs: &[Req]) -> Result<Vec<Got>, ChainError> {
        self.batch(reqs)?.0.into_iter().collect()
    }

    /// Send `reqs`, which must all be contract views, and return their values.
    fn values(&self, reqs: &[Req]) -> Result<Vec<ScVal>, ChainError> {
        vals(self.batch(reqs)?.0)
    }
}

/// Decode the `result` of one reply to `req`.
fn decode_reply(req: &Req, result: &Value) -> Result<Got, ChainError> {
    match req {
        Req::Health => decode_health(result).map(Got::Ledger),
        Req::Instance(_) => decode_instance(result).map(Got::Instance),
        Req::Call { method, .. } => {
            if let Some(err) = result.get("error").and_then(Value::as_str) {
                return Err(ChainError::new(format!("{method} failed: {}", short(err))));
            }
            let xdr = result
                .pointer("/results/0/xdr")
                .and_then(Value::as_str)
                .ok_or_else(|| ChainError::new(format!("{method} returned nothing")))?;
            ScVal::from_xdr_base64(xdr, xdr_limits())
                .map(Got::Val)
                .map_err(|_| ChainError::new(format!("{method} returned undecodable XDR")))
        }
    }
}

/// `getHealth`: the latest ledger and its close time.
fn decode_health(result: &Value) -> Result<LedgerSnap, ChainError> {
    let number = |key: &str| {
        let v = result.get(key)?;
        v.as_u64().or_else(|| v.as_str()?.parse().ok())
    };
    let (Some(sequence), Some(timestamp)) = (
        number("latestLedger").and_then(|n| u32::try_from(n).ok()),
        number("latestLedgerCloseTime"),
    ) else {
        return Err(ChainError::new("getHealth has no latest ledger"));
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let lag = now.saturating_sub(timestamp);
    if lag > MAX_LEDGER_LAG_SECS {
        return Err(ChainError::new(format!(
            "RPC's latest ledger closed {lag} s ago: the node is behind"
        )));
    }
    Ok(LedgerSnap {
        sequence,
        timestamp,
    })
}

/// `getLedgerEntries` for a contract instance: its Wasm hash, `None` when
/// there is no instance or it is not a Wasm contract.
fn decode_instance(result: &Value) -> Result<Option<[u8; 32]>, ChainError> {
    let Some(entry) = result
        .get("entries")
        .and_then(Value::as_array)
        .and_then(|e| e.first())
    else {
        return Ok(None);
    };
    let xdr = entry
        .get("xdr")
        .and_then(Value::as_str)
        .ok_or_else(|| ChainError::new("ledger entry has no XDR"))?;
    let data = LedgerEntryData::from_xdr_base64(xdr, xdr_limits())
        .map_err(|_| ChainError::new("ledger entry does not decode"))?;
    Ok(match data {
        LedgerEntryData::ContractData(d) => match d.val {
            ScVal::ContractInstance(i) => match i.executable {
                ContractExecutable::Wasm(Hash(h)) => Some(h),
                _ => None,
            },
            _ => None,
        },
        _ => None,
    })
}

fn xdr_limits() -> Limits {
    Limits {
        depth: 200,
        len: MAX_RESPONSE_BYTES as usize,
    }
}

/// At most `MAX_ERROR_TEXT` characters of `s`.
fn short(s: &str) -> String {
    s.chars().take(MAX_ERROR_TEXT).collect()
}

fn contract_address(id: &[u8; 32]) -> ScAddress {
    ScAddress::Contract(ContractId(Hash(*id)))
}

fn contract(strkey: &str) -> Result<[u8; 32], ChainError> {
    auth::contract_id(strkey).ok_or_else(|| ChainError::new(format!("{strkey} is not a contract")))
}

/// The ledger key of a contract's instance entry, base64.
fn instance_key(contract: &[u8; 32]) -> Result<String, ChainError> {
    LedgerKey::ContractData(LedgerKeyContractData {
        contract: contract_address(contract),
        key: ScVal::LedgerKeyContractInstance,
        durability: ContractDataDurability::Persistent,
    })
    .to_xdr_base64(Limits::none())
    .map_err(|_| ChainError::new("cannot encode a ledger key"))
}

fn bytes32_val(b: &[u8; 32]) -> ScVal {
    ScVal::Bytes(ScBytes(b.to_vec().try_into().expect("32 bytes fit")))
}

fn call(contract: [u8; 32], method: &'static str, args: Vec<ScVal>) -> Req {
    Req::Call {
        contract,
        method,
        args,
    }
}

// -- reads, as batches ---------------------------------------------------------------

fn vault_reqs(
    vault: &str,
    commitment: &[u8; 32],
    tokens: &[String],
) -> Result<Vec<Req>, ChainError> {
    let id = contract(vault)?;
    let mut reqs = vec![
        Req::Instance(id),
        call(id, "config", vec![]),
        call(id, "policy", vec![]),
        call(id, "paused", vec![]),
        call(id, "recent_trades", vec![]),
        call(id, "is_signal_used", vec![bytes32_val(commitment)]),
    ];
    for token in tokens {
        reqs.push(call(
            contract(token)?,
            "balance",
            vec![ScVal::Address(contract_address(&id))],
        ));
    }
    Ok(reqs)
}

fn vault_read(vault: &str, tokens: &[String], answers: Answers) -> Result<VaultRead, ChainError> {
    let mut answers = answers.into_iter();
    let wasm_hash = match answers.next() {
        Some(Ok(Got::Instance(hash))) => hash,
        Some(Err(e)) => return Err(e),
        _ => return Err(ChainError::new("vault code was not read")),
    };
    let vals: Result<Vec<ScVal>, ChainError> = answers.map(val).collect();
    let state = vals.and_then(|vals| decode_vault(vault, tokens, &vals));
    Ok(VaultRead { wasm_hash, state })
}

fn decode_vault(vault: &str, tokens: &[String], vals: &[ScVal]) -> Result<VaultState, ChainError> {
    let [config, policy, paused, recent, used, balances @ ..] = vals else {
        return Err(ChainError::new("vault read is incomplete"));
    };
    if balances.len() != tokens.len() {
        return Err(ChainError::new("vault read is incomplete"));
    }
    let balances = tokens
        .iter()
        .zip(balances)
        .map(|(t, b)| Ok((t.clone(), i128_of(b, "balance")?)))
        .collect::<Result<BTreeMap<_, _>, ChainError>>()?;
    Ok(VaultState {
        snapshot: VaultSnapshot {
            vault: vault.to_string(),
            paused: bool_of(paused, "paused")?,
            policy: decode_policy(policy)?,
            balances,
            recent: vec_of(recent, "recent_trades")?
                .iter()
                .map(decode_mark)
                .collect::<Result<_, _>>()?,
            signal_used: bool_of(used, "is_signal_used")?,
        },
        config: decode_config(config)?,
    })
}

fn pool_reqs(pools: &[String]) -> Result<Vec<Req>, ChainError> {
    let mut reqs = Vec::with_capacity(pools.len() * 3);
    for pool in pools {
        let id = contract(pool)?;
        reqs.push(call(id, "get_tokens", vec![]));
        reqs.push(call(id, "get_reserves", vec![]));
        reqs.push(call(id, "get_fee_fraction", vec![]));
    }
    Ok(reqs)
}

fn decode_pools(pools: &[String], vals: &[ScVal]) -> Result<Vec<PoolSnapshot>, ChainError> {
    let (per_pool, rest) = vals.as_chunks::<3>();
    if per_pool.len() != pools.len() || !rest.is_empty() {
        return Err(ChainError::new("pool read is incomplete"));
    }
    pools
        .iter()
        .zip(per_pool)
        .map(|(pool, [tokens, reserves, fee])| {
            Ok(PoolSnapshot {
                pool: pool.clone(),
                tokens: vec_of(tokens, "get_tokens")?
                    .iter()
                    .map(|t| address_of(t, "pool token"))
                    .collect::<Result<_, _>>()?,
                reserves: vec_of(reserves, "get_reserves")?
                    .iter()
                    .map(|r| u128_of(r, "reserve"))
                    .collect::<Result<_, _>>()?,
                fee_bps: u32_of(fee, "get_fee_fraction")?,
            })
        })
        .collect()
}

fn oracle_reqs(oracle: &str, symbols: &[String]) -> Result<Vec<Req>, ChainError> {
    let id = contract(oracle)?;
    let mut reqs = vec![call(id, "decimals", vec![])];
    for symbol in symbols {
        let ticker = ScSymbol(
            symbol
                .as_str()
                .try_into()
                .map_err(|_| ChainError::new(format!("{symbol} is not a symbol")))?,
        );
        let asset = ScVal::Vec(Some(
            vec![
                ScVal::Symbol(ScSymbol("Other".try_into().expect("symbol"))),
                ScVal::Symbol(ticker),
            ]
            .try_into()
            .expect("2 items"),
        ));
        reqs.push(call(id, "lastprice", vec![asset]));
    }
    Ok(reqs)
}

fn decode_oracle(symbols: &[String], vals: &[ScVal]) -> Result<OracleSnapshot, ChainError> {
    let [decimals, prices @ ..] = vals else {
        return Err(ChainError::new("oracle read is incomplete"));
    };
    if prices.len() != symbols.len() {
        return Err(ChainError::new("oracle read is incomplete"));
    }
    let mut out = BTreeMap::new();
    for (symbol, price) in symbols.iter().zip(prices) {
        if matches!(price, ScVal::Void) {
            continue;
        }
        let f = fields(price, "price")?;
        out.insert(
            symbol.clone(),
            PricePoint {
                price: i128_of(get(&f, "price")?, "price")?,
                timestamp: u64_of(get(&f, "timestamp")?, "price timestamp")?,
            },
        );
    }
    Ok(OracleSnapshot {
        decimals: u32_of(decimals, "decimals")?,
        prices: out,
    })
}

fn val(answer: Result<Got, ChainError>) -> Result<ScVal, ChainError> {
    match answer? {
        Got::Val(v) => Ok(v),
        _ => Err(ChainError::new("unexpected reply")),
    }
}

fn vals(answers: Answers) -> Result<Vec<ScVal>, ChainError> {
    answers.into_iter().map(val).collect()
}

impl ChainReader for RpcChain {
    fn ledger(&self) -> Result<LedgerSnap, ChainError> {
        match self.all(&[Req::Health])?.pop() {
            Some(Got::Ledger(l)) => Ok(l),
            _ => Err(ChainError::new("unexpected reply")),
        }
    }

    fn signal_record(&self, commitment: &[u8; 32]) -> Result<Option<SignalRecordSnap>, ChainError> {
        let get = call(self.signal_registry, "get", vec![bytes32_val(commitment)]);
        let v = self.values(&[get])?;
        decode_record(v.first().ok_or_else(|| ChainError::new("no record read"))?)
    }

    fn vault(
        &self,
        vault: &str,
        commitment: &[u8; 32],
        tokens: &[String],
    ) -> Result<VaultRead, ChainError> {
        let reqs = vault_reqs(vault, commitment, tokens)?;
        vault_read(vault, tokens, self.batch(&reqs)?.0)
    }

    fn pools(&self, pools: &[String]) -> Result<Vec<PoolSnapshot>, ChainError> {
        decode_pools(pools, &self.values(&pool_reqs(pools)?)?)
    }

    fn oracle(&self, oracle: &str, symbols: &[String]) -> Result<OracleSnapshot, ChainError> {
        decode_oracle(symbols, &self.values(&oracle_reqs(oracle, symbols)?)?)
    }

    fn estimate_swap(
        &self,
        pool: &str,
        in_idx: u32,
        out_idx: u32,
        amount_in: u128,
    ) -> Result<u128, ChainError> {
        let args = vec![
            ScVal::U32(in_idx),
            ScVal::U32(out_idx),
            ScVal::U128(UInt128Parts {
                hi: (amount_in >> 64) as u64,
                lo: amount_in as u64,
            }),
        ];
        let v = self.values(&[call(contract(pool)?, "estimate_swap", args)])?;
        u128_of(
            v.first().ok_or_else(|| ChainError::new("no estimate"))?,
            "estimate_swap",
        )
    }

    fn state(&self, q: &StateQuery) -> Result<ChainState, ChainError> {
        let vault = vault_reqs(q.vault, q.commitment, q.tokens)?;
        let pools = pool_reqs(q.pools)?;
        let oracle = oracle_reqs(q.oracle, q.symbols)?;
        let (n_vault, n_pools) = (vault.len(), pools.len());
        let reqs: Vec<Req> = std::iter::once(Req::Health)
            .chain(vault)
            .chain(pools)
            .chain(oracle)
            .collect();
        let (answers, span) = self.batch(&reqs)?;
        let mut answers = answers.into_iter();
        let ledger = match answers.next() {
            Some(Ok(Got::Ledger(l))) => l,
            Some(Err(e)) => return Err(e),
            _ => return Err(ChainError::new("unexpected reply")),
        };
        check_spread(&ledger, span)?;
        let vault = vault_read(q.vault, q.tokens, answers.by_ref().take(n_vault).collect())?;
        let pools = decode_pools(q.pools, &vals(answers.by_ref().take(n_pools).collect())?)?;
        let oracle = decode_oracle(q.symbols, &vals(answers.collect())?)?;
        Ok(ChainState {
            ledger,
            vault,
            pools,
            oracle,
        })
    }

    fn vaults(
        &self,
        vaults: &[String],
        commitment: &[u8; 32],
        tokens: &[String],
    ) -> Result<Vec<Result<VaultRead, ChainError>>, ChainError> {
        // One batch per vault: its replies come from one node a moment apart.
        // A vault is not checked against the others' ledgers: each is sized
        // from its own state, and the market is read once, after them all.
        // A vault the node was too busy to simulate is read again after a
        // pause, so a busy node delays the plan instead of leaving vaults out.
        read_bounded(vaults, PLAN_READ_WORKERS, PLAN_READ_DEADLINE, |vault| {
            let reqs = match vault_reqs(vault, commitment, tokens) {
                Ok(reqs) => reqs,
                Err(e) => return Ok(Err(e)),
            };
            let mut attempt = 0;
            loop {
                let read = vault_read(vault, tokens, self.batch(&reqs)?.0);
                let busy = match &read {
                    Err(e) => is_busy(e),
                    Ok(r) => r.state.as_ref().is_err_and(is_busy),
                };
                if !busy || attempt == BUSY_RETRIES {
                    return Ok(read);
                }
                attempt += 1;
                thread::sleep(BUSY_BACKOFF * attempt);
            }
        })
    }

    fn market(
        &self,
        pools: &[String],
        oracle: &str,
        symbols: &[String],
    ) -> Result<MarketRead, ChainError> {
        // Read right after a plan's vault sweep, when the node is the busiest.
        let mut attempt = 0;
        loop {
            match self.market_once(pools, oracle, symbols) {
                Err(e) if is_busy(&e) && attempt < BUSY_RETRIES => {
                    attempt += 1;
                    thread::sleep(BUSY_BACKOFF * attempt);
                }
                read => return read,
            }
        }
    }

    fn endpoint(&self) -> String {
        self.host.clone()
    }
}

impl RpcChain {
    /// One attempt at [`ChainReader::market`]: one batch.
    fn market_once(
        &self,
        pools: &[String],
        oracle: &str,
        symbols: &[String],
    ) -> Result<MarketRead, ChainError> {
        let pool_reqs = pool_reqs(pools)?;
        let n_pools = pool_reqs.len();
        let reqs: Vec<Req> = std::iter::once(Req::Health)
            .chain(pool_reqs)
            .chain(oracle_reqs(oracle, symbols)?)
            .collect();
        let (answers, span) = self.batch(&reqs)?;
        let mut answers = answers.into_iter();
        let ledger = match answers.next() {
            Some(Ok(Got::Ledger(l))) => l,
            Some(Err(e)) => return Err(e),
            _ => return Err(ChainError::new("unexpected reply")),
        };
        check_spread(&ledger, span)?;
        Ok(MarketRead {
            ledger,
            pools: decode_pools(pools, &vals(answers.by_ref().take(n_pools).collect())?)?,
            oracle: decode_oracle(symbols, &vals(answers.collect())?)?,
        })
    }
}

/// Whether the node turned the read away only because it was busy.
fn is_busy(e: &ChainError) -> bool {
    e.0.starts_with(RPC_BUSY)
}

/// RPC cannot read several entries at one ledger; replies from one node, sent
/// together, land within a ledger or two of each other. Further apart, the
/// read is refused.
fn check_spread(ledger: &LedgerSnap, span: Span) -> Result<(), ChainError> {
    if let Span(Some((low, high))) = span {
        if high.saturating_sub(low) > MAX_LEDGER_SPREAD
            || ledger.sequence.abs_diff(low) > MAX_LEDGER_SPREAD
        {
            return Err(ChainError::new(format!(
                "reads spanned ledgers {low} to {high}; retry"
            )));
        }
    }
    Ok(())
}

// -- ScVal decoding ---------------------------------------------------------------------

fn bad(what: &str) -> ChainError {
    ChainError::new(format!("{what} is not in the expected shape"))
}

/// The fields of a `#[contracttype]` struct (an ScMap keyed by symbols).
fn fields<'a>(v: &'a ScVal, what: &str) -> Result<BTreeMap<String, &'a ScVal>, ChainError> {
    let ScVal::Map(Some(map)) = v else {
        return Err(bad(what));
    };
    map.0
        .iter()
        .map(|e| match &e.key {
            ScVal::Symbol(s) => std::str::from_utf8(s.0.as_slice())
                .map(|k| (k.to_string(), &e.val))
                .map_err(|_| bad(what)),
            _ => Err(bad(what)),
        })
        .collect()
}

fn get<'a>(f: &BTreeMap<String, &'a ScVal>, key: &str) -> Result<&'a ScVal, ChainError> {
    f.get(key).copied().ok_or_else(|| bad(key))
}

fn vec_of<'a>(v: &'a ScVal, what: &str) -> Result<&'a [ScVal], ChainError> {
    match v {
        ScVal::Vec(Some(items)) => Ok(items.0.as_slice()),
        _ => Err(bad(what)),
    }
}

fn bool_of(v: &ScVal, what: &str) -> Result<bool, ChainError> {
    match v {
        ScVal::Bool(b) => Ok(*b),
        _ => Err(bad(what)),
    }
}

fn u32_of(v: &ScVal, what: &str) -> Result<u32, ChainError> {
    match v {
        ScVal::U32(n) => Ok(*n),
        _ => Err(bad(what)),
    }
}

fn u64_of(v: &ScVal, what: &str) -> Result<u64, ChainError> {
    match v {
        ScVal::U64(n) => Ok(*n),
        _ => Err(bad(what)),
    }
}

fn i128_of(v: &ScVal, what: &str) -> Result<i128, ChainError> {
    match v {
        ScVal::I128(p) => Ok((i128::from(p.hi) << 64) | i128::from(p.lo)),
        _ => Err(bad(what)),
    }
}

fn u128_of(v: &ScVal, what: &str) -> Result<u128, ChainError> {
    match v {
        ScVal::U128(p) => Ok((u128::from(p.hi) << 64) | u128::from(p.lo)),
        _ => Err(bad(what)),
    }
}

fn symbol_of(v: &ScVal, what: &str) -> Result<String, ChainError> {
    match v {
        ScVal::Symbol(s) => std::str::from_utf8(s.0.as_slice())
            .map(str::to_string)
            .map_err(|_| bad(what)),
        _ => Err(bad(what)),
    }
}

fn bytes32_of(v: &ScVal, what: &str) -> Result<[u8; 32], ChainError> {
    match v {
        ScVal::Bytes(b) => b.0.as_slice().try_into().map_err(|_| bad(what)),
        _ => Err(bad(what)),
    }
}

/// A `G...` or `C...` strkey.
fn address_of(v: &ScVal, what: &str) -> Result<String, ChainError> {
    match v {
        ScVal::Address(ScAddress::Contract(ContractId(Hash(id)))) => {
            Ok(stellar_strkey::Contract(*id)
                .to_string()
                .as_str()
                .to_owned())
        }
        ScVal::Address(ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(
            Uint256(key),
        )))) => Ok(stellar_strkey::ed25519::PublicKey(*key)
            .to_string()
            .as_str()
            .to_owned()),
        _ => Err(bad(what)),
    }
}

fn decode_config(v: &ScVal) -> Result<VaultConfigSnap, ChainError> {
    let f = fields(v, "config")?;
    Ok(VaultConfigSnap {
        enclave_registry: address_of(get(&f, "enclave_registry")?, "enclave_registry")?,
        signal_registry: address_of(get(&f, "signal_registry")?, "signal_registry")?,
        oracle: address_of(get(&f, "oracle")?, "oracle")?,
    })
}

fn decode_policy(v: &ScVal) -> Result<PolicySnap, ChainError> {
    let f = fields(v, "policy")?;
    let assets = vec_of(get(&f, "assets")?, "assets")?
        .iter()
        .map(|a| {
            let a = fields(a, "asset")?;
            Ok(AssetSnap {
                token: address_of(get(&a, "token")?, "asset token")?,
                symbol: symbol_of(get(&a, "symbol")?, "asset symbol")?,
                decimals: u32_of(get(&a, "decimals")?, "asset decimals")?,
            })
        })
        .collect::<Result<_, ChainError>>()?;
    let venues = vec_of(get(&f, "venues")?, "venues")?
        .iter()
        .map(|w| {
            let w = fields(w, "venue")?;
            Ok(VenueSnap {
                pool: address_of(get(&w, "pool")?, "venue pool")?,
                tokens: vec_of(get(&w, "tokens")?, "venue tokens")?
                    .iter()
                    .map(|t| address_of(t, "venue token"))
                    .collect::<Result<_, _>>()?,
            })
        })
        .collect::<Result<_, ChainError>>()?;
    Ok(PolicySnap {
        leader: address_of(get(&f, "leader")?, "leader")?,
        assets,
        venues,
        funding_asset: address_of(get(&f, "funding_asset")?, "funding_asset")?,
        max_trade_bps: u32_of(get(&f, "max_trade_bps")?, "max_trade_bps")?,
        max_trade_usd: i128_of(get(&f, "max_trade_usd")?, "max_trade_usd")?,
        max_daily_usd: i128_of(get(&f, "max_daily_usd")?, "max_daily_usd")?,
        max_daily_trades: u32_of(get(&f, "max_daily_trades")?, "max_daily_trades")?,
        max_slippage_bps: u32_of(get(&f, "max_slippage_bps")?, "max_slippage_bps")?,
        max_signal_age_secs: u64_of(get(&f, "max_signal_age_secs")?, "max_signal_age_secs")?,
        max_oracle_age_secs: u64_of(get(&f, "max_oracle_age_secs")?, "max_oracle_age_secs")?,
        expires_at: u64_of(get(&f, "expires_at")?, "expires_at")?,
    })
}

fn decode_mark(v: &ScVal) -> Result<TradeMark, ChainError> {
    let f = fields(v, "trade mark")?;
    Ok(TradeMark {
        timestamp: u64_of(get(&f, "timestamp")?, "trade timestamp")?,
        usd: i128_of(get(&f, "usd")?, "trade usd")?,
    })
}

fn decode_record(v: &ScVal) -> Result<Option<SignalRecordSnap>, ChainError> {
    if matches!(v, ScVal::Void) {
        return Ok(None);
    }
    let f = fields(v, "signal record")?;
    Ok(Some(SignalRecordSnap {
        leader: address_of(get(&f, "leader")?, "record leader")?,
        seq: u32_of(get(&f, "seq")?, "record seq")?,
        ledger: u32_of(get(&f, "ledger")?, "record ledger")?,
        timestamp: u64_of(get(&f, "timestamp")?, "record timestamp")?,
        ciphertext_hash: hex::encode(bytes32_of(
            get(&f, "ciphertext_hash")?,
            "record ciphertext_hash",
        )?),
    }))
}

// -- in memory ----------------------------------------------------------------------------

/// The chain [`MemoryChain`] serves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemoryState {
    pub ledger: LedgerSnap,
    pub records: BTreeMap<[u8; 32], SignalRecordSnap>,
    /// Vaults by address. Any other address has no contract.
    pub vaults: BTreeMap<String, VaultRead>,
    pub pools: Vec<PoolSnapshot>,
    pub oracle: OracleSnapshot,
    /// The quote every `estimate_swap` returns; `None` quotes the
    /// constant-product formula on the pool's reserves, as `MockPool` does.
    pub estimate: Option<u128>,
    /// When set, every read fails with this.
    pub fail: Option<String>,
}

/// A chain held in memory, for tests: the same reader seam as [`RpcChain`],
/// answering from a [`MemoryState`] that the test changes between requests.
/// The serving binary never builds one.
#[derive(Debug)]
pub struct MemoryChain(std::sync::Mutex<MemoryState>);

impl MemoryChain {
    pub fn new(state: MemoryState) -> Self {
        Self(std::sync::Mutex::new(state))
    }

    /// Change the chain.
    pub fn update(&self, change: impl FnOnce(&mut MemoryState)) {
        change(&mut self.state());
    }

    fn state(&self) -> std::sync::MutexGuard<'_, MemoryState> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The state, or the configured failure.
    fn read(&self) -> Result<MemoryState, ChainError> {
        let state = self.state().clone();
        match &state.fail {
            Some(why) => Err(ChainError::new(why.clone())),
            None => Ok(state),
        }
    }
}

impl ChainReader for MemoryChain {
    fn ledger(&self) -> Result<LedgerSnap, ChainError> {
        Ok(self.read()?.ledger)
    }

    fn signal_record(&self, commitment: &[u8; 32]) -> Result<Option<SignalRecordSnap>, ChainError> {
        Ok(self.read()?.records.get(commitment).cloned())
    }

    fn vault(
        &self,
        vault: &str,
        _commitment: &[u8; 32],
        _tokens: &[String],
    ) -> Result<VaultRead, ChainError> {
        Ok(self
            .read()?
            .vaults
            .get(vault)
            .cloned()
            .unwrap_or(VaultRead {
                wasm_hash: None,
                state: Err(ChainError::new("no contract at this address")),
            }))
    }

    fn pools(&self, pools: &[String]) -> Result<Vec<PoolSnapshot>, ChainError> {
        let state = self.read()?;
        pools
            .iter()
            .map(|id| {
                state
                    .pools
                    .iter()
                    .find(|p| p.pool == *id)
                    .cloned()
                    .ok_or_else(|| ChainError::new(format!("no pool {id}")))
            })
            .collect()
    }

    fn oracle(&self, _oracle: &str, symbols: &[String]) -> Result<OracleSnapshot, ChainError> {
        let mut oracle = self.read()?.oracle;
        oracle.prices.retain(|s, _| symbols.contains(s));
        Ok(oracle)
    }

    fn estimate_swap(
        &self,
        pool: &str,
        in_idx: u32,
        out_idx: u32,
        amount_in: u128,
    ) -> Result<u128, ChainError> {
        let state = self.read()?;
        if let Some(estimate) = state.estimate {
            return Ok(estimate);
        }
        let p = state
            .pools
            .iter()
            .find(|p| p.pool == pool)
            .ok_or_else(|| ChainError::new(format!("no pool {pool}")))?;
        let reserve = |i: u32| {
            usize::try_from(i)
                .ok()
                .and_then(|i| p.reserves.get(i).copied())
                .ok_or_else(|| ChainError::new("no such pool token"))
        };
        crate::sizing::constant_product_out(
            amount_in,
            reserve(in_idx)?,
            reserve(out_idx)?,
            p.fee_bps,
        )
        .map_err(|_| ChainError::new("estimate_swap overflowed"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_over_tls_or_loopback() {
        assert_eq!(
            rpc_host("https://soroban-testnet.stellar.org").unwrap(),
            "soroban-testnet.stellar.org"
        );
        assert_eq!(
            rpc_host("https://rpc.example:8443/x?y").unwrap(),
            "rpc.example"
        );
        assert_eq!(rpc_host("http://127.0.0.1:8000").unwrap(), "127.0.0.1");
        assert_eq!(
            rpc_host("http://localhost:8000/soroban/rpc").unwrap(),
            "localhost"
        );
        assert_eq!(rpc_host("http://[::1]:8000").unwrap(), "::1");
        for refused in [
            "http://soroban-testnet.stellar.org",
            "http://10.0.0.1:8000",
            "ftp://rpc.example",
            "soroban-testnet.stellar.org",
            "https://",
            "https://user:pass@rpc.example",
        ] {
            assert!(rpc_host(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn the_ledger_comes_from_get_health_and_must_be_current() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let health = json!({ "status": "healthy", "latestLedger": 6_110_489, "latestLedgerCloseTime": now.to_string() });
        assert_eq!(
            decode_health(&health).unwrap(),
            LedgerSnap {
                sequence: 6_110_489,
                timestamp: now
            }
        );
        // Without a close time the read fails; it never falls back to the local clock.
        assert!(decode_health(&json!({ "latestLedger": 6_110_489 })).is_err());
        let behind = json!({ "latestLedger": 6_110_489, "latestLedgerCloseTime": now - 600 });
        assert!(decode_health(&behind).unwrap_err().0.contains("behind"));
    }

    #[test]
    fn decodes_contract_values_and_refuses_other_shapes() {
        assert_eq!(decode_record(&ScVal::Void).unwrap(), None);
        assert!(decode_record(&ScVal::U32(1)).is_err());
        assert_eq!(
            u128_of(&ScVal::U128(UInt128Parts { hi: 1, lo: 2 }), "x").unwrap(),
            (1u128 << 64) | 2
        );
        let negative = ScVal::I128(stellar_xdr::Int128Parts {
            hi: -1,
            lo: u64::MAX,
        });
        assert_eq!(i128_of(&negative, "x").unwrap(), -1);
        assert!(u32_of(&ScVal::U64(1), "x").is_err());
        let id = [7u8; 32];
        assert_eq!(
            address_of(&ScVal::Address(contract_address(&id)), "x").unwrap(),
            stellar_strkey::Contract(id).to_string().as_str()
        );
        // A contract-instance entry gives its Wasm hash; no entry gives none.
        assert_eq!(decode_instance(&json!({ "entries": [] })).unwrap(), None);
        assert_eq!(
            decode_instance(&json!({ "latestLedger": 1 })).unwrap(),
            None
        );
    }

    fn names(n: usize) -> Vec<String> {
        (0..n).map(|i| i.to_string()).collect()
    }

    #[test]
    fn bounded_reads_keep_order_and_never_exceed_their_workers() {
        let in_flight = AtomicUsize::new(0);
        let most = AtomicUsize::new(0);
        let items = names(57);
        let out = read_bounded(&items, 4, Duration::from_secs(30), |item| {
            let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
            most.fetch_max(now, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(2));
            in_flight.fetch_sub(1, Ordering::SeqCst);
            Ok(item.parse::<usize>().unwrap() * 2)
        })
        .unwrap();
        assert_eq!(out, (0..57).map(|i| i * 2).collect::<Vec<_>>());
        let most = most.load(Ordering::SeqCst);
        assert!((2..=4).contains(&most), "{most} reads at once");
        assert_eq!(
            read_bounded(&[], 4, Duration::ZERO, |_| Ok(())).unwrap(),
            vec![]
        );
    }

    #[test]
    fn bounded_reads_stop_at_the_first_failure_and_at_the_deadline() {
        let calls = AtomicUsize::new(0);
        let items = names(200);
        let err = read_bounded(&items, 2, Duration::from_secs(30), |item| {
            calls.fetch_add(1, Ordering::SeqCst);
            if item == "3" {
                return Err(ChainError::new("RPC timed out"));
            }
            thread::sleep(Duration::from_millis(1));
            Ok(())
        })
        .unwrap_err();
        assert_eq!(err.0, "RPC timed out");
        assert!(
            calls.load(Ordering::SeqCst) < 10,
            "kept reading after a failure"
        );

        // Every read takes longer than the deadline: no read starts after it.
        let calls = AtomicUsize::new(0);
        let err = read_bounded(&items, 3, Duration::from_millis(20), |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(30));
            Ok(())
        })
        .unwrap_err();
        assert!(err.0.contains("did not finish"), "{err}");
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn spans_join() {
        let span = Span::default()
            .join(Span(Some((5, 5))))
            .join(Span(None))
            .join(Span(Some((3, 4))));
        assert_eq!(span.0, Some((3, 5)));
    }
}
