//! Enclave Registry tests. The upgrade test loads the built Vault Factory Wasm,
//! so run `stellar contract build` first.

extern crate std;

use super::*;
use sigmax_types::governance::ProposalCancelled;
use soroban_sdk::{
    events::Event,
    testutils::{Address as _, Events, Ledger},
    Address, BytesN, Env, Symbol,
};

const T0: u64 = 1_800_000_000;
const TIMELOCK: u64 = 60;
const OTHER_WASM: &[u8] =
    include_bytes!("../../target/wasm32v1-none/release/sigmax_vault_factory.wasm");

fn setup() -> (Env, Address, EnclaveRegistryClient<'static>, Address) {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = T0);
    let admin = Address::generate(&env);
    let id = env.register(EnclaveRegistry, (admin.clone(), TIMELOCK));
    let client = EnclaveRegistryClient::new(&env, &id);
    (env, id, client, admin)
}

fn setup_gov() -> (Env, Address, Address) {
    let (env, id, _, admin) = setup();
    (env, id, admin)
}

sigmax_test_mocks::governance_tests!(
    client = EnclaveRegistryClient,
    error = EnclaveRegistryError,
    setup = setup_gov,
    upgrade_wasm = OTHER_WASM,
    probe = "vault_count",
);

fn encryption_key(env: &Env, fill: u8) -> BytesN<65> {
    let mut raw = [fill; 65];
    raw[0] = 0x04;
    BytesN::from_array(env, &raw)
}

fn signing(env: &Env, fill: u8) -> BytesN<32> {
    BytesN::from_array(env, &[fill; 32])
}

fn set_time(env: &Env, t: u64) {
    env.ledger().with_mut(|l| l.timestamp = t);
}

/// Propose and apply keys through the timelock (auth mocked).
fn activate(env: &Env, client: &EnclaveRegistryClient, fill: u8) {
    env.mock_all_auths();
    sigmax_test_mocks::register_enclave_keys(
        env,
        &client.address,
        &signing(env, fill),
        &encryption_key(env, fill),
    );
}

#[test]
fn starts_with_no_keys() {
    let (_, _, client, _) = setup();
    assert_eq!(client.signing_key(), None);
    assert_eq!(client.encryption_key(), None);
    assert_eq!(client.pending_keys(), None);
}

#[test]
fn proposed_keys_take_effect_only_after_the_timelock() {
    let (env, id, client, admin) = setup();
    env.mock_all_auths();
    let effective_at = T0 + TIMELOCK;

    client.propose_keys(&signing(&env, 9), &encryption_key(&env, 7));
    assert_eq!(env.auths()[0].0, admin);
    assert_eq!(
        env.events().all().filter_by_contract(&id),
        [KeysProposed {
            signing_key: signing(&env, 9),
            encryption_key: encryption_key(&env, 7),
            effective_at,
        }
        .to_xdr(&env, &id)]
    );
    assert_eq!(
        client.pending_keys(),
        Some(PendingKeys {
            signing_key: signing(&env, 9),
            encryption_key: encryption_key(&env, 7),
            effective_at,
        })
    );
    // Proposed is not active.
    assert_eq!(client.signing_key(), None);
    assert_eq!(client.encryption_key(), None);

    set_time(&env, effective_at - 1);
    assert_eq!(
        client.try_apply_keys(),
        Err(Ok(EnclaveRegistryError::TimelockNotElapsed.into()))
    );
    assert_eq!(client.signing_key(), None);

    set_time(&env, effective_at);
    client.apply_keys();
    assert_eq!(env.auths()[0].0, admin);
    assert_eq!(
        env.events().all().filter_by_contract(&id),
        [KeysSet {
            signing_key: signing(&env, 9),
            encryption_key: encryption_key(&env, 7),
        }
        .to_xdr(&env, &id)]
    );
    assert_eq!(client.signing_key(), Some(signing(&env, 9)));
    assert_eq!(client.encryption_key(), Some(encryption_key(&env, 7)));
    assert_eq!(client.pending_keys(), None);
    assert_eq!(
        client.try_apply_keys(),
        Err(Ok(EnclaveRegistryError::NothingPending.into()))
    );
}

