//! The sealed signal format (version 1) and its commitment.
//!
//! The leader's browser serializes the signal as JSON and seals the bytes to
//! the enclave. It commits `inner = sha256(plaintext bytes)` to the Signal
//! Registry, which stores the record under the leader-bound commitment
//! `sha256(COMMIT_DOMAIN ‖ XDR(ScVal::Address(leader)) ‖ inner)` (see
//! [`commitment`]). The salt inside the JSON makes the commitment hiding;
//! binding the leader means no other account can register it first.
//!
//! Only the enclave ever sees a parsed `Signal`. Its `Debug` output redacts the
//! private fields, nothing in this crate logs or returns them, and every copy
//! wipes its contents from memory when it is dropped.

use std::fmt;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use stellar_xdr::{AccountId, Limits, PublicKey, ScAddress, ScVal, Uint256, WriteXdr};
use zeroize::{Zeroize, ZeroizeOnDrop};

/// Domain tag of a leader-bound signal commitment (must equal
/// `sigmax_types::COMMIT_DOMAIN`).
pub const COMMIT_DOMAIN: &[u8; 16] = b"SIGMAX/commit/v1";

/// Whether a signal opens or closes a position.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignalKind {
    /// Buy `base` with `quote`.
    Entry,
    /// Sell `base` back to `quote`.
    Close,
}

/// A decrypted leader signal.
///
/// Every field except `kind` is overwritten with zeros when the value is
/// dropped, so a signal that expired or failed validation leaves nothing behind
/// in freed memory. `kind` is a two-state tag with no zero value to fall back
/// to, and the direction it encodes is published by the swap itself.
#[derive(Clone, Deserialize, PartialEq, Eq, Zeroize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
pub struct Signal {
    /// Format version, always 1.
    pub v: u8,
    /// Entry or close.
    #[zeroize(skip)]
    pub kind: SignalKind,
    /// The leader's account (G... strkey); must match the on-chain commitment.
    pub leader: String,
    /// Oracle ticker of the traded asset, for example `XLM`.
    pub base: String,
    /// Oracle ticker of the funding asset, for example `USDC`.
    pub quote: String,
    /// Entry: share of each vault's `quote` balance to spend. Close: share of
    /// each vault's `base` balance to sell. Basis points, 1..=10000.
    pub size_bps: u32,
    /// Private take-profit price (acted on by the enclave from Tranche 2).
    #[serde(default)]
    pub take_profit: Option<String>,
    /// Private stop-loss price (acted on by the enclave from Tranche 2).
    #[serde(default)]
    pub stop_loss: Option<String>,
    /// Close only: commitment of the entry being closed (hex). Kept inside the
    /// sealed signal so the chain does not link the two.
    #[serde(default)]
    pub entry_ref: Option<String>,
    /// 32 random bytes (hex) that make the commitment hiding.
    pub salt: String,
    /// When the leader created the signal (unix seconds).
    pub ts: u64,
}

impl fmt::Debug for Signal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Signal")
            .field("v", &self.v)
            .field("kind", &self.kind)
            .field("leader", &self.leader)
            .field(
                "take_profit",
                &self.take_profit.as_ref().map(|_| "<redacted>"),
            )
            .field("stop_loss", &self.stop_loss.as_ref().map(|_| "<redacted>"))
            .finish_non_exhaustive()
    }
}

/// Why a decrypted payload is not a valid signal.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SignalError {
    #[error("not valid signal JSON")]
    Json,
    #[error("unsupported signal version")]
    Version,
    #[error("invalid leader address")]
    Leader,
    #[error("invalid asset ticker")]
    Asset,
    #[error("size_bps must be 1..=10000")]
    Size,
    #[error("salt must be 32 bytes of hex")]
    Salt,
    #[error("entry_ref must be set on close signals only, as 32 bytes of hex")]
    EntryRef,
    #[error("invalid price field")]
    Price,
}

/// `sha256(plaintext)`: the inner hash the leader passes to
/// `SignalRegistry::commit`.
pub fn inner_hash(plaintext: &[u8]) -> [u8; 32] {
    Sha256::digest(plaintext).into()
}

/// XDR of `ScVal::Address` for the ed25519 account `key`: what `Address::to_xdr`
/// produces on-chain for a `G...` leader (44 bytes). `None` only if the XDR
/// encoder fails, which it does not for this fixed-size value.
pub fn leader_xdr(key: &[u8; 32]) -> Option<Vec<u8>> {
    ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(*key)),
    )))
    .to_xdr(Limits::none())
    .ok()
}

/// The leader-bound commitment the Signal Registry stores a signal under:
/// `sha256(COMMIT_DOMAIN ‖ XDR(ScVal::Address(leader)) ‖ inner)`, byte for byte
/// `sigmax_types::signal_commitment`. `None` as for [`leader_xdr`].
pub fn commitment(leader_key: &[u8; 32], inner: &[u8; 32]) -> Option<[u8; 32]> {
    let mut h = Sha256::new();
    h.update(COMMIT_DOMAIN);
    h.update(leader_xdr(leader_key)?);
    h.update(inner);
    Some(h.finalize().into())
}

