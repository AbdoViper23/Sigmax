//! The deployment the enclave serves, pinned from the deployment file.
//!
//! The enclave reads the chain itself (`chain`), but what it reads, and what
//! it holds the answers to, comes from the deployment file
//! (`stellar/deployments/*.json`), read once at start: the network, the RPC
//! endpoint and the account views are simulated from, the Sigmax contracts,
//! the vault code (Wasm hash) a vault must run, the oracle, and for every
//! supported asset and pool the token, decimals, token order and fee.
//! `sizing::plan_trade` refuses a vault or pool that disagrees with them.
//!
//! The pool quote for `min_out` is the pool's own `estimate_swap`, but the
//! pool-depth cap and the pool-deviation guard assume a **constant-product
//! pool**, so the file must list constant-product pools only (Aquarius
//! volatile pools). A pool with another curve, such as an Aquarius stable
//! pool, would be misjudged; leaving it out of the file makes the enclave
//! ignore it.

use std::{collections::BTreeMap, fs, path::Path};

use serde::Deserialize;

use crate::auth;

/// Most decimals a pinned asset may have (the vault's own bound).
const MAX_TOKEN_DECIMALS: u32 = 18;
/// Fewest and most tokens a pinned pool may hold (the vault's own bounds).
const POOL_TOKENS: std::ops::RangeInclusive<usize> = 2..=4;
/// Basis-point denominator: a pool fee must stay below it.
const BPS: u32 = 10_000;

/// Why the deployment file cannot be used.
#[derive(Debug, thiserror::Error)]
pub enum DeploymentError {
    #[error("cannot read the deployment file: {0}")]
    Io(#[from] std::io::Error),
    #[error("deployment file is not valid: {0}")]
    Malformed(String),
    #[error(
        "STELLAR_NETWORK_PASSPHRASE is not the network of the deployment file ({file:?}); \
         unset it or point ENCLAVE_DEPLOYMENT at the right file"
    )]
    NetworkMismatch { file: String },
}

/// The Sigmax contracts of the deployment.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinnedContracts {
    pub signal_registry: String,
    pub enclave_registry: String,
    pub vault_factory: String,
}

/// A supported asset: the only token and decimals accepted for its ticker.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct PinnedAsset {
    pub token: String,
    pub decimals: u32,
}

/// A supported constant-product pool, with its token order and input fee.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinnedVenue {
    pub pool: String,
    /// The pool's tokens in pool index order.
    pub tokens: Vec<String>,
    pub fee_bps: u32,
}

/// Wasm hashes of the deployment's contracts. Only the vault's is pinned.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct PinnedWasm {
    /// Hex Wasm hash every vault the enclave signs for must run.
    pub vault: String,
}

/// The parts of the deployment file the enclave pins. Fields the enclave does
/// not need (other Wasm hashes, issuers) are ignored.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pinned {
    pub network_passphrase: String,
    /// Stellar RPC the enclave reads the chain through, unless
    /// `ENCLAVE_RPC_URL` names another.
    pub rpc_url: String,
    /// The deployer (`G...`): an account that exists on this network, used as
    /// the source of simulated contract views.
    pub admin: String,
    pub contracts: PinnedContracts,
    pub wasm: PinnedWasm,
    /// The price oracle every vault of this deployment is bound to.
    pub oracle: String,
    /// Oracle ticker → the asset traded under it.
    pub assets: BTreeMap<String, PinnedAsset>,
    /// The constant-product pools vaults may trade through.
    pub venues: Vec<PinnedVenue>,
}

fn malformed(why: impl Into<String>) -> DeploymentError {
    DeploymentError::Malformed(why.into())
}

fn hex32(s: &str) -> Option<[u8; 32]> {
    hex::decode(s).ok()?.try_into().ok()
}

fn require_contract(what: &str, strkey: &str) -> Result<(), DeploymentError> {
    match auth::contract_id(strkey) {
        Some(_) => Ok(()),
        None => Err(malformed(format!("{what} is not a contract address"))),
    }
}

impl Pinned {
    /// Read and check the deployment file at `path`.
    pub fn load(path: &Path) -> Result<Self, DeploymentError> {
        Self::from_json(&fs::read_to_string(path)?)
    }

    /// Parse and check the contents of a deployment file.
    pub fn from_json(json: &str) -> Result<Self, DeploymentError> {
        let pinned: Pinned = serde_json::from_str(json).map_err(|e| malformed(e.to_string()))?;
        pinned.validate()?;
        Ok(pinned)
    }

