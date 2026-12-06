//! `sigmax-enclave`: HTTP front end of the enclave service.
//!
//! ```text
//! sigmax-enclave            serve on ENCLAVE_BIND (default 127.0.0.1:8787)
//! sigmax-enclave keys       print the public keys as JSON and exit
//! ```
//!
//! Configuration (environment):
//! - `ENCLAVE_KEY_FILE`            key file, created on first start (default `.enclave/keys.json`).
//!   Must be readable by its owner only (`chmod 600`).
//! - `ENCLAVE_DEPLOYMENT`          deployment file to pin (`stellar/deployments/testnet.json`).
//!   Required to serve; `keys` works without it. Trades are sized only for vaults running the
//!   vault Wasm it names (`wasm.vault`) bound to its registries and oracle, and only for the
//!   assets and the constant-product pools it lists, with the token order, decimals and fee it
//!   states.
//! - `ENCLAVE_RPC_URL`             Stellar RPC the enclave reads the chain through (default: the
//!   deployment file's `rpcUrl`). Every value a trade is sized from is read here, never taken
//!   from the caller, so it must be `https://` (plain `http://` only to a loopback host). Each
//!   request has a 10 s timeout; a failed read is answered with a 502.
//! - `ENCLAVE_API_TOKEN`           shared secret of at least 32 characters. When set, every route
//!   except `GET /health` and `GET /keys` needs `Authorization: Bearer <token>`. When not set, the
//!   service only starts on a loopback `ENCLAVE_BIND`.
//! - `ENCLAVE_BIND`                listen address (default `127.0.0.1:8787`)
//! - `ENCLAVE_WORKERS`             request-handling threads, 1 to 64 (default 4). Set it to at least
//!   the relayer's channel count (`RELAYER_CHANNEL_SECRETS`), plus one for the `/plan` it sends
//!   while authorizing: each in-flight authorization holds a worker for its chain reads and quote,
//!   so with fewer workers than channels the channels queue behind each other. A `/plan` holds one
//!   worker while it reads its vaults (at most 200, 10 at a time, a read the RPC node turns away
//!   as busy retried with backoff; no read starts after 40 s).
//! - `STELLAR_NETWORK_PASSPHRASE`  defaults to the deployment file's network; must name the same
//!   network when set
//! - `ENCLAVE_SLIPPAGE_BPS`        min_out below the pool estimate (default 50)
//! - `ENCLAVE_MAX_POOL_SHARE_BPS`  per-signal cap on a pool's input reserve (default 200)
//! - `ENCLAVE_MAX_POOL_DEVIATION_BPS`  furthest a pool's own price may be from the oracle before
//!   the enclave refuses it, whatever band a vault allows (default 100)
//! - `ENCLAVE_MIN_TRADE_USD`       smallest trade, USD with 7 decimals (default 10000000 = $1); a
//!   planned allocation under it is not made
//! - `ENCLAVE_FANOUT_MARGIN_BPS`   safety margin of a planned fan-out (default 50): `/plan` stops
//!   handing out a pool's input where the last unit's fill, after the pool fee and
//!   `ENCLAVE_SLIPPAGE_BPS`, would sit this far inside the tightest oracle band of the vaults it
//!   allocates
//!
//! Routes: `GET /health`, `GET /keys`, `POST /signals` (`{commitment, ciphertext}`),
//! `POST /plan` (`{commitment, vaults}`, signs nothing) and `POST /authorize`
//! (`{commitment, vault, nonce}`); see `api`. Request bodies with any other field are refused
//! with a 400.
//!
//! Logs carry trade results only (vault, pair, amounts). Never the signal, never the token.

use std::{
    env,
    io::Read,
    net::{SocketAddr, ToSocketAddrs},
    panic::{catch_unwind, AssertUnwindSafe},
    path::PathBuf,
    process::ExitCode,
    sync::{mpsc, Arc},
    thread,
};

