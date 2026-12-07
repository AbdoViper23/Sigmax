#![no_std]
//! Vault factory.
//!
//! Deploys one vault per call and keeps an index of every vault it deployed, so
//! the enclave and the indexer can enumerate vaults from contract state instead
//! of scanning events (Stellar RPC keeps only about 7 days of events).
//!
//! Vaults are deployed from a fixed Wasm hash (`ContractExecutable::Wasm`), and
//! the vault has no upgrade function, so neither the factory nor its admin can
//! ever change the code of a deployed vault. The admin can only choose which
//! code and which registries *new* vaults use, and that change, the admin
//! handover and factory upgrades are all two-step and timelocked
//! (`sigmax_types::governance`): proposed, announced by an event, and applied
//! no sooner than `timelock_secs` later.

use sigmax_types::{
    governance::{self, GovError, PendingAdmin, PendingUpgrade},
    Policy, VaultConfig,
};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Bytes, BytesN, ContractExecutable, Env, Vec,
};

const DAY_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;
const INDEX_TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const INDEX_TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;
/// Largest page `vaults` returns.
const MAX_PAGE: u32 = 50;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    VaultWasm,
    Config,
    Count,
    Vault(u32),
    PendingDefaults,
}

/// Errors returned by the factory.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    /// There is no proposal of this kind to apply, accept or cancel.
    NothingPending = 1,
    /// The proposal's timelock has not elapsed yet.
    TimelockNotElapsed = 2,
}

impl From<GovError> for FactoryError {
    fn from(e: GovError) -> Self {
        match e {
            GovError::NothingPending => FactoryError::NothingPending,
            GovError::TimelockNotElapsed => FactoryError::TimelockNotElapsed,
        }
    }
}

/// New-vault defaults proposed by the admin, waiting for their timelock.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingDefaults {
    /// Proposed Wasm hash for new vaults.
    pub vault_wasm: BytesN<32>,
    /// Proposed registries and oracle for new vaults.
    pub config: VaultConfig,
    /// Earliest ledger time (unix seconds) the defaults can be applied.
    pub effective_at: u64,
}

/// Published when a vault is deployed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreated {
    #[topic]
    pub owner: Address,
    #[topic]
    pub leader: Address,
    pub vault: Address,
    pub index: u32,
}

/// Published when the admin proposes new defaults for new vaults.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DefaultsProposed {
    pub vault_wasm: BytesN<32>,
    pub config: VaultConfig,
    pub effective_at: u64,
}

/// Published when proposed defaults take effect for new vaults.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DefaultsChanged {
    pub vault_wasm: BytesN<32>,
    pub config: VaultConfig,
}

#[contract]
pub struct VaultFactory;

#[contractimpl]
impl VaultFactory {
    /// Create the factory. New vaults use `vault_wasm` (an uploaded Wasm hash)
    /// and are bound to the registries and oracle in `config`. Changes the
    /// `admin` proposes wait `timelock_secs`.
    pub fn __constructor(
        env: Env,
        admin: Address,
        timelock_secs: u64,
        vault_wasm: BytesN<32>,
        config: VaultConfig,
    ) {
        governance::init(&env, &admin, timelock_secs);
        let storage = env.storage().instance();
        storage.set(&DataKey::VaultWasm, &vault_wasm);
        storage.set(&DataKey::Config, &config);
        storage.set(&DataKey::Count, &0u32);
        extend_instance(&env);
    }

    /// Deploy a vault owned by `owner` with `policy`. Needs `owner`'s
    /// authorization. Returns the new vault's address. Panics with the
    /// vault's `InvalidPolicy` if the vault refuses the policy.
    pub fn create_vault(env: Env, owner: Address, policy: Policy) -> Address {
        owner.require_auth();
        let storage = env.storage().instance();
        let index: u32 = storage.get(&DataKey::Count).unwrap_or(0);
        let wasm: BytesN<32> = storage
            .get(&DataKey::VaultWasm)
            .expect("set in constructor");
        let config: VaultConfig = storage.get(&DataKey::Config).expect("set in constructor");

        let salt = env
            .crypto()
            .sha256(&Bytes::from_array(&env, &index.to_be_bytes()))
            .to_bytes();
        let leader = policy.leader.clone();
        let vault = env.deployer().with_current_contract(salt).deploy_contract(
            ContractExecutable::Wasm(wasm),
            (owner.clone(), config, policy),
        );

        let key = DataKey::Vault(index);
        env.storage().persistent().set(&key, &vault);
        env.storage()
            .persistent()
            .extend_ttl(&key, INDEX_TTL_THRESHOLD, INDEX_TTL_EXTEND_TO);
        storage.set(&DataKey::Count, &(index + 1));
        extend_instance(&env);

        VaultCreated {
            owner,
            leader,
            vault: vault.clone(),
            index,
        }
        .publish(&env);
        vault
    }