/// The ed25519 key of a `G...` strkey, or `None` when it is not one.
pub fn account_key(strkey: &str) -> Option<[u8; 32]> {
    stellar_strkey::ed25519::PublicKey::from_string(strkey)
        .ok()
        .map(|k| k.0)
}

/// Just the `leader` field of a decrypted payload, read without validating the
/// rest, so the commitment can be checked before any parse detail is reported.
/// The leader is public (it is in the on-chain record); nothing private is
/// copied out.
#[derive(Deserialize)]
struct LeaderOnly {
    leader: String,
}

/// The commitment `plaintext` would be registered under by the leader it names,
/// or `None` when it names no valid `G...` leader (it then matches nothing).
pub fn commitment_of_plaintext(plaintext: &[u8]) -> Option<[u8; 32]> {
    let named: LeaderOnly = serde_json::from_slice(plaintext).ok()?;
    let key = account_key(&named.leader)?;
    commitment(&key, &inner_hash(plaintext))
}

fn is_hex32(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_ticker(s: &str) -> bool {
    (1..=12).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_price(s: &str) -> bool {
    let mut parts = s.split('.');
    let int = parts.next().unwrap_or("");
    let frac = parts.next();
    parts.next().is_none()
        && s.len() <= 32
        && !int.is_empty()
        && int.bytes().all(|b| b.is_ascii_digit())
        && frac.is_none_or(|f| !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()))
        && s.bytes().any(|b| (b'1'..=b'9').contains(&b))
}

impl Signal {
    /// Parse and validate decrypted bytes.
    pub fn parse(plaintext: &[u8]) -> Result<Self, SignalError> {
        let signal: Signal = serde_json::from_slice(plaintext).map_err(|_| SignalError::Json)?;
        signal.validate()?;
        Ok(signal)
    }

    fn validate(&self) -> Result<(), SignalError> {
        if self.v != 1 {
            return Err(SignalError::Version);
        }
        if stellar_strkey::ed25519::PublicKey::from_string(&self.leader).is_err() {
            return Err(SignalError::Leader);
        }
        if !is_ticker(&self.base) || !is_ticker(&self.quote) || self.base == self.quote {
            return Err(SignalError::Asset);
        }
        if !(1..=10_000).contains(&self.size_bps) {
            return Err(SignalError::Size);
        }
        if !is_hex32(&self.salt) {
            return Err(SignalError::Salt);
        }
        match (self.kind, &self.entry_ref) {
            (SignalKind::Entry, None) => {}
            (SignalKind::Close, Some(r)) if is_hex32(r) => {}
            _ => return Err(SignalError::EntryRef),
        }
        for price in [&self.take_profit, &self.stop_loss].into_iter().flatten() {
            if !is_price(price) {
                return Err(SignalError::Price);
            }
        }
        Ok(())
    }

    /// Ticker of the asset each vault spends for this signal.
    pub fn sell_symbol(&self) -> &str {
        match self.kind {
            SignalKind::Entry => &self.quote,
            SignalKind::Close => &self.base,
        }
    }

    /// Ticker of the asset each vault receives for this signal.
    pub fn buy_symbol(&self) -> &str {
        match self.kind {
            SignalKind::Entry => &self.base,
            SignalKind::Close => &self.quote,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub const LEADER: &str = "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X";

    pub fn entry_json(size_bps: u32) -> String {
        format!(
            r#"{{"v":1,"kind":"entry","leader":"{LEADER}","base":"XLM","quote":"USDC","size_bps":{size_bps},"take_profit":"0.16","stop_loss":"0.12","salt":"{}","ts":1795060000}}"#,
            "ab".repeat(32)
        )
    }

    #[test]
    fn parses_an_entry_and_a_close() {
        let entry = Signal::parse(entry_json(2_500).as_bytes()).unwrap();
        assert_eq!(entry.kind, SignalKind::Entry);
        assert_eq!((entry.sell_symbol(), entry.buy_symbol()), ("USDC", "XLM"));

        let close = format!(
            r#"{{"v":1,"kind":"close","leader":"{LEADER}","base":"XLM","quote":"USDC","size_bps":10000,"entry_ref":"{}","salt":"{}","ts":1795060600}}"#,
            "cd".repeat(32),
            "ef".repeat(32)
        );
        let close = Signal::parse(close.as_bytes()).unwrap();
        assert_eq!((close.sell_symbol(), close.buy_symbol()), ("XLM", "USDC"));
    }

    #[test]
    fn debug_output_never_shows_private_levels() {
        let s = format!("{:?}", Signal::parse(entry_json(100).as_bytes()).unwrap());
        assert!(!s.contains("0.16") && !s.contains("0.12"), "{s}");
        assert!(s.contains("<redacted>"));
    }

    #[test]
    fn a_signal_wipes_its_contents() {
        fn wipes_on_drop<T: ZeroizeOnDrop>() {}
        wipes_on_drop::<Signal>();

        // The same wipe `Drop` runs, observed on a value that is still alive.
        let mut signal = Signal::parse(entry_json(2_500).as_bytes()).unwrap();
        signal.zeroize();
        assert!(signal.leader.is_empty() && signal.base.is_empty() && signal.quote.is_empty());
        assert!(signal.salt.is_empty());
        assert_eq!((signal.v, signal.size_bps, signal.ts), (0, 0, 0));
        assert!(signal.take_profit.is_none() && signal.stop_loss.is_none());
    }

    pub const OTHER_LEADER: &str = "GBXGQJWVLWOYHFLVTKWV5FGHA3LNYY2JQKM7OAJAUEQFU6LPCSEFVXON";

    /// The commitment `LEADER` registers `plaintext` under.
    pub fn commitment_for(plaintext: &[u8]) -> [u8; 32] {
        commitment(&account_key(LEADER).unwrap(), &inner_hash(plaintext)).unwrap()
    }

    #[test]
    fn commitment_matches_the_shared_known_answer_vectors() {
        // The vectors every implementation (contract, client, enclave) asserts.
        let inner = [0x11u8; 32];
        let vectors = [
            (
                LEADER,
                "00000012000000000000000093140cd5e10b3690612f2b14ad60f79724f5585980ae93a743865f3331c10094",
                "ad7e3ef453f5e1eae80b44a506f0f85e551d5d0f86b2583ff351e9f9c60feae3",
            ),
            (
                OTHER_LEADER,
                "0000001200000000000000006e6826d55d9d8395759aad5e94c706d6dc63498299f70120a1205a796f14885a",
                "bd13f4bf2cf50b74d03bb7f0242b1343629d199a2a84a12f0fe8b5e7f5010c2d",
            ),
        ];
        for (leader, xdr, expected) in vectors {
            let key = account_key(leader).unwrap();
            let encoded = leader_xdr(&key).unwrap();
            assert_eq!(encoded.len(), 44);
            assert_eq!(hex::encode(encoded), xdr);
            assert_eq!(hex::encode(commitment(&key, &inner).unwrap()), expected);
        }
    }

    #[test]
    fn the_commitment_binds_the_leader_and_the_exact_bytes() {
        let bytes = entry_json(100);
        let inner = inner_hash(bytes.as_bytes());
        assert_eq!(inner, <[u8; 32]>::from(Sha256::digest(bytes.as_bytes())));

        let mine = commitment_for(bytes.as_bytes());
        let theirs = commitment(&account_key(OTHER_LEADER).unwrap(), &inner).unwrap();
        assert_ne!(mine, theirs);
        assert_ne!(mine, commitment_for(entry_json(101).as_bytes()));

        // Derived from the leader the plaintext itself names.
        assert_eq!(commitment_of_plaintext(bytes.as_bytes()), Some(mine));
        let other = bytes.replace(LEADER, OTHER_LEADER);
        assert_eq!(
            commitment_of_plaintext(other.as_bytes()),
            commitment(
                &account_key(OTHER_LEADER).unwrap(),
                &inner_hash(other.as_bytes())
            )
        );
        // No leader to bind it to: it matches nothing.
        assert_eq!(commitment_of_plaintext(b"not json"), None);
        assert_eq!(
            commitment_of_plaintext(bytes.replace(LEADER, "GBAD").as_bytes()),
            None
        );
        assert_eq!(commitment_of_plaintext(br#"{"v":1}"#), None);
    }

    #[test]
    fn rejects_invalid_signals() {
        let good = entry_json(100);
        let cases = [
            (good.replace(r#""v":1"#, r#""v":2"#), SignalError::Version),
            (good.replace(LEADER, "GBAD"), SignalError::Leader),
            (
                good.replace(r#""base":"XLM""#, r#""base":"USDC""#),
                SignalError::Asset,
            ),
            (
                good.replace(r#""base":"XLM""#, r#""base":"xlm""#),
                SignalError::Asset,
            ),
            (
                good.replace(r#""size_bps":100"#, r#""size_bps":0"#),
                SignalError::Size,
            ),
            (
                good.replace(r#""size_bps":100"#, r#""size_bps":10001"#),
                SignalError::Size,
            ),
            (good.replace(&"ab".repeat(32), "abcd"), SignalError::Salt),
            (
                good.replace(r#""kind":"entry""#, r#""kind":"close""#),
                SignalError::EntryRef,
            ),
            (
                good.replace(r#""take_profit":"0.16""#, r#""take_profit":"-1""#),
                SignalError::Price,
            ),
            (
                good.replace(r#""stop_loss":"0.12""#, r#""stop_loss":"0.0""#),
                SignalError::Price,
            ),
            (
                good.replace(r#""ts":"#, r#""extra":1,"ts":"#),
                SignalError::Json,
            ),
            ("not json".to_string(), SignalError::Json),
        ];
        for (json, err) in cases {
            assert_eq!(Signal::parse(json.as_bytes()), Err(err), "{json}");
        }
    }
}