use sigmax_enclave::{
    access::Access,
    api::{ApiError, AuthorizeResponse, Enclave, KeysResponse, PlanEntry},
    chain::{ChainReader, RpcChain},
    deployment::Pinned,
    keys::EnclaveKeys,
    sizing::SizingConfig,
};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BODY: u64 = 256 * 1024;
const DEFAULT_WORKERS: usize = 4;
const MAX_WORKERS: usize = 64;

/// A numeric setting, or `default` when it is unset or does not parse.
fn env_or<T: std::str::FromStr>(name: &str, default: T) -> T {
    env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// A text setting exactly as set: `None` only when the variable is absent.
fn env_raw(name: &str) -> Result<Option<String>, String> {
    match env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(env::VarError::NotUnicode(_)) => Err(format!("{name} is not valid UTF-8")),
    }
}

/// A text setting where an empty value means the same as leaving it unset.
fn env_text(name: &str) -> Result<Option<String>, String> {
    Ok(env_raw(name)?.filter(|v| !v.is_empty()))
}

fn json_response(status: u16, body: String) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(body)
        .with_status_code(status)
        .with_header(Header::from_bytes("Content-Type", "application/json").expect("static header"))
}

fn error_body(message: &str) -> String {
    serde_json::json!({ "error": message }).to_string()
}

/// Route one request to the enclave and render its answer.
fn handle(enclave: &Enclave, method: &Method, path: &str, body: &str) -> (u16, String) {
    let parse_err = |e: serde_json::Error| ApiError {
        status: 400,
        message: format!("bad request body: {e}"),
    };
    let result: Result<String, ApiError> = match (method, path) {
        (Method::Get, "/health") => Ok(serde_json::json!({
            "ok": true,
            "mode": "software",
            "held_signals": enclave.held_signals(),
            "rpc": enclave.rpc_endpoint(),
        })
        .to_string()),
        (Method::Get, "/keys") => Ok(serde_json::to_string(&enclave.keys()).expect("serializable")),
        (Method::Post, "/signals") => serde_json::from_str(body)
            .map_err(parse_err)
            .and_then(|req| enclave.submit_signal(req))
            .map(|r| serde_json::to_string(&r).expect("serializable")),
        (Method::Post, "/plan") => serde_json::from_str(body)
            .map_err(parse_err)
            .and_then(|req| enclave.plan(req))
            .map(|r| {
                let allocated = r
                    .allocations
                    .iter()
                    .filter(|a| matches!(a, PlanEntry::Allocated { .. }))
                    .count();
                eprintln!(
                    "planned vaults={} allocated={allocated} pools={}",
                    r.allocations.len(),
                    r.budget.len()
                );
                serde_json::to_string(&r).expect("serializable")
            }),
        (Method::Post, "/authorize") => serde_json::from_str(body)
            .map_err(parse_err)
            .and_then(|req| enclave.authorize(req))
            .map(|r| {
                if let AuthorizeResponse::Signed { plan, .. } = &r {
                    eprintln!(
                        "authorized pool={} in={} amount_in={} min_out={}",
                        plan.pool, plan.token_in, plan.amount_in, plan.min_out
                    );
                }
                serde_json::to_string(&r).expect("serializable")
            }),
        _ => Err(ApiError {
            status: 404,
            message: "not found".into(),
        }),
    };
    match result {
        Ok(body) => (200, body),
        Err(e) => (e.status, error_body(&e.message)),
    }
}

/// Run a handler so that a panic inside it costs one request, not the process
/// and every signal it holds: the caller gets a 500 and the next request is
/// served as usual.
fn isolate(handler: impl FnOnce() -> (u16, String)) -> (u16, String) {
    catch_unwind(AssertUnwindSafe(handler)).unwrap_or_else(|_| (500, error_body("internal error")))
}

/// The value of the request's `Authorization` header, if it has one.
fn authorization(request: &Request) -> Option<&str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str())
}

