//! Two-step, timelocked administration shared by the Signal Registry, the
//! Enclave Registry and the Vault Factory.
//!
//! Every change that widens trust is proposed by the admin, announced by an
//! event, and can only be applied once `timelock_secs` (fixed at construction)
//! have passed, so followers can see it coming and leave. Revoking trust is
//! never timelocked; that lives in each contract.
//!
//! The functions here keep their state in the calling contract's instance
//! storage under [`GovernanceKey`]. They do not extend the instance TTL and do
//! not know the calling contract's error type: they return [`GovError`], and
//! each contract maps it to its own `#[contracterror]` code and extends its TTL
//! in its public wrapper.
//!
//! A contract using this module must not store anything else under keys that
//! serialize like `GovernanceKey` (a unit variant named `GovAdmin`,
//! `GovTimelock`, `GovPendingAdmin` or `GovPendingUpgrade`).

use soroban_sdk::{contractevent, contracttype, Address, BytesN, ContractExecutable, Env, Symbol};

use keys::GovernanceKey;

mod keys {
    // The `Gov` prefix is deliberate: it is the namespace that keeps these
    // keys apart from each contract's own storage keys.
    #![allow(clippy::enum_variant_names)]

    use soroban_sdk::contracttype;

    /// Instance-storage keys of the governance state.
    #[contracttype]
    #[derive(Clone)]
    pub(super) enum GovernanceKey {
        GovAdmin,
        GovTimelock,
        GovPendingAdmin,
        GovPendingUpgrade,
    }
}

/// A proposed admin handover.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingAdmin {
    /// The proposed admin. Only this address can accept.
    pub admin: Address,
    /// Earliest ledger time (unix seconds) the handover can be accepted.
    pub effective_at: u64,
}

/// A proposed code upgrade.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingUpgrade {
    /// Hash of the uploaded Wasm the contract will run.
    pub wasm_hash: BytesN<32>,
    /// Earliest ledger time (unix seconds) the upgrade can be applied.
    pub effective_at: u64,
}

/// Why a governance step was refused. Each contract maps these to its own
/// error codes.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum GovError {
    /// There is no proposal of this kind to apply, accept or cancel.
    NothingPending,
    /// The proposal's timelock has not elapsed yet.
    TimelockNotElapsed,
}

/// Published when the admin proposes a new admin.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub admin: Address,
    pub effective_at: u64,
}

/// Published when a proposed admin accepts and becomes the admin.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub admin: Address,
}

/// Published when the admin proposes a code upgrade.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpgradeProposed {
    pub wasm_hash: BytesN<32>,
    pub effective_at: u64,
}

/// Published when a proposed upgrade is applied.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    pub wasm_hash: BytesN<32>,
}

/// Published when the admin cancels a proposal. `kind` is `admin`, `upgrade`,
/// `keys` or `defaults`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalCancelled {
    pub kind: Symbol,
}

/// Store the first admin and the timelock. Call once, from the constructor.
pub fn init(env: &Env, admin: &Address, timelock_secs: u64) {
    let storage = env.storage().instance();
    storage.set(&GovernanceKey::GovAdmin, admin);
    storage.set(&GovernanceKey::GovTimelock, &timelock_secs);
}

/// The current admin.
pub fn admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&GovernanceKey::GovAdmin)
        .expect("admin is set in the constructor")
}

/// Require the current admin's authorization and return the admin.
pub fn require_admin(env: &Env) -> Address {
    let admin = admin(env);
    admin.require_auth();
    admin
}

/// Seconds between a proposal and the earliest time it can be applied.
pub fn timelock_secs(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&GovernanceKey::GovTimelock)
        .expect("timelock is set in the constructor")
}

/// `now + timelock_secs`, the `effective_at` of a proposal made now.
///
/// Uses checked addition. An overflow (only possible with an absurd timelock,
/// and such a proposal could never become effective) panics, which reverts the
/// call; callers see the host's generic `Error(Context, InvalidAction)`. The
/// interface spec defines no contract error code for it.
pub fn effective_at(env: &Env) -> u64 {
    match env.ledger().timestamp().checked_add(timelock_secs(env)) {
        Some(t) => t,
        None => panic!("now + timelock_secs overflows"),
    }
}

/// `Ok` once the ledger time has reached `effective_at`.
pub fn ensure_elapsed(env: &Env, effective_at: u64) -> Result<(), GovError> {
    if env.ledger().timestamp() < effective_at {
        Err(GovError::TimelockNotElapsed)
    } else {
        Ok(())
    }
}