    /// Refuse a file the enclave could not safely size trades from: a missing
    /// network, an address that is not a contract, or an asset or pool outside
    /// the bounds the vault itself enforces.
    fn validate(&self) -> Result<(), DeploymentError> {
        if self.network_passphrase.is_empty() {
            return Err(malformed("networkPassphrase is empty"));
        }
        require_contract("contracts.signalRegistry", &self.contracts.signal_registry)?;
        require_contract(
            "contracts.enclaveRegistry",
            &self.contracts.enclave_registry,
        )?;
        require_contract("contracts.vaultFactory", &self.contracts.vault_factory)?;
        require_contract("oracle", &self.oracle)?;
        if self.rpc_url.is_empty() {
            return Err(malformed("rpcUrl is empty"));
        }
        if stellar_strkey::ed25519::PublicKey::from_string(&self.admin).is_err() {
            return Err(malformed("admin is not a G... account"));
        }
        if hex32(&self.wasm.vault).is_none() {
            return Err(malformed("wasm.vault is not a 32-byte hex Wasm hash"));
        }
        if self.assets.is_empty() || self.venues.is_empty() {
            return Err(malformed("assets and venues must not be empty"));
        }
        for (ticker, asset) in &self.assets {
            require_contract(&format!("assets.{ticker}.token"), &asset.token)?;
            if ticker.is_empty() || asset.decimals > MAX_TOKEN_DECIMALS {
                return Err(malformed(format!(
                    "assets.{ticker} needs a ticker and at most {MAX_TOKEN_DECIMALS} decimals"
                )));
            }
        }
        for (i, venue) in self.venues.iter().enumerate() {
            require_contract(&format!("venues[{i}].pool"), &venue.pool)?;
            for token in &venue.tokens {
                require_contract(&format!("venues[{i}].tokens"), token)?;
            }
            if !POOL_TOKENS.contains(&venue.tokens.len()) || venue.fee_bps >= BPS {
                return Err(malformed(format!(
                    "venues[{i}] needs 2 to 4 tokens and a fee below {BPS} bps"
                )));
            }
            if self.venues[..i].iter().any(|v| v.pool == venue.pool) {
                return Err(malformed(format!("venues[{i}].pool is listed twice")));
            }
        }
        Ok(())
    }

    /// The network passphrase to sign for. `configured` is the operator's
    /// `STELLAR_NETWORK_PASSPHRASE`, if any: it may repeat the file's network
    /// but not name another one, because the pinned contracts exist on the
    /// file's network only.
    pub fn network_passphrase(&self, configured: Option<&str>) -> Result<&str, DeploymentError> {
        match configured {
            Some(other) if other != self.network_passphrase => {
                Err(DeploymentError::NetworkMismatch {
                    file: self.network_passphrase.clone(),
                })
            }
            _ => Ok(&self.network_passphrase),
        }
    }

    /// The Wasm hash a vault must run for the enclave to sign for it.
    pub fn vault_wasm(&self) -> Option<[u8; 32]> {
        hex32(&self.wasm.vault)
    }

    /// The supported asset quoted under `ticker`.
    pub fn asset(&self, ticker: &str) -> Option<&PinnedAsset> {
        self.assets.get(ticker)
    }