/// The request's path, without its query string.
fn path_of(request: &Request) -> &str {
    request.url().split('?').next().unwrap_or("")
}

/// Answer one request: admit it, read its body, route it. A request that is
/// not admitted is answered before its body is read.
fn answer(enclave: &Enclave, access: &Access, request: &mut Request) -> (u16, String) {
    let method = request.method().clone();
    let path = path_of(request).to_string();
    if !access.permits(method.as_str(), &path, authorization(request)) {
        return (401, error_body("unauthorized"));
    }
    let mut body = String::new();
    if request
        .as_reader()
        .take(MAX_BODY)
        .read_to_string(&mut body)
        .is_err()
    {
        return (400, error_body("body is not UTF-8"));
    }
    isolate(|| handle(enclave, &method, &path, &body))
}

/// Serve requests until the listener fails, and return why it did.
fn serve(server: &Server, enclave: &Enclave, access: &Access) -> std::io::Error {
    loop {
        let mut request = match server.recv() {
            Ok(request) => request,
            Err(e) => return e,
        };
        let (status, out) = answer(enclave, access, &mut request);
        if status >= 400 {
            eprintln!("{} {} -> {status}", request.method(), path_of(&request));
        }
        let _ = request.respond(json_response(status, out));
    }
}

/// Every address `bind` names. The service listens on exactly these, so the
/// loopback check and the listener cannot disagree about what `bind` means.
fn resolve_bind(bind: &str) -> Result<Vec<SocketAddr>, String> {
    let addrs: Vec<SocketAddr> = bind
        .to_socket_addrs()
        .map_err(|e| format!("ENCLAVE_BIND {bind:?} is not an address: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("ENCLAVE_BIND {bind:?} resolves to no address"));
    }
    Ok(addrs)
}

/// The deployment named by `ENCLAVE_DEPLOYMENT`. The service does not run
/// without one: unpinned, it would price trades with whatever tokens, pools
/// and fees a request names.
fn load_deployment() -> Result<Pinned, String> {
    let path = env_text("ENCLAVE_DEPLOYMENT")?.ok_or(
        "ENCLAVE_DEPLOYMENT is not set: point it at the deployment file to serve, \
         for example stellar/deployments/testnet.json",
    )?;
    Pinned::load(&PathBuf::from(&path)).map_err(|e| format!("ENCLAVE_DEPLOYMENT {path}: {e}"))
}

fn sizing_from_env() -> SizingConfig {
    let default = SizingConfig::default();
    SizingConfig {
        slippage_bps: env_or("ENCLAVE_SLIPPAGE_BPS", default.slippage_bps),
        max_pool_share_bps: env_or("ENCLAVE_MAX_POOL_SHARE_BPS", default.max_pool_share_bps),
        min_trade_usd: env_or("ENCLAVE_MIN_TRADE_USD", default.min_trade_usd),
        max_pool_deviation_bps: env_or(
            "ENCLAVE_MAX_POOL_DEVIATION_BPS",
            default.max_pool_deviation_bps,
        ),
        fanout_margin_bps: env_or("ENCLAVE_FANOUT_MARGIN_BPS", default.fanout_margin_bps),
    }
}

/// Start `workers` threads that share the listener and the enclave, so one
/// slow request does not hold up the rest, and wait until the listener fails.
fn serve_with_workers(
    server: Server,
    enclave: Enclave,
    access: Access,
    workers: usize,
) -> Result<(), String> {
    let shared = Arc::new((server, enclave, access));
    let (stopped, first_stop) = mpsc::channel();
    for i in 0..workers {
        let shared = Arc::clone(&shared);
        let stopped = stopped.clone();
        thread::Builder::new()
            .name(format!("worker-{i}"))
            .spawn(move || {
                let (server, enclave, access) = &*shared;
                let _ = stopped.send(serve(server, enclave, access));
            })
            .map_err(|e| format!("cannot start worker thread {i}: {e}"))?;
    }
    drop(stopped);
    match first_stop.recv() {
        Ok(e) => Err(format!("listener stopped: {e}")),
        Err(_) => Err("every worker thread ended".into()),
    }
}

fn run() -> Result<(), String> {
    let key_file =
        PathBuf::from(env::var("ENCLAVE_KEY_FILE").unwrap_or_else(|_| ".enclave/keys.json".into()));
    let (keys, created) = EnclaveKeys::load_or_create(&key_file)
        .map_err(|e| format!("cannot load enclave keys from {}: {e}", key_file.display()))?;

    if env::args().nth(1).as_deref() == Some("keys") {
        let public = serde_json::to_string_pretty(&KeysResponse::of(&keys));
        println!("{}", public.expect("serializable"));
        return Ok(());
    }

    let pinned = load_deployment()?;
    let configured_network = env_text("STELLAR_NETWORK_PASSPHRASE")?;
    let passphrase = pinned
        .network_passphrase(configured_network.as_deref())
        .map_err(|e| e.to_string())?
        .to_owned();

    let rpc_url = env_text("ENCLAVE_RPC_URL")?.unwrap_or_else(|| pinned.rpc_url.clone());
    let chain = RpcChain::new(&rpc_url, &pinned).map_err(|e| format!("ENCLAVE_RPC_URL: {e}"))?;
    let vault_wasm = pinned.wasm.vault.clone();

    let bind = env::var("ENCLAVE_BIND").unwrap_or_else(|_| "127.0.0.1:8787".into());
    let addrs = resolve_bind(&bind)?;
    // An empty token is a token that was set, and is refused as too weak.
    let token = env_raw("ENCLAVE_API_TOKEN")?;
    let access = Access::configure(token.as_deref(), &addrs).map_err(|e| e.to_string())?;
    let workers = env_or("ENCLAVE_WORKERS", DEFAULT_WORKERS).clamp(1, MAX_WORKERS);

    let server =
        Server::http(addrs.as_slice()).map_err(|e| format!("cannot listen on {bind}: {e}"))?;
    eprintln!(
        "sigmax-enclave (software mode, Testnet only) on {bind}, {workers} workers; \
         keys {} ({}); signing key {}",
        key_file.display(),
        if created { "created" } else { "loaded" },
        KeysResponse::of(&keys).signing_key_strkey
    );
    eprintln!(
        "pinned to {passphrase:?}: signal registry {}, enclave registry {}, vault factory {}, \
         vault Wasm {vault_wasm}, oracle {}; {} assets, {} pools; reading the chain from {}",
        pinned.contracts.signal_registry,
        pinned.contracts.enclave_registry,
        pinned.contracts.vault_factory,
        pinned.oracle,
        pinned.assets.len(),
        pinned.venues.len(),
        chain.endpoint()
    );
    eprintln!(
        "{}",
        match access {
            Access::Token(_) => "API token required on every route but GET /health and GET /keys",
            Access::LoopbackOnly => "no ENCLAVE_API_TOKEN: development mode, loopback callers only",
        }
    );

    let enclave = Enclave::new(
        keys,
        &passphrase,
        sizing_from_env(),
        pinned,
        Arc::new(chain),
    );
    serve_with_workers(server, enclave, access, workers)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("sigmax-enclave: {e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use k256::PublicKey;
    use sha2::{Digest, Sha256};
    use sigmax_enclave::{
        chain::{LedgerSnap, MemoryChain, MemoryState, VaultConfigSnap, VaultRead, VaultState},
        deployment::{PinnedAsset, PinnedVenue},
        ecies, signal,
        sizing::{
            AssetSnap, OracleSnapshot, PolicySnap, PoolSnapshot, PricePoint, SignalRecordSnap,
            VaultSnapshot, VenueSnap,
        },
    };
    use std::collections::BTreeMap;
    use tiny_http::TestRequest;

    const TESTNET: &str = "Test SDF Network ; September 2015";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const LEADER: &str = "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X";
    const USDC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
    const XLM: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    const POOL: &str = "CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD";
    const VAULT: &str = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
    const NOW: u64 = 1_795_060_300;
    const ONE: i128 = 10_000_000;

    /// The Testnet deployment file, as the serving binary pins it, with the
    /// assets and pool the fixtures use.
    fn deployment() -> Pinned {
        let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../deployments/testnet.json");
        let mut pinned = Pinned::load(&file).unwrap();
        // Keep the test independent of which addresses the file currently lists.
        let asset = |token: &str| PinnedAsset {
            token: token.into(),
            decimals: 7,
        };
        pinned.assets = [
            ("USDC".to_string(), asset(USDC)),
            ("XLM".to_string(), asset(XLM)),
        ]
        .into();
        pinned.venues = vec![PinnedVenue {
            pool: POOL.into(),
            tokens: vec![USDC.into(), XLM.into()],
            fee_bps: 100,
        }];
        pinned
    }

    /// The chain: one official vault holding 2,000 USDC, a deep 1% pool and
    /// fresh prices, with the sell asset's decimals and oracle price as given.
    fn chain_state(pinned: &Pinned, usdc_decimals: u32, usdc_price: i128) -> MemoryState {
        let snapshot = VaultSnapshot {
            vault: VAULT.into(),
            paused: false,
            policy: PolicySnap {
                leader: LEADER.into(),
                assets: vec![
                    AssetSnap {
                        token: USDC.into(),
                        symbol: "USDC".into(),
                        decimals: usdc_decimals,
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
                max_slippage_bps: 250,
                max_signal_age_secs: 3_600,
                max_oracle_age_secs: 900,
                expires_at: NOW + 86_400,
            },
            balances: BTreeMap::from([(USDC.into(), 2_000 * ONE), (XLM.into(), 0)]),
            recent: vec![],
            signal_used: false,
        };
        let price = |price| PricePoint {
            price,
            timestamp: NOW - 60,
        };
        MemoryState {
            ledger: LedgerSnap {
                sequence: 5_000,
                timestamp: NOW,
            },
            records: BTreeMap::new(),
            vaults: BTreeMap::from([(
                VAULT.into(),
                VaultRead {
                    wasm_hash: pinned.vault_wasm(),
                    state: Ok(VaultState {
                        snapshot,
                        config: VaultConfigSnap {
                            enclave_registry: pinned.contracts.enclave_registry.clone(),
                            signal_registry: pinned.contracts.signal_registry.clone(),
                            oracle: pinned.oracle.clone(),
                        },
                    }),
                },
            )]),
            pools: vec![PoolSnapshot {
                pool: POOL.into(),
                tokens: vec![USDC.into(), XLM.into()],
                reserves: vec![1_000_000 * ONE as u128, 7_142_857 * ONE as u128],
                fee_bps: 100,
            }],
            oracle: OracleSnapshot {
                decimals: 14,
                prices: BTreeMap::from([
                    ("USDC".into(), price(usdc_price)),
                    ("XLM".into(), price(14_000_000_000_000)),
                ]),
            },
            estimate: None,
            fail: None,
        }
    }

    const USDC_PRICE: i128 = 100_000_000_000_000;

    fn enclave() -> (Enclave, Arc<MemoryChain>) {
        let pinned = deployment();
        let chain = Arc::new(MemoryChain::new(chain_state(&pinned, 7, USDC_PRICE)));
        let e = Enclave::new(
            EnclaveKeys::generate(),
            TESTNET,
            SizingConfig::default(),
            pinned,
            chain.clone(),
        );
        (e, chain)
    }

    fn with_token() -> Access {
        Access::configure(Some(TOKEN), &resolve_bind("0.0.0.0:8787").unwrap()).unwrap()
    }

    fn loopback() -> Access {
        Access::configure(None, &resolve_bind("127.0.0.1:8787").unwrap()).unwrap()
    }

    /// Seal an entry signal to `enclave` and commit it on `chain`; returns its
    /// commitment and the `/signals` body.
    fn sealed_signal(enclave: &Enclave, chain: &MemoryChain) -> (String, String) {
        let plaintext = format!(
            r#"{{"v":1,"kind":"entry","leader":"{LEADER}","base":"XLM","quote":"USDC","size_bps":2500,"take_profit":"0.16","salt":"{}","ts":1795060000}}"#,
            "ab".repeat(32)
        );
        let key = hex::decode(enclave.keys().encryption_key).unwrap();
        let ciphertext = ecies::encrypt(
            &PublicKey::from_sec1_bytes(&key).unwrap(),
            plaintext.as_bytes(),
            None,
        );
        let leader = signal::account_key(LEADER).unwrap();
        let inner = signal::inner_hash(plaintext.as_bytes());
        let commitment = signal::commitment(&leader, &inner).unwrap();
        let record = SignalRecordSnap {
            leader: LEADER.into(),
            seq: 1,
            ledger: 100,
            timestamp: NOW - 10,
            ciphertext_hash: hex::encode(Sha256::digest(&ciphertext)),
        };
        chain.update(|c| {
            c.records.insert(commitment, record);
        });
        let body = serde_json::json!({
            "commitment": hex::encode(commitment),
            "ciphertext": hex::encode(ciphertext),
        });
        (hex::encode(commitment), body.to_string())
    }

    fn authorize_body(commitment: &str) -> String {
        serde_json::json!({ "commitment": commitment, "vault": VAULT, "nonce": "42" }).to_string()
    }

    fn plan_body(commitment: &str) -> String {
        serde_json::json!({ "commitment": commitment, "vaults": [VAULT, VAULT] }).to_string()
    }

    fn request(method: Method, path: &str, token: Option<&str>, body: String) -> Request {
        let mut request = TestRequest::new()
            .with_method(method)
            .with_path(path)
            .with_body(body.leak());
        if let Some(token) = token {
            let value = format!("Bearer {token}");
            request =
                request.with_header(Header::from_bytes("Authorization", value).expect("header"));
        }
        request.into()
    }

    #[test]
    fn a_panicking_handler_costs_one_request() {
        let (status, body) = isolate(|| panic!("forced, to prove the service survives it"));
        assert_eq!(
            (status, body.as_str()),
            (500, r#"{"error":"internal error"}"#)
        );
        assert_eq!(isolate(|| (200, "fine".into())), (200, "fine".to_string()));
    }

    #[test]
    fn signing_routes_answer_401_without_the_token() {
        let (e, chain) = enclave();
        let access = with_token();
        let (commitment, signal_body) = sealed_signal(&e, &chain);
        let authorize = authorize_body(&commitment);
        let plan = plan_body(&commitment);
        let unauthorized = (401, r#"{"error":"unauthorized"}"#.to_string());

        for (path, body) in [
            ("/signals", &signal_body),
            ("/plan", &plan),
            ("/authorize", &authorize),
        ] {
            for token in [None, Some("0123456789abcdef0123456789abcdeX")] {
                let mut rq = request(Method::Post, path, token, body.clone());
                assert_eq!(answer(&e, &access, &mut rq), unauthorized, "{path}");
            }
        }
        assert_eq!(e.held_signals(), 0);

        // The public routes stay open.
        for path in ["/health", "/keys"] {
            let mut rq = request(Method::Get, path, None, String::new());
            assert_eq!(answer(&e, &access, &mut rq).0, 200, "{path}");
        }

        // With the token the same requests are served.
        let mut rq = request(Method::Post, "/signals", Some(TOKEN), signal_body);
        assert_eq!(
            answer(&e, &access, &mut rq),
            (200, r#"{"accepted":true}"#.to_string())
        );
        let mut rq = request(Method::Post, "/plan", Some(TOKEN), plan);
        let (status, body) = answer(&e, &access, &mut rq);
        assert_eq!(status, 200, "{body}");
        let planned: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(planned["allocations"][0]["vault"], VAULT);
        assert_eq!(planned["allocations"][0]["amount_in"], "5000000000");
        assert!(planned["budget"][POOL].is_string(), "{body}");
        let mut rq = request(Method::Post, "/authorize", Some(TOKEN), authorize);
        let (status, body) = answer(&e, &access, &mut rq);
        assert!(
            status == 200
                && body.contains(r#""status":"signed""#)
                && body.contains(r#""signature_expiration_ledger":5020"#),
            "{body}"
        );
        assert!(!body.contains("0.16"), "{body}");
    }

    #[test]
    fn the_state_that_crashed_the_enclave_is_skipped_and_the_service_stays_up() {
        let (e, chain) = enclave();
        let access = loopback();
        let (commitment, signal_body) = sealed_signal(&e, &chain);
        let mut rq = request(Method::Post, "/signals", None, signal_body);
        assert_eq!(answer(&e, &access, &mut rq).0, 200);

        // A state that once crashed the service, now read from the chain:
        // sell-asset decimals 300 and a price of 10^38.
        let set = |decimals: u32, price: i128| {
            chain.update(|c| {
                let vault = c.vaults.get_mut(VAULT).unwrap().state.as_mut().unwrap();
                vault.snapshot.policy.assets[0].decimals = decimals;
                c.oracle.prices.get_mut("USDC").unwrap().price = price;
            })
        };
        set(300, 10i128.pow(38));
        let mut rq = request(
            Method::Post,
            "/authorize",
            None,
            authorize_body(&commitment),
        );
        let (status, body) = answer(&e, &access, &mut rq);
        assert_eq!(status, 200, "{body}");
        assert!(
            body.contains(r#""status":"skipped""#) && body.contains("snapshot is invalid"),
            "{body}"
        );

        // The signal is still held and, once the chain is sane, is signed.
        let mut rq = request(Method::Get, "/health", None, String::new());
        let (status, body) = answer(&e, &access, &mut rq);
        assert!(
            status == 200 && body.contains(r#""held_signals":1"#),
            "{body}"
        );
        set(7, USDC_PRICE);
        let mut rq = request(
            Method::Post,
            "/authorize",
            None,
            authorize_body(&commitment),
        );
        assert!(answer(&e, &access, &mut rq)
            .1
            .contains(r#""status":"signed""#));
    }

    #[test]
    fn requests_carrying_chain_state_are_refused() {
        let (e, chain) = enclave();
        let access = loopback();
        let (commitment, signal_body) = sealed_signal(&e, &chain);

        // The earlier /signals shape, with the record the relayer used to read.
        let mut old: serde_json::Value = serde_json::from_str(&signal_body).unwrap();
        old["record"] = serde_json::json!({ "leader": LEADER, "seq": 1, "ledger": 100, "timestamp": NOW, "ciphertext_hash": "00".repeat(32) });
        let mut rq = request(Method::Post, "/signals", None, old.to_string());
        let (status, body) = answer(&e, &access, &mut rq);
        assert!(status == 400 && body.contains("unknown field"), "{body}");
        assert_eq!(e.held_signals(), 0);

        let mut rq = request(Method::Post, "/signals", None, signal_body);
        assert_eq!(answer(&e, &access, &mut rq).0, 200);
        // The earlier /authorize shape, with a ledger, pools, an oracle and an expiry.
        for (field, value) in [
            (
                "ledger",
                serde_json::json!({ "sequence": 5_000, "timestamp": NOW }),
            ),
            ("pools", serde_json::json!([])),
            (
                "oracle",
                serde_json::json!({ "decimals": 14, "prices": {} }),
            ),
            (
                "auth",
                serde_json::json!({ "nonce": "42", "signature_expiration_ledger": 5_030 }),
            ),
        ] {
            let mut body: serde_json::Value =
                serde_json::from_str(&authorize_body(&commitment)).unwrap();
            body[field] = value;
            let mut rq = request(Method::Post, "/authorize", None, body.to_string());
            let (status, out) = answer(&e, &access, &mut rq);
            assert!(
                status == 400 && out.contains("unknown field"),
                "{field}: {out}"
            );
        }
        assert_eq!(e.pool_usage(&commitment, POOL), Some(0));
    }

    #[test]
    fn a_commitment_that_is_not_on_chain_answers_409() {
        let (e, chain) = enclave();
        let access = loopback();
        let (_, body) = sealed_signal(&e, &chain);
        chain.update(|c| c.records.clear());
        let mut rq = request(Method::Post, "/signals", None, body);
        assert_eq!(
            answer(&e, &access, &mut rq),
            (
                409,
                r#"{"error":"commitment is not on-chain yet"}"#.to_string()
            )
        );
        assert_eq!(e.held_signals(), 0);
    }

    #[test]
    fn chain_failures_answer_502_and_unknown_signals_404() {
        let (e, chain) = enclave();
        let access = loopback();
        let (commitment, body) = sealed_signal(&e, &chain);
        chain.update(|c| c.fail = Some("RPC timed out".into()));
        let mut rq = request(Method::Post, "/signals", None, body.clone());
        assert_eq!(
            answer(&e, &access, &mut rq),
            (
                502,
                r#"{"error":"chain read failed: RPC timed out"}"#.to_string()
            )
        );
        // An unknown signal is refused before the chain is read.
        let mut rq = request(
            Method::Post,
            "/authorize",
            None,
            authorize_body(&"00".repeat(32)),
        );
        assert_eq!(answer(&e, &access, &mut rq).0, 404);

        chain.update(|c| c.fail = None);
        let mut rq = request(Method::Post, "/signals", None, body);
        assert_eq!(answer(&e, &access, &mut rq).0, 200);
        chain.update(|c| c.fail = Some("RPC timed out".into()));
        let mut rq = request(
            Method::Post,
            "/authorize",
            None,
            authorize_body(&commitment),
        );
        assert_eq!(answer(&e, &access, &mut rq).0, 502);
        assert_eq!(e.pool_usage(&commitment, POOL), Some(0));
    }

    #[test]
    fn malformed_requests_are_answered_with_an_error() {
        let (e, _) = enclave();
        for (path, body) in [
            ("/authorize", "{}"),
            ("/authorize", "not json"),
            (
                "/authorize",
                r#"{"commitment":"00","vault":"C","nonce":42}"#,
            ),
            ("/signals", r#"{"commitment":1}"#),
            ("/plan", r#"{"commitment":"00","vault":"C"}"#),
            ("/plan", r#"{"commitment":"00","vaults":["C"]}"#),
        ] {
            let (status, out) = isolate(|| handle(&e, &Method::Post, path, body));
            assert_eq!(status, 400, "{path} {body} -> {out}");
        }
        assert_eq!(handle(&e, &Method::Get, "/nowhere", "").0, 404);
    }

    #[test]
    fn binds_resolve_to_the_addresses_they_name() {
        assert_eq!(
            resolve_bind("127.0.0.1:8787").unwrap(),
            vec!["127.0.0.1:8787".parse::<SocketAddr>().unwrap()]
        );
        assert!(resolve_bind("not an address").is_err());
        assert!(resolve_bind("127.0.0.1").is_err());
    }

    #[test]
    fn a_public_bind_needs_the_token() {
        let public = resolve_bind("0.0.0.0:8787").unwrap();
        assert!(Access::configure(None, &public).is_err());
        assert!(Access::configure(Some(TOKEN), &public).is_ok());
        assert!(Access::configure(None, &resolve_bind("127.0.0.1:8787").unwrap()).is_ok());
    }
}