/// Publish `ProposalCancelled { kind }`.
pub fn publish_cancelled(env: &Env, kind: &str) {
    ProposalCancelled {
        kind: Symbol::new(env, kind),
    }
    .publish(env);
}

/// Propose `new_admin`. Needs the admin's authorization. Overwrites a pending
/// proposal. Publishes `AdminProposed`.
pub fn propose_admin(env: &Env, new_admin: Address) {
    require_admin(env);
    let pending = PendingAdmin {
        admin: new_admin,
        effective_at: effective_at(env),
    };
    env.storage()
        .instance()
        .set(&GovernanceKey::GovPendingAdmin, &pending);
    AdminProposed {
        admin: pending.admin,
        effective_at: pending.effective_at,
    }
    .publish(env);
}

/// Make the proposed admin the admin. Needs the PROPOSED admin's
/// authorization and the timelock to have elapsed. Publishes `AdminChanged`.
pub fn accept_admin(env: &Env) -> Result<(), GovError> {
    let pending = pending_admin(env).ok_or(GovError::NothingPending)?;
    pending.admin.require_auth();
    ensure_elapsed(env, pending.effective_at)?;
    let storage = env.storage().instance();
    storage.set(&GovernanceKey::GovAdmin, &pending.admin);
    storage.remove(&GovernanceKey::GovPendingAdmin);
    AdminChanged {
        admin: pending.admin,
    }
    .publish(env);
    Ok(())
}

/// Drop the pending admin proposal. Needs the admin's authorization.
/// Publishes `ProposalCancelled { kind: admin }`.
pub fn cancel_admin(env: &Env) -> Result<(), GovError> {
    require_admin(env);
    if pending_admin(env).is_none() {
        return Err(GovError::NothingPending);
    }
    env.storage()
        .instance()
        .remove(&GovernanceKey::GovPendingAdmin);
    publish_cancelled(env, "admin");
    Ok(())
}

/// The pending admin proposal, if any.
pub fn pending_admin(env: &Env) -> Option<PendingAdmin> {
    env.storage()
        .instance()
        .get(&GovernanceKey::GovPendingAdmin)
}

/// Propose replacing the contract code with `wasm_hash`. Needs the admin's
/// authorization. Overwrites a pending proposal. Publishes `UpgradeProposed`.
pub fn propose_upgrade(env: &Env, wasm_hash: BytesN<32>) {
    require_admin(env);
    let pending = PendingUpgrade {
        wasm_hash,
        effective_at: effective_at(env),
    };
    env.storage()
        .instance()
        .set(&GovernanceKey::GovPendingUpgrade, &pending);
    UpgradeProposed {
        wasm_hash: pending.wasm_hash,
        effective_at: pending.effective_at,
    }
    .publish(env);
}

/// Apply the pending upgrade: the contract keeps its address and storage and
/// runs the new code from the next invocation. Needs the admin's
/// authorization and the timelock to have elapsed. Publishes `Upgraded`.
pub fn apply_upgrade(env: &Env) -> Result<(), GovError> {
    require_admin(env);
    let pending = pending_upgrade(env).ok_or(GovError::NothingPending)?;
    ensure_elapsed(env, pending.effective_at)?;
    env.storage()
        .instance()
        .remove(&GovernanceKey::GovPendingUpgrade);
    env.deployer()
        .update_current_contract(ContractExecutable::Wasm(pending.wasm_hash.clone()));
    Upgraded {
        wasm_hash: pending.wasm_hash,
    }
    .publish(env);
    Ok(())
}

/// Drop the pending upgrade. Needs the admin's authorization. Publishes
/// `ProposalCancelled { kind: upgrade }`.
pub fn cancel_upgrade(env: &Env) -> Result<(), GovError> {
    require_admin(env);
    if pending_upgrade(env).is_none() {
        return Err(GovError::NothingPending);
    }
    env.storage()
        .instance()
        .remove(&GovernanceKey::GovPendingUpgrade);
    publish_cancelled(env, "upgrade");
    Ok(())
}

/// The pending upgrade proposal, if any.
pub fn pending_upgrade(env: &Env) -> Option<PendingUpgrade> {
    env.storage()
        .instance()
        .get(&GovernanceKey::GovPendingUpgrade)
}
