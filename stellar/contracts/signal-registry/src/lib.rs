#![no_std]
//! Signal Registry.
//!
//! A leader commits the hash of a signal's plaintext here before the enclave
//! executes any follower trade for it. The plaintext carries a random salt, so
//! the hash reveals nothing about the trade. The record is keyed by
//! `signal_commitment(leader, inner)`, so a commitment belongs to exactly one
//! leader and nobody else can register it first. A vault only accepts a swap
//! authorization that names a commitment from the leader it follows, so every
//! copied trade ties to a signal published before execution.
//!
//! Entry and close signals are both committed here, as opaque hashes. The kind
//! of signal and every trade parameter stay inside the sealed signal, so the
//! chain does not reveal whether a leader is opening or closing a position.

use sigmax_types::{
    governance::{self, GovError, PendingAdmin, PendingUpgrade},
    signal_commitment, SignalRecord,
};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    BytesN, Env,
};

const DAY_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;
const RECORD_TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const RECORD_TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Signal(BytesN<32>),
    LeaderCount(Address),
}

/// Errors returned by the Signal Registry.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RegistryError {
    /// This leader already committed this signal.
    AlreadyCommitted = 1,
    /// The all-zero hash is not a valid signal hash.
    ZeroCommitment = 2,
    /// There is no proposal of this kind to apply, accept or cancel.
    NothingPending = 3,
    /// The proposal's timelock has not elapsed yet.
    TimelockNotElapsed = 4,
}

impl From<GovError> for RegistryError {
    fn from(e: GovError) -> Self {
        match e {
            GovError::NothingPending => RegistryError::NothingPending,
            GovError::TimelockNotElapsed => RegistryError::TimelockNotElapsed,
        }
    }
}

/// Published when a leader commits a signal.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignalCommitted {
    #[topic]
    pub leader: Address,
    pub commitment: BytesN<32>,
    pub seq: u32,
}

#[contract]
pub struct SignalRegistry;

#[contractimpl]
impl SignalRegistry {
    /// Create the registry. `admin` may propose upgrades and a new admin; each
    /// takes effect only `timelock_secs` after it is proposed. In Tranche 1 the
    /// admin is a single Testnet key; Tranche 2 moves it to the 2-of-3 multisig
    /// described in the architecture doc.
    pub fn __constructor(env: Env, admin: Address, timelock_secs: u64) {
        governance::init(&env, &admin, timelock_secs);
        extend_instance(&env);
    }

    /// Commit a signal. Only `leader` can commit under their own address
    /// (`leader.require_auth()`).
    ///
    /// `inner` is sha256 of the signal plaintext and `ciphertext_hash` is
    /// sha256 of the sealed signal handed to the relay. The record is stored
    /// under `signal_commitment(leader, inner)`, which is returned and is the
    /// id the relay, the enclave and the vaults use. Binding the leader into
    /// the id means nobody can register a leader's signal first.
    ///
    /// Panics with `ZeroCommitment` if `inner` is all zero, and with
    /// `AlreadyCommitted` if this leader already committed this `inner`.
    pub fn commit(
        env: Env,
        leader: Address,
        inner: BytesN<32>,
        ciphertext_hash: BytesN<32>,
    ) -> BytesN<32> {
        leader.require_auth();
        if inner.to_array() == [0u8; 32] {
            panic_with_error!(&env, RegistryError::ZeroCommitment);
        }
        let commitment = signal_commitment(&env, &leader, &inner);
        let key = DataKey::Signal(commitment.clone());
        let storage = env.storage().persistent();
        if storage.has(&key) {
            panic_with_error!(&env, RegistryError::AlreadyCommitted);
        }

        let count_key = DataKey::LeaderCount(leader.clone());
        let seq = storage.get::<_, u32>(&count_key).unwrap_or(0) + 1;
        let record = SignalRecord {
            leader: leader.clone(),
            seq,
            ledger: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
            ciphertext_hash,
        };
        storage.set(&key, &record);
        storage.extend_ttl(&key, RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
        storage.set(&count_key, &seq);
        storage.extend_ttl(&count_key, RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
        extend_instance(&env);

        SignalCommitted {
            leader,
            commitment: commitment.clone(),
            seq,
        }
        .publish(&env);
        commitment
    }

    /// Return the record of a committed signal, or `None` if it was never
    /// committed (or its entry is archived and not yet restored). No auth.
    pub fn get(env: Env, commitment: BytesN<32>) -> Option<SignalRecord> {
        env.storage().persistent().get(&DataKey::Signal(commitment))
    }

    /// Number of signals `leader` has committed. No auth.
    pub fn leader_count(env: Env, leader: Address) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::LeaderCount(leader))
            .unwrap_or(0)
    }

    /// Extend the TTL of a commitment so it stays checkable. Anyone may call it;
    /// the relayer's keep-alive job does. Does nothing for unknown commitments.
    pub fn extend(env: Env, commitment: BytesN<32>) {
        let key = DataKey::Signal(commitment);
        if env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
        }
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
        Err(e) => panic_with_error!(env, RegistryError::from(e)),
    }
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
