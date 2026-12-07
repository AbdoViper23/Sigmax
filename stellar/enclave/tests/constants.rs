//! The enclave repeats a few constants of the contracts instead of depending on
//! `sigmax-types` (and through it on soroban-sdk) at run time. This pins each
//! copy to the original, so a change on the contract side fails here instead of
//! producing authorizations every vault rejects.

use sigmax_enclave::{api, auth, signal, sizing};
use soroban_sdk::{Address, BytesN, Env, String as SorobanString};

#[test]
fn constants_copied_from_the_contracts_agree_with_them() {
    assert_eq!(auth::SWAP_DOMAIN, sigmax_types::SWAP_DOMAIN);
    assert_eq!(signal::COMMIT_DOMAIN, sigmax_types::COMMIT_DOMAIN);
    assert_eq!(sizing::USD_DECIMALS, sigmax_types::USD_DECIMALS);
    assert_eq!(sizing::BPS, u128::from(sigmax_types::BPS));
    assert_eq!(sizing::MAX_SLIPPAGE_BPS, 500);
    assert_eq!(sizing::MAX_SLIPPAGE_BPS, sigmax_types::MAX_SLIPPAGE_BPS);
    assert_eq!(sizing::MAX_DAILY_TRADES, sigmax_types::MAX_DAILY_TRADES);
    assert_eq!(api::MAX_SIGNAL_AGE_SECS, sigmax_types::MAX_SIGNAL_AGE_SECS);
}

#[test]
fn the_commitment_is_the_one_the_signal_registry_derives() {
    let env = Env::default();
    let leaders = [
        "GCJRIDGV4EFTNEDBF4VRJLLA66LSJ5KYLGAK5E5HIODF6MZRYEAJI44X",
        "GBXGQJWVLWOYHFLVTKWV5FGHA3LNYY2JQKM7OAJAUEQFU6LPCSEFVXON",
    ];
    for leader in leaders {
        for inner in [[0x11u8; 32], [0xa5u8; 32]] {
            let on_chain = sigmax_types::signal_commitment(
                &env,
                &Address::from_string(&SorobanString::from_str(&env, leader)),
                &BytesN::from_array(&env, &inner),
            );
            let key = signal::account_key(leader).unwrap();
            assert_eq!(
                signal::commitment(&key, &inner).unwrap(),
                on_chain.to_array()
            );
        }
    }
}

#[test]
fn an_authorization_never_outlives_what_the_vault_accepts() {
    // Checked when this test is compiled: a longer intent does not build.
    const { assert!(api::INTENT_LEDGERS <= sigmax_types::MAX_INTENT_LEDGERS) };
}