    /// The supported pool at `pool`.
    pub fn venue(&self, pool: &str) -> Option<&PinnedVenue> {
        self.venues.iter().find(|v| v.pool == pool)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub const TESTNET: &str = "Test SDF Network ; September 2015";
    pub const USDC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
    pub const XLM: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    pub const POOL: &str = "CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD";
    pub const REGISTRY: &str = "CBLKYPDVZ67CXU75VLYSY2HW6HDUZVPURYKL67ZLHZ56WXQOO2SURG3C";
    pub const ORACLE: &str = "CB6QQMGGQB775GZVLW3SPGNXNXRLSQXRE36EICLMFGFAORW2JVFLWG6C";
    pub const ADMIN: &str = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";
    /// The vault code the fixtures pin.
    pub const VAULT_WASM: [u8; 32] = [0xf3; 32];

    /// A deployment with the USDC/XLM pool the sizing and API tests trade through.
    pub fn pinned(fee_bps: u32) -> Pinned {
        Pinned {
            network_passphrase: TESTNET.into(),
            rpc_url: "https://example.invalid".into(),
            admin: ADMIN.into(),
            contracts: PinnedContracts {
                signal_registry: REGISTRY.into(),
                enclave_registry: REGISTRY.into(),
                vault_factory: REGISTRY.into(),
            },
            wasm: PinnedWasm {
                vault: hex::encode(VAULT_WASM),
            },
            oracle: ORACLE.into(),
            assets: BTreeMap::from([
                (
                    "USDC".into(),
                    PinnedAsset {
                        token: USDC.into(),
                        decimals: 7,
                    },
                ),
                (
                    "XLM".into(),
                    PinnedAsset {
                        token: XLM.into(),
                        decimals: 7,
                    },
                ),
            ]),
            venues: vec![PinnedVenue {
                pool: POOL.into(),
                tokens: vec![USDC.into(), XLM.into()],
                fee_bps,
            }],
        }
    }

    fn file() -> serde_json::Value {
        serde_json::json!({
            "network": "testnet",
            "rpcUrl": "https://example.invalid",
            "networkPassphrase": TESTNET,
            "admin": ADMIN,
            "contracts": {
                "signalRegistry": REGISTRY,
                "enclaveRegistry": REGISTRY,
                "vaultFactory": REGISTRY
            },
            "wasm": { "vault": hex::encode(VAULT_WASM), "vaultFactory": "00" },
            "oracle": ORACLE,
            "assets": {
                "USDC": { "token": USDC, "code": "USDC", "issuer": "G...", "decimals": 7 },
                "XLM": { "token": XLM, "code": "native", "decimals": 7 }
            },
            "venues": [
                { "dex": "aquarius", "pool": POOL, "tokens": [USDC, XLM], "feeBps": 100 }
            ]
        })
    }

    fn parse(file: &serde_json::Value) -> Result<Pinned, DeploymentError> {
        Pinned::from_json(&file.to_string())
    }

    #[test]
    fn pins_the_network_contracts_assets_and_venues() {
        let p = parse(&file()).unwrap();
        assert_eq!(p, pinned(100));
        assert_eq!(p.asset("XLM").unwrap().token, XLM);
        assert!(p.asset("BTC").is_none());
        assert_eq!(p.venue(POOL).unwrap().fee_bps, 100);
        assert!(p.venue(USDC).is_none());
        assert_eq!(p.vault_wasm(), Some(VAULT_WASM));
    }

    #[test]
    fn the_testnet_deployment_file_loads() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../deployments/testnet.json");
        let p = Pinned::load(&path).unwrap();
        assert_eq!(p.network_passphrase, TESTNET);
        assert!(!p.venues.is_empty() && p.assets.len() >= 2);
        assert!(p.vault_wasm().is_some() && p.rpc_url.starts_with("https://"));
    }

    #[test]
    fn refuses_a_file_it_cannot_size_trades_from() {
        type Breakage = fn(&mut serde_json::Value);
        let broken: [(&str, Breakage); 13] = [
            ("empty passphrase", |f| f["networkPassphrase"] = "".into()),
            ("empty RPC URL", |f| f["rpcUrl"] = "".into()),
            ("contract as admin", |f| f["admin"] = REGISTRY.into()),
            ("short vault Wasm hash", |f| {
                f["wasm"]["vault"] = "00".into()
            }),
            ("no vault Wasm hash", |f| {
                f["wasm"].as_object_mut().unwrap().remove("vault");
            }),
            ("account as a contract", |f| {
                f["contracts"]["vaultFactory"] =
                    "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X".into()
            }),
            ("bad oracle", |f| f["oracle"] = "oracle".into()),
            ("bad token", |f| f["assets"]["USDC"]["token"] = "C".into()),
            ("300 decimals", |f| {
                f["assets"]["XLM"]["decimals"] = 300.into()
            }),
            ("no venues", |f| f["venues"] = serde_json::json!([])),
            ("one-token pool", |f| {
                f["venues"][0]["tokens"] = serde_json::json!([USDC])
            }),
            ("fee of 100%", |f| f["venues"][0]["feeBps"] = 10_000.into()),
            ("pool listed twice", |f| {
                let again = f["venues"][0].clone();
                f["venues"].as_array_mut().unwrap().push(again)
            }),
        ];
        for (name, breakage) in broken {
            let mut f = file();
            breakage(&mut f);
            assert!(
                matches!(parse(&f), Err(DeploymentError::Malformed(_))),
                "{name}"
            );
        }
        let mut f = file();
        f.as_object_mut().unwrap().remove("oracle");
        assert!(
            matches!(parse(&f), Err(DeploymentError::Malformed(_))),
            "missing field"
        );
        assert!(matches!(
            Pinned::load(Path::new("/nonexistent/deployment.json")),
            Err(DeploymentError::Io(_))
        ));
    }

    #[test]
    fn signs_for_the_network_of_the_file_only() {
        let p = pinned(100);
        assert_eq!(p.network_passphrase(None).unwrap(), TESTNET);
        assert_eq!(p.network_passphrase(Some(TESTNET)).unwrap(), TESTNET);
        assert!(matches!(
            p.network_passphrase(Some("Public Global Stellar Network ; September 2015")),
            Err(DeploymentError::NetworkMismatch { .. })
        ));
    }
}