    /// Number of vaults deployed by this factory. No auth.
    pub fn vault_count(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    /// The vault deployed at `index`, if any. No auth.
    pub fn vault_at(env: Env, index: u32) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Vault(index))
    }

    /// Up to `limit` (at most 50) vault addresses starting at index `start`.
    /// No auth.
    pub fn vaults(env: Env, start: u32, limit: u32) -> Vec<Address> {
        let count = Self::vault_count(env.clone());
        let end = start.saturating_add(limit.min(MAX_PAGE)).min(count);
        let mut out = Vec::new(&env);
        let mut i = start;
        while i < end {
            if let Some(v) = env.storage().persistent().get(&DataKey::Vault(i)) {
                out.push_back(v);
            }
            i += 1;
        }
        out
    }

    /// Extend the TTL of the index entries `start..start+limit` (at most 50).
    /// Anyone may call it; the relayer's keep-alive job does.
    pub fn extend_index(env: Env, start: u32, limit: u32) {
        let count = Self::vault_count(env.clone());
        let end = start.saturating_add(limit.min(MAX_PAGE)).min(count);
        let mut i = start;
        while i < end {
            let key = DataKey::Vault(i);
            if env.storage().persistent().has(&key) {
                env.storage().persistent().extend_ttl(
                    &key,
                    INDEX_TTL_THRESHOLD,
                    INDEX_TTL_EXTEND_TO,
                );
            }
            i += 1;
        }
        extend_instance(&env);
    }

    /// The Wasm hash new vaults are deployed from. No auth.
    pub fn vault_wasm(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&DataKey::VaultWasm)
            .expect("set in constructor")
    }

    /// The registries and oracle new vaults are bound to. No auth.
    pub fn config(env: Env) -> VaultConfig {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .expect("set in constructor")
    }

    /// Propose new defaults (Wasm and config) for *new* vaults. Admin auth.
    /// Overwrites a pending proposal. Existing vaults are never affected.
    /// Publishes `DefaultsProposed`.
    pub fn propose_defaults(env: Env, vault_wasm: BytesN<32>, config: VaultConfig) {
        governance::require_admin(&env);
        let pending = PendingDefaults {
            vault_wasm,
            config,
            effective_at: governance::effective_at(&env),
        };
        env.storage()
            .instance()
            .set(&DataKey::PendingDefaults, &pending);
        extend_instance(&env);
        DefaultsProposed {
            vault_wasm: pending.vault_wasm,
            config: pending.config,
            effective_at: pending.effective_at,
        }
        .publish(&env);
    }

    /// Make the proposed defaults the ones new vaults are deployed with.
    /// Admin auth. Panics with `NothingPending` if none are proposed and
    /// `TimelockNotElapsed` before their `effective_at`. Publishes
    /// `DefaultsChanged`.
    pub fn apply_defaults(env: Env) {
        governance::require_admin(&env);
        let pending = ok(
            &env,
            Self::pending_defaults(env.clone()).ok_or(GovError::NothingPending),
        );
        ok(&env, governance::ensure_elapsed(&env, pending.effective_at));
        let storage = env.storage().instance();
        storage.set(&DataKey::VaultWasm, &pending.vault_wasm);
        storage.set(&DataKey::Config, &pending.config);
        storage.remove(&DataKey::PendingDefaults);
        extend_instance(&env);
        DefaultsChanged {
            vault_wasm: pending.vault_wasm,
            config: pending.config,
        }
        .publish(&env);
    }

    /// Drop the pending defaults proposal. Admin auth. Panics with
    /// `NothingPending` if there is none. Publishes
    /// `ProposalCancelled { kind: defaults }`.
    pub fn cancel_defaults(env: Env) {
        governance::require_admin(&env);
        if Self::pending_defaults(env.clone()).is_none() {
            panic_with_error!(&env, FactoryError::NothingPending);
        }
        env.storage().instance().remove(&DataKey::PendingDefaults);
        extend_instance(&env);
        governance::publish_cancelled(&env, "defaults");
    }

    /// The pending defaults proposal, if any. No auth.
    pub fn pending_defaults(env: Env) -> Option<PendingDefaults> {
        env.storage().instance().get(&DataKey::PendingDefaults)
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

    /// Propose replacing the factory code with the uploaded Wasm `wasm_hash`.
    /// Admin auth. Overwrites a pending proposal. This never touches deployed
    /// vaults. Publishes `UpgradeProposed`.
    pub fn propose_upgrade(env: Env, wasm_hash: BytesN<32>) {
        governance::propose_upgrade(&env, wasm_hash);
        extend_instance(&env);
    }

    /// Apply the pending upgrade, keeping the factory's address, storage and
    /// index. Admin auth. Panics with `NothingPending` if none is proposed and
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
        Err(e) => panic_with_error!(env, FactoryError::from(e)),
    }
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
