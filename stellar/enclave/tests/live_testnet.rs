//! Live reads against Stellar Testnet, through the enclave's own RPC reader.
//!
//! Needs the network, so it is ignored by default:
//!
//! ```text
//! cargo test -- --ignored live_ --nocapture
//! ```
//!
//! It reads the deployment's live vault (from the pinned deployment file), its
//! pool and the oracle exactly as `/authorize` does, and checks each value
//! against what the deployment pins. Set `LIVE_VAULT` to read another vault,
//! `LIVE_PLAN_VAULTS` to time a plan's read of that many vaults (default 12).

use std::path::Path;

use sigmax_enclave::{
    chain::{ChainReader, RpcChain, StateQuery},
    deployment::Pinned,
};

/// The vault created on Testnet with the v2 contracts.
const LIVE_VAULT: &str = "CAQAF5HXVLJIPXC27ZV52EFY3QKMB3T74PIF4BIJHKOKJETWRGYVWRAQ";

fn deployment() -> Pinned {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../deployments/testnet.json");
    Pinned::load(&file).unwrap()
}

#[test]
#[ignore = "reads live Testnet: cargo test -- --ignored live_"]
fn live_reads_the_testnet_vault_pool_and_oracle() {
    let pinned = deployment();
    let url = std::env::var("ENCLAVE_RPC_URL").unwrap_or_else(|_| pinned.rpc_url.clone());
    let vault = std::env::var("LIVE_VAULT").unwrap_or_else(|_| LIVE_VAULT.into());
    let chain = RpcChain::new(&url, &pinned).unwrap();
    let tokens: Vec<String> = pinned.assets.values().map(|a| a.token.clone()).collect();
    let pools: Vec<String> = pinned.venues.iter().map(|v| v.pool.clone()).collect();
    let symbols: Vec<String> = pinned.assets.keys().cloned().collect();
    let unknown = [0x11u8; 32];

    let started = std::time::Instant::now();
    let state = chain
        .state(&StateQuery {
            vault: &vault,
            commitment: &unknown,
            tokens: &tokens,
            pools: &pools,
            oracle: &pinned.oracle,
            symbols: &symbols,
        })
        .unwrap();
    let batch_time = started.elapsed();
    println!("one batch in {batch_time:?}: {state:#?}");

    // The vault runs the pinned code and is bound to the pinned registries and oracle.
    assert_eq!(state.vault.wasm_hash, pinned.vault_wasm());
    let vault_state = state.vault.state.as_ref().unwrap();
    assert_eq!(
        vault_state.config.signal_registry,
        pinned.contracts.signal_registry
    );
    assert_eq!(
        vault_state.config.enclave_registry,
        pinned.contracts.enclave_registry
    );
    assert_eq!(vault_state.config.oracle, pinned.oracle);
    let snapshot = &vault_state.snapshot;
    assert!(snapshot.policy.assets.len() >= 2 && !snapshot.signal_used);
    assert_eq!(snapshot.balances.len(), tokens.len());

    // The pool is the pinned one: same token order, same fee.
    for (pool, venue) in state.pools.iter().zip(&pinned.venues) {
        assert_eq!(pool.tokens, venue.tokens);
        assert_eq!(pool.fee_bps, venue.fee_bps);
        assert!(pool.reserves.iter().all(|r| *r > 0));
    }
    assert!(state.oracle.decimals > 0);
    for symbol in &symbols {
        assert!(state.oracle.prices[symbol].price > 0, "{symbol}");
    }
    assert!(state.ledger.sequence > 0);

    // The same reads one at a time agree on everything that does not move every ledger.
    let ledger = chain.ledger().unwrap();
    assert!(ledger.sequence >= state.ledger.sequence && ledger.timestamp >= state.ledger.timestamp);
    let alone = chain.vault(&vault, &unknown, &tokens).unwrap();
    assert_eq!(alone.wasm_hash, state.vault.wasm_hash);
    let alone = alone.state.unwrap();
    assert_eq!(alone.config, vault_state.config);
    assert_eq!(alone.snapshot.policy, snapshot.policy);
    let pool = &pinned.venues[0].pool;
    let estimate = chain.estimate_swap(pool, 0, 1, 10_000_000).unwrap();
    println!("estimate_swap(0, 1, 10_000_000) = {estimate}; ledger {ledger:?}");
    assert!(estimate > 0);
    assert_eq!(chain.signal_record(&unknown).unwrap(), None);
    let oracle = chain.oracle(&pinned.oracle, &symbols).unwrap();
    assert_eq!(oracle.decimals, state.oracle.decimals);

    // A plan's reads: many vaults, a bounded number at a time, then the market once.
    // `LIVE_PLAN_VAULTS=200` measures a full-size plan.
    let count: usize = std::env::var("LIVE_PLAN_VAULTS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(12);
    let started = std::time::Instant::now();
    let many = vec![vault.clone(); count];
    let reads = chain.vaults(&many, &unknown, &tokens).unwrap();
    println!("{count} vault reads for a plan in {:?}", started.elapsed());
    assert_eq!(reads.len(), count);
    let failed: Vec<String> = reads
        .iter()
        .filter_map(|r| match r {
            Ok(read) => read.state.as_ref().err().map(|e| e.to_string()),
            Err(e) => Some(e.to_string()),
        })
        .collect();
    assert!(
        failed.is_empty(),
        "{} of {count} failed: {:?}",
        failed.len(),
        failed.first()
    );
    for read in reads {
        let read = read.unwrap();
        assert_eq!(read.wasm_hash, pinned.vault_wasm());
        assert_eq!(read.state.unwrap().snapshot.policy, snapshot.policy);
    }
    let market = chain.market(&pools, &pinned.oracle, &symbols).unwrap();
    assert!(market.ledger.sequence >= state.ledger.sequence);
    assert_eq!(market.pools.len(), pools.len());
    assert_eq!(market.pools[0].tokens, state.pools[0].tokens);
    assert_eq!(market.oracle.decimals, state.oracle.decimals);

    // A contract that is not a vault: its code is not the vault's, and that is not a read error.
    let not_a_vault = chain.vault(pool, &unknown, &tokens).unwrap();
    assert_ne!(not_a_vault.wasm_hash, pinned.vault_wasm());
}
