//! Signal Registry tests. The upgrade test loads the built Enclave Registry
//! Wasm, so run `stellar contract build` first.

extern crate std;

use super::*;
use soroban_sdk::{
    events::Event,
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Events, Ledger},
    Address, BytesN, Env, IntoVal, Symbol,
};

const TIMELOCK: u64 = 60;
const OTHER_WASM: &[u8] =
    include_bytes!("../../target/wasm32v1-none/release/sigmax_enclave_registry.wasm");

fn setup() -> (Env, Address, SignalRegistryClient<'static>, Address) {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_800_000_000;
        l.sequence_number = 100;
    });
    let admin = Address::generate(&env);
    let id = env.register(SignalRegistry, (admin.clone(), TIMELOCK));
    let client = SignalRegistryClient::new(&env, &id);
    (env, id, client, admin)
}

fn setup_gov() -> (Env, Address, Address) {
    let (env, id, _, admin) = setup();
    (env, id, admin)
}

sigmax_test_mocks::governance_tests!(
    client = SignalRegistryClient,
    error = RegistryError,
    setup = setup_gov,
    upgrade_wasm = OTHER_WASM,
    probe = "signing_key",
);

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

#[test]
fn commit_stores_record_and_counts_per_leader() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let other = Address::generate(&env);

    let c1 = client.commit(&leader, &hash(&env, 1), &hash(&env, 0xA1));
    assert_eq!(c1, signal_commitment(&env, &leader, &hash(&env, 1)));
    env.ledger().with_mut(|l| {
        l.timestamp += 30;
        l.sequence_number += 6;
    });
    let c2 = client.commit(&leader, &hash(&env, 2), &hash(&env, 0xA2));
    let c3 = client.commit(&other, &hash(&env, 3), &hash(&env, 0xA3));
    assert_eq!(c3, signal_commitment(&env, &other, &hash(&env, 3)));

    assert_eq!(
        client.get(&c1),
        Some(SignalRecord {
            leader: leader.clone(),
            seq: 1,
            ledger: 100,
            timestamp: 1_800_000_000,
            ciphertext_hash: hash(&env, 0xA1),
        })
    );
    assert_eq!(
        client.get(&c2),
        Some(SignalRecord {
            leader: leader.clone(),
            seq: 2,
            ledger: 106,
            timestamp: 1_800_000_030,
            ciphertext_hash: hash(&env, 0xA2),
        })
    );
    assert_eq!(client.get(&c3).unwrap().seq, 1);
    assert_eq!(client.leader_count(&leader), 2);
    assert_eq!(client.leader_count(&other), 1);
    // Records are keyed by the derived commitment, not by the inner hash.
    assert_eq!(client.get(&hash(&env, 1)), None);
    assert_eq!(client.get(&hash(&env, 9)), None);
}

#[test]
fn commit_requires_the_leaders_own_authorization() {
    let (env, id, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let inner = hash(&env, 7);
    let ct = hash(&env, 8);

    client.commit(&leader, &inner, &ct);

    assert_eq!(
        env.auths(),
        std::vec![(
            leader.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    id.clone(),
                    Symbol::new(&env, "commit"),
                    (leader.clone(), inner.clone(), ct.clone()).into_val(&env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

#[test]
fn commit_without_authorization_fails() {
    let (env, _, client, _) = setup();
    let leader = Address::generate(&env);
    assert!(client
        .try_commit(&leader, &hash(&env, 7), &hash(&env, 8))
        .is_err());
    assert_eq!(client.leader_count(&leader), 0);
}

#[test]
fn two_leaders_committing_the_same_inner_get_distinct_records() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let other = Address::generate(&env);
    let inner = hash(&env, 5);

    let mine = client.commit(&leader, &inner, &hash(&env, 0xB1));
    // Someone copying the leader's pending inner hash gets their own record and
    // does not block the leader.
    let theirs = client.commit(&other, &inner, &hash(&env, 0xB2));

    assert_ne!(mine, theirs);
    assert_eq!(client.get(&mine).unwrap().leader, leader);
    assert_eq!(client.get(&theirs).unwrap().leader, other);
    assert_eq!(client.leader_count(&leader), 1);
    assert_eq!(client.leader_count(&other), 1);
}

#[test]
fn the_same_leader_cannot_commit_the_same_inner_twice() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let inner = hash(&env, 5);

    client.commit(&leader, &inner, &hash(&env, 0xC1));
    assert_eq!(
        client.try_commit(&leader, &inner, &hash(&env, 0xC2)),
        Err(Ok(RegistryError::AlreadyCommitted.into()))
    );
    assert_eq!(client.leader_count(&leader), 1);
    let record = client
        .get(&signal_commitment(&env, &leader, &inner))
        .unwrap();
    assert_eq!(record.ciphertext_hash, hash(&env, 0xC1));
}

#[test]
fn zero_inner_is_rejected() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    assert_eq!(
        client.try_commit(&leader, &hash(&env, 0), &hash(&env, 1)),
        Err(Ok(RegistryError::ZeroCommitment.into()))
    );
    assert_eq!(client.leader_count(&leader), 0);
}

#[test]
fn commit_publishes_an_event_without_trade_details() {
    let (env, id, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let inner = hash(&env, 4);

    let commitment = client.commit(&leader, &inner, &hash(&env, 0xD4));

    assert_eq!(
        env.events().all().filter_by_contract(&id),
        [SignalCommitted {
            leader: leader.clone(),
            commitment: signal_commitment(&env, &leader, &inner),
            seq: 1,
        }
        .to_xdr(&env, &id)]
    );
    assert_eq!(commitment, signal_commitment(&env, &leader, &inner));
}

#[test]
fn extend_is_permissionless_and_ignores_unknown_commitments() {
    let (env, _, client, _) = setup();
    env.mock_all_auths();
    let leader = Address::generate(&env);
    let commitment = client.commit(&leader, &hash(&env, 1), &hash(&env, 2));
    env.set_auths(&[]);

    client.extend(&commitment);
    client.extend(&hash(&env, 2));
    assert!(client.get(&commitment).is_some());
}