#[test]
fn new_keys_replace_the_active_ones_only_after_the_timelock() {
    let (env, _, client, _) = setup();
    activate(&env, &client, 1);
    client.propose_keys(&signing(&env, 2), &encryption_key(&env, 2));
    assert_eq!(client.signing_key(), Some(signing(&env, 1)));
    set_time(&env, env.ledger().timestamp() + TIMELOCK);
    client.apply_keys();
    assert_eq!(client.signing_key(), Some(signing(&env, 2)));
    assert_eq!(client.encryption_key(), Some(encryption_key(&env, 2)));
}

#[test]
fn only_the_admin_can_propose_apply_or_cancel_keys() {
    let (env, _, client, _) = setup();
    assert!(client
        .try_propose_keys(&signing(&env, 9), &encryption_key(&env, 7))
        .is_err());
    assert_eq!(client.pending_keys(), None);

    env.mock_all_auths();
    client.propose_keys(&signing(&env, 9), &encryption_key(&env, 7));
    env.set_auths(&[]);
    set_time(&env, T0 + TIMELOCK);
    assert!(client.try_apply_keys().is_err());
    assert!(client.try_cancel_keys().is_err());
    assert_eq!(client.signing_key(), None);
    assert!(client.pending_keys().is_some());
}

#[test]
fn cancel_keys_clears_the_proposal() {
    let (env, id, client, admin) = setup();
    env.mock_all_auths();
    assert_eq!(
        client.try_cancel_keys(),
        Err(Ok(EnclaveRegistryError::NothingPending.into()))
    );
    client.propose_keys(&signing(&env, 9), &encryption_key(&env, 7));
    client.cancel_keys();
    assert_eq!(env.auths()[0].0, admin);
    assert_eq!(
        env.events().all().filter_by_contract(&id),
        [ProposalCancelled {
            kind: Symbol::new(&env, "keys"),
        }
        .to_xdr(&env, &id)]
    );
    assert_eq!(client.pending_keys(), None);
    set_time(&env, T0 + TIMELOCK);
    assert_eq!(
        client.try_apply_keys(),
        Err(Ok(EnclaveRegistryError::NothingPending.into()))
    );
    assert_eq!(client.signing_key(), None);
}

#[test]
fn rejects_a_compressed_or_malformed_encryption_key() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let mut raw = [7u8; 65];
    raw[0] = 0x02;
    assert_eq!(
        client.try_propose_keys(&signing(&env, 9), &BytesN::from_array(&env, &raw)),
        Err(Ok(EnclaveRegistryError::InvalidEncryptionKey.into()))
    );
    assert_eq!(client.pending_keys(), None);
}

#[test]
fn revoke_is_immediate_and_leaves_a_pending_proposal() {
    let (env, id, client, _) = setup();
    activate(&env, &client, 1);
    client.propose_keys(&signing(&env, 2), &encryption_key(&env, 2));
    let pending = client.pending_keys();

    client.revoke();

    assert_eq!(
        env.events().all().filter_by_contract(&id),
        [KeysRevoked {
            signing_key: signing(&env, 1)
        }
        .to_xdr(&env, &id)]
    );
    assert_eq!(client.signing_key(), None);
    assert_eq!(client.encryption_key(), None);
    assert_eq!(client.pending_keys(), pending);
    assert!(pending.is_some());
}

#[test]
fn non_admin_cannot_revoke() {
    let (env, _, client, _) = setup();
    activate(&env, &client, 9);
    env.set_auths(&[]);
    assert!(client.try_revoke().is_err());
    assert!(client.signing_key().is_some());
}
