extern crate std;

use super::*;
use soroban_sdk::{xdr::ToXdr, Address, BytesN, Env};

fn hex(bytes: &[u8]) -> std::string::String {
    bytes.iter().map(|b| std::format!("{b:02x}")).collect()
}

fn bytes_hex(b: &Bytes) -> std::string::String {
    let mut buf = std::vec![0u8; b.len() as usize];
    b.copy_into_slice(&mut buf);
    hex(&buf)
}

/// Known-answer vectors shared with the TypeScript client and the enclave
/// (phase 2 spec, section 1). `inner` is 32 bytes of 0x11.
const VECTORS: [(&str, &str, &str); 2] = [
    (
        "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X",
        "00000012000000000000000093140cd5e10b3690612f2b14ad60f79724f5585980ae93a743865f3331c10094",
        "ad7e3ef453f5e1eae80b44a506f0f85e551d5d0f86b2583ff351e9f9c60feae3",
    ),
    (
        "GBXGQJWVLWOYHFLVTKWV5FGHA3LNYY2JQKM7OAJAUEQFU6LPCSEFVXON",
        "0000001200000000000000006e6826d55d9d8395759aad5e94c706d6dc63498299f70120a1205a796f14885a",
        "bd13f4bf2cf50b74d03bb7f0242b1343629d199a2a84a12f0fe8b5e7f5010c2d",
    ),
];

#[test]
fn signal_commitment_matches_the_known_answer_vectors() {
    let env = Env::default();
    let inner = BytesN::from_array(&env, &[0x11; 32]);
    for (strkey, xdr_hex, commitment_hex) in VECTORS {
        let leader = Address::from_str(&env, strkey);
        let xdr = leader.clone().to_xdr(&env);
        assert_eq!(xdr.len(), 44, "{strkey}");
        assert_eq!(bytes_hex(&xdr), xdr_hex, "{strkey}");
        assert_eq!(
            hex(&signal_commitment(&env, &leader, &inner).to_array()),
            commitment_hex,
            "{strkey}"
        );
    }
}

#[test]
fn signal_commitment_binds_the_leader_and_the_inner_hash() {
    let env = Env::default();
    let a = Address::from_str(&env, VECTORS[0].0);
    let b = Address::from_str(&env, VECTORS[1].0);
    let inner = BytesN::from_array(&env, &[0x11; 32]);
    let other = BytesN::from_array(&env, &[0x12; 32]);
    assert_ne!(
        signal_commitment(&env, &a, &inner),
        signal_commitment(&env, &b, &inner)
    );
    assert_ne!(
        signal_commitment(&env, &a, &inner),
        signal_commitment(&env, &a, &other)
    );
}

mod overflow {
    use crate::governance;
    use soroban_sdk::{
        contract, contractimpl,
        testutils::{Address as _, Ledger},
        Address, Env,
    };

    #[contract]
    struct Governed;

    #[contractimpl]
    impl Governed {
        pub fn __constructor(env: Env, admin: Address, timelock_secs: u64) {
            governance::init(&env, &admin, timelock_secs);
        }

        pub fn propose_admin(env: Env, new_admin: Address) {
            governance::propose_admin(&env, new_admin);
        }
    }

    /// `now + timelock_secs` is checked: an overflowing proposal reverts
    /// instead of wrapping to an effective time in the past.
    #[test]
    fn a_timelock_that_overflows_reverts_the_proposal() {
        let env = Env::default();
        env.ledger().with_mut(|l| l.timestamp = 1_800_000_000);
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let id = env.register(Governed, (admin, u64::MAX));
        let client = GovernedClient::new(&env, &id);
        let result = client.try_propose_admin(&Address::generate(&env));
        assert_eq!(
            result,
            Err(Ok(soroban_sdk::Error::from_type_and_code(
                soroban_sdk::xdr::ScErrorType::Context,
                soroban_sdk::xdr::ScErrorCode::InvalidAction,
            )))
        );
        let pending: Option<governance::PendingAdmin> =
            env.as_contract(&id, || governance::pending_admin(&env));
        assert_eq!(pending, None);
    }
}
