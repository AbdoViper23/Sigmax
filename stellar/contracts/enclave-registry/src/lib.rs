#![no_std]
//! Enclave Registry.
//!
//! Holds the enclave's two public keys: the ed25519 key that signs swap
//! authorizations, and the secp256k1 key leaders seal signals to. Every vault
//! reads `signing_key` inside `__check_auth`, so revoking the key here stops
//! enclave trading for every vault at once.
//!
//! Every change that widens trust is two-step and timelocked: new keys are
//! proposed by the admin, announced by `KeysProposed`, and can only be applied
//! `timelock_secs` later; the admin handover and code upgrades work the same
//! way (`sigmax_types::governance`). Revoking the keys only removes trust, so
//! it takes effect immediately. Tranche 2 moves the admin to the 2-of-3
//! multisig and adds the attested image digest (see
//! `docs/stellar/ARCHITECTURE.md`, Governance). Vaults never need to change for
//! that, because they only call `signing_key`.

use sigmax_types::governance::{self, GovError, PendingAdmin, PendingUpgrade};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    BytesN, Env,
};

const DAY_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    SigningKey,
    EncryptionKey,
    PendingKeys,
}

/// Errors returned by the Enclave Registry.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EnclaveRegistryError {
    /// The encryption key is not an uncompressed secp256k1 point (`0x04 ‖ X ‖ Y`).
    InvalidEncryptionKey = 1,
    /// There is no proposal of this kind to apply, accept or cancel.
    NothingPending = 2,
    /// The proposal's timelock has not elapsed yet.
    TimelockNotElapsed = 3,
}

impl From<GovError> for EnclaveRegistryError {
    fn from(e: GovError) -> Self {
        match e {
            GovError::NothingPending => EnclaveRegistryError::NothingPending,
            GovError::TimelockNotElapsed => EnclaveRegistryError::TimelockNotElapsed,
        }
    }
}

/// Enclave keys proposed by the admin, waiting for their timelock.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingKeys {
    /// Proposed ed25519 signing key.
    pub signing_key: BytesN<32>,
    /// Proposed uncompressed secp256k1 encryption key.
    pub encryption_key: BytesN<65>,
    /// Earliest ledger time (unix seconds) the keys can be applied.
    pub effective_at: u64,
}

/// Published when the admin proposes new enclave keys.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeysProposed {
    pub signing_key: BytesN<32>,
    pub encryption_key: BytesN<65>,
    pub effective_at: u64,
}

/// Published when proposed enclave keys take effect.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeysSet {
    pub signing_key: BytesN<32>,
    pub encryption_key: BytesN<65>,
}

/// Published when the admin revokes the enclave keys.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeysRevoked {
    pub signing_key: BytesN<32>,
}

#[contract]
pub struct EnclaveRegistry;

#[contractimpl]
impl EnclaveRegistry {
    /// Create the registry with no keys. `admin` proposes and revokes keys;
    /// every change that widens trust waits `timelock_secs`.
    pub fn __constructor(env: Env, admin: Address, timelock_secs: u64) {
        governance::init(&env, &admin, timelock_secs);
        extend_instance(&env);
    }

    /// Propose the enclave's signing key (ed25519) and encryption key
    /// (uncompressed secp256k1). Admin auth. Nothing changes until
    /// `apply_keys` after the timelock. Overwrites a pending proposal. Panics
    /// with `InvalidEncryptionKey` unless the encryption key starts with
    /// `0x04`. Publishes `KeysProposed`.
    pub fn propose_keys(env: Env, signing_key: BytesN<32>, encryption_key: BytesN<65>) {
        governance::require_admin(&env);
        if encryption_key.get(0) != Some(0x04) {
            panic_with_error!(&env, EnclaveRegistryError::InvalidEncryptionKey);
        }
        let pending = PendingKeys {
            signing_key,
            encryption_key,
            effective_at: governance::effective_at(&env),
        };
        env.storage()
            .instance()
            .set(&DataKey::PendingKeys, &pending);
        extend_instance(&env);
        KeysProposed {
            signing_key: pending.signing_key,
            encryption_key: pending.encryption_key,
            effective_at: pending.effective_at,
        }
        .publish(&env);
    }

    /// Make the proposed keys the active keys, replacing any current ones.
    /// Admin auth. Panics with `NothingPending` if no keys are proposed and
    /// `TimelockNotElapsed` before their `effective_at`. Publishes `KeysSet`.
    pub fn apply_keys(env: Env) {
        governance::require_admin(&env);
        let pending = ok(
            &env,
            Self::pending_keys(env.clone()).ok_or(GovError::NothingPending),
        );
        ok(&env, governance::ensure_elapsed(&env, pending.effective_at));
        let storage = env.storage().instance();
        storage.set(&DataKey::SigningKey, &pending.signing_key);
        storage.set(&DataKey::EncryptionKey, &pending.encryption_key);
        storage.remove(&DataKey::PendingKeys);
        extend_instance(&env);
        KeysSet {
            signing_key: pending.signing_key,
            encryption_key: pending.encryption_key,
        }
        .publish(&env);
    }

