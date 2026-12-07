//! Who may call the enclave over HTTP.
//!
//! The routes that decrypt or sign (`POST /signals`, `POST /authorize`) take a
//! shared secret from the operator: `Authorization: Bearer <ENCLAVE_API_TOKEN>`.
//! `GET /health` and `GET /keys` return public data and stay open. Without a
//! token the service runs in development mode and may only listen on loopback.
//!
//! The token keeps strangers out. It does not constrain the relayer, which
//! holds it: see the module comment of `api`.

use std::net::SocketAddr;

use sha2::{Digest, Sha256};

/// Fewest characters an API token may have.
pub const MIN_TOKEN_CHARS: usize = 32;

/// Why the service must not start with the given token and bind address.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum AccessError {
    #[error(
        "ENCLAVE_API_TOKEN must be at least {MIN_TOKEN_CHARS} printable ASCII characters \
         without spaces"
    )]
    WeakToken,
    #[error(
        "refusing to listen on {0} without ENCLAVE_API_TOKEN: set a token of at least \
         {MIN_TOKEN_CHARS} characters, or bind a loopback address"
    )]
    TokenRequired(String),
}

/// The API token, held only as its SHA-256 digest.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiToken {
    digest: [u8; 32],
}

impl ApiToken {
    /// Accept `token` if it is long enough and can travel in an HTTP header.
    pub fn new(token: &str) -> Result<Self, AccessError> {
        if token.len() < MIN_TOKEN_CHARS || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(AccessError::WeakToken);
        }
        Ok(Self {
            digest: Sha256::digest(token.as_bytes()).into(),
        })
    }

    /// Whether `candidate` is the token. Both sides are hashed and the digests
    /// compared without an early exit, so the time taken says nothing about how
    /// much of a wrong guess was right.
    fn matches(&self, candidate: &str) -> bool {
        let candidate: [u8; 32] = Sha256::digest(candidate.as_bytes()).into();
        let difference = self
            .digest
            .iter()
            .zip(candidate)
            .fold(0u8, |acc, (a, b)| acc | (a ^ b));
        difference == 0
    }
}

/// The credential in an `Authorization: Bearer <credential>` header value.
fn bearer(authorization: &str) -> Option<&str> {
    let (scheme, credential) = authorization.split_once(' ')?;
    scheme
        .eq_ignore_ascii_case("bearer")
        .then(|| credential.trim())
}

/// Whether `method path` returns public data only and needs no credential.
fn is_open_route(method: &str, path: &str) -> bool {
    method == "GET" && matches!(path, "/health" | "/keys")
}

/// How the service decides which requests it serves.
#[derive(Clone, PartialEq, Eq)]
pub enum Access {
    /// Every route except the open ones needs this token.
    Token(ApiToken),
    /// No token is configured; the service only listens on loopback, and any
    /// local process may call it (development).
    LoopbackOnly,
}

impl Access {
    /// Decide, at start, how requests will be admitted. `token` is the
    /// operator's `ENCLAVE_API_TOKEN` and `bind` every address the service is
    /// about to listen on. A weak token, or no token on an address other
    /// machines can reach, is refused.
    pub fn configure(token: Option<&str>, bind: &[SocketAddr]) -> Result<Self, AccessError> {
        if let Some(token) = token {
            return ApiToken::new(token).map(Access::Token);
        }
        match bind.iter().find(|addr| !addr.ip().is_loopback()) {
            Some(exposed) => Err(AccessError::TokenRequired(exposed.to_string())),
            None => Ok(Access::LoopbackOnly),
        }
    }

    /// Whether a request for `method path` carrying this `Authorization`
    /// header value may be served. Unknown routes are protected like the ones
    /// that sign, so a route added later is closed until it is listed as open.
    pub fn permits(&self, method: &str, path: &str, authorization: Option<&str>) -> bool {
        match self {
            Access::LoopbackOnly => true,
            Access::Token(token) => {
                is_open_route(method, path)
                    || authorization
                        .and_then(bearer)
                        .is_some_and(|credential| token.matches(credential))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn addrs(list: &[&str]) -> Vec<SocketAddr> {
        list.iter().map(|a| a.parse().unwrap()).collect()
    }

    fn with_token() -> Access {
        Access::configure(Some(TOKEN), &addrs(&["0.0.0.0:8787"])).unwrap()
    }

    #[test]
    fn a_token_must_be_long_and_fit_a_header() {
        assert!(ApiToken::new(TOKEN).is_ok());
        for weak in [
            "",
            "short",
            &TOKEN[1..],
            "0123456789abcdef 0123456789abcdef",
            "0123456789abcdef0123456789abcdef\n",
            "0123456789abcdef0123456789abcdé",
        ] {
            assert_eq!(ApiToken::new(weak).err(), Some(AccessError::WeakToken));
        }
        // A weak token is refused on loopback too: it is a mistake, not a mode.
        assert_eq!(
            Access::configure(Some("short"), &addrs(&["127.0.0.1:8787"])).err(),
            Some(AccessError::WeakToken)
        );
    }

    #[test]
    fn without_a_token_only_loopback_is_served() {
        for bind in [vec!["127.0.0.1:8787"], vec!["[::1]:8787", "127.0.0.1:8787"]] {
            assert!(Access::configure(None, &addrs(&bind)) == Ok(Access::LoopbackOnly));
        }
        for bind in [
            vec!["0.0.0.0:8787"],
            vec!["[::]:8787"],
            vec!["192.168.1.10:8787"],
            vec!["127.0.0.1:8787", "10.0.0.1:8787"],
        ] {
            assert!(matches!(
                Access::configure(None, &addrs(&bind)),
                Err(AccessError::TokenRequired(_))
            ));
        }
        // With a token any address may be served.
        assert!(Access::configure(Some(TOKEN), &addrs(&["0.0.0.0:8787"])).is_ok());
    }

    #[test]
    fn signing_routes_need_the_token() {
        let access = with_token();
        let header = format!("Bearer {TOKEN}");
        for path in ["/signals", "/authorize"] {
            assert!(access.permits("POST", path, Some(&header)));
            assert!(!access.permits("POST", path, None));
            assert!(!access.permits("POST", path, Some("")));
            assert!(!access.permits("POST", path, Some(TOKEN)));
            assert!(!access.permits("POST", path, Some("Bearer ")));
            assert!(!access.permits("POST", path, Some(&format!("Basic {TOKEN}"))));
            assert!(!access.permits("POST", path, Some(&format!("Bearer {TOKEN}x"))));
            assert!(!access.permits("POST", path, Some(&format!("Bearer {}", &TOKEN[1..]))));
        }
        // The scheme is case-insensitive (RFC 9110); the token is not.
        assert!(access.permits("POST", "/authorize", Some(&format!("bearer {TOKEN}"))));
        assert!(!access.permits(
            "POST",
            "/authorize",
            Some(&format!("Bearer {}", TOKEN.to_uppercase()))
        ));
    }

    #[test]
    fn public_routes_stay_open_and_unknown_ones_closed() {
        let access = with_token();
        assert!(access.permits("GET", "/health", None));
        assert!(access.permits("GET", "/keys", None));
        assert!(!access.permits("POST", "/keys", None));
        assert!(!access.permits("GET", "/signals", None));
        assert!(!access.permits("DELETE", "/anything", None));
    }

    #[test]
    fn loopback_mode_serves_every_route() {
        let access = Access::configure(None, &addrs(&["127.0.0.1:8787"])).unwrap();
        assert!(access.permits("POST", "/authorize", None));
        assert!(access.permits("GET", "/health", None));
    }
}