    /// Drop the pending key proposal. Admin auth. Panics with `NothingPending`
    /// if there is none. Publishes `ProposalCancelled { kind: keys }`.
    pub fn cancel_keys(env: Env) {
        governance::require_admin(&env);
        if Self::pending_keys(env.clone()).is_none() {
            panic_with_error!(&env, EnclaveRegistryError::NothingPending);
        }
        env.storage().instance().remove(&DataKey::PendingKeys);
        extend_instance(&env);
        governance::publish_cancelled(&env, "keys");
    }

    /// The pending key proposal, if any. No auth.
    pub fn pending_keys(env: Env) -> Option<PendingKeys> {
        env.storage().instance().get(&DataKey::PendingKeys)
    }

    /// Revoke both active enclave keys. Admin auth. Immediate: vaults reject
    /// enclave authorizations from this ledger on, and leaders can no longer
    /// seal to the enclave. Revocation only removes trust, so it is never
    /// timelocked. A pending key proposal is left in place (cancel it with
    /// `cancel_keys`). Publishes `KeysRevoked` if keys were active.
    pub fn revoke(env: Env) {
        governance::require_admin(&env);
        let storage = env.storage().instance();
        if let Some(signing_key) = storage.get::<_, BytesN<32>>(&DataKey::SigningKey) {
            storage.remove(&DataKey::SigningKey);
            storage.remove(&DataKey::EncryptionKey);
            KeysRevoked { signing_key }.publish(&env);
        }
        extend_instance(&env);
    }

    /// The ed25519 key vaults accept swap authorizations from, or `None`. No
    /// auth.
    pub fn signing_key(env: Env) -> Option<BytesN<32>> {
        env.storage().instance().get(&DataKey::SigningKey)
    }

    /// The secp256k1 key (65-byte uncompressed) leaders seal signals to, or
    /// `None`. No auth.
    pub fn encryption_key(env: Env) -> Option<BytesN<65>> {
        env.storage().instance().get(&DataKey::EncryptionKey)
    }

    /// Extend the registry's instance TTL. Anyone may call it.
    pub fn extend_ttl(env: Env) {
        extend_instance(&env);
    }

    /// The current admin. No auth.
    pub fn admin(env: Env) -> Address {
        governance::admin(&env)
    }

    /// Seconds between a proposal and the earliest time it can be applied,
    /// fixed at construction. No auth.
    pub fn timelock_secs(env: Env) -> u64 {
        governance::timelock_secs(&env)
    }

    /// Propose `new_admin`, who can accept once the timelock has elapsed.
    /// Admin auth. Overwrites a pending proposal. Publishes `AdminProposed`.
    pub fn propose_admin(env: Env, new_admin: Address) {
        governance::propose_admin(&env, new_admin);
        extend_instance(&env);
    }

    /// Become the admin. Auth of the PROPOSED admin. Panics with
    /// `NothingPending` if no handover is proposed and `TimelockNotElapsed`
    /// before its `effective_at`. The old admin keeps every right until this
    /// succeeds. Publishes `AdminChanged`.
    pub fn accept_admin(env: Env) {
        ok(&env, governance::accept_admin(&env));
        extend_instance(&env);
    }

    /// Drop the pending admin proposal. Admin auth. Panics with
    /// `NothingPending` if there is none. Publishes `ProposalCancelled`.
    pub fn cancel_admin(env: Env) {
        ok(&env, governance::cancel_admin(&env));
        extend_instance(&env);
    }

    /// The pending admin proposal, if any. No auth.
    pub fn pending_admin(env: Env) -> Option<PendingAdmin> {
        governance::pending_admin(&env)
    }

    /// Propose replacing the registry code with the uploaded Wasm `wasm_hash`.
    /// Admin auth. Overwrites a pending proposal. Publishes `UpgradeProposed`.
    pub fn propose_upgrade(env: Env, wasm_hash: BytesN<32>) {
        governance::propose_upgrade(&env, wasm_hash);
        extend_instance(&env);
    }

    /// Apply the pending upgrade, keeping the registry's address and storage.
    /// Admin auth. Panics with `NothingPending` if none is proposed and
    /// `TimelockNotElapsed` before its `effective_at`. Publishes `Upgraded`.
    pub fn apply_upgrade(env: Env) {
        ok(&env, governance::apply_upgrade(&env));
        extend_instance(&env);
    }

    /// Drop the pending upgrade. Admin auth. Panics with `NothingPending` if
    /// there is none. Publishes `ProposalCancelled`.
    pub fn cancel_upgrade(env: Env) {
        ok(&env, governance::cancel_upgrade(&env));
        extend_instance(&env);
    }

    /// The pending upgrade proposal, if any. No auth.
    pub fn pending_upgrade(env: Env) -> Option<PendingUpgrade> {
        governance::pending_upgrade(&env)
    }
}

/// Unwrap a governance result, panicking with this contract's error code.
fn ok<T>(env: &Env, result: Result<T, GovError>) -> T {
    match result {
        Ok(v) => v,
        Err(e) => panic_with_error!(env, EnclaveRegistryError::from(e)),
    }
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
