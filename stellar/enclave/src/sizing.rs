//! Per-vault trade sizing.
//!
//! Given a decrypted signal and a snapshot of one vault, its pools and the
//! oracle, decide the exact swap to authorize, or why to skip the vault. Every
//! limit the vault enforces on-chain is applied here first with the same
//! integer math, so the enclave only signs trades the vault will accept.
//!
//! As in the vault, a swap whose output is the policy's `funding_asset` is an
//! **exit**: it is sized `min(balance * size_bps, pool depth cap)` and skips
//! the per-trade share and USD caps and the rolling 24-hour count and volume,
//! so the vault's own limits never keep a follower in a position. Every other
//! swap is an **entry** and is held to all of them. The enclave's own guards
//! (minimum trade size, pool depth cap, pool deviation, the oracle band floor,
//! and a fan-out allocation when the relayer planned one) apply to both, so an
//! exit can still be cut short by the pool: see `pool_budget`.
//!
//! The enclave reads the snapshot from the chain itself (`chain`), but it is
//! still not trusted to be sane: a vault's policy, a pool or the oracle may
//! hold anything their contracts allow. `plan_trade` first holds the snapshot
//! to the bounds the vault itself enforces, every operation after that is
//! checked, and a hostile snapshot ends in a `Skip`: never a panic, never a
//! number that wrapped. With a pinned deployment the tokens, decimals, pools
//! and fees a trade is priced with must also be the pinned ones.
//!
//! Planning is two pure steps, so the enclave can ask the pool for its quote
//! between them: `size_trade` decides the input amount, `price_trade` turns
//! the pool's quote for that amount into `min_out` and holds it to the
//! vault's oracle band. `plan_trade` is the two with the constant-product
//! formula as the quote.
//!
//! Fan-out (`/plan`) adds three more pure pieces: `size_trade_with` sizes a
//! vault's *desired* amount without the per-signal depth cap, `pool_budget`
//! decides how much input one signal may still put through a pool (the depth
//! cap or the vaults' oracle band, whichever binds first: `band_budget`), and
//! `pro_rata` shares that budget out.

use std::collections::BTreeMap;

use ethnum::U256;
use serde::{Deserialize, Serialize};

use crate::{deployment::Pinned, signal::Signal};

/// Basis-point denominator (`sigmax_types::BPS`).
pub const BPS: u128 = 10_000;
/// Decimals of policy USD amounts (`sigmax_types::USD_DECIMALS`).
pub const USD_DECIMALS: u32 = 7;
/// Largest `max_slippage_bps` a vault accepts (`sigmax_types::MAX_SLIPPAGE_BPS`).
pub const MAX_SLIPPAGE_BPS: u32 = 500;
/// Largest `max_daily_trades` a vault accepts (`sigmax_types::MAX_DAILY_TRADES`),
/// which is also the most marks its rolling window can hold.
pub const MAX_DAILY_TRADES: u32 = 50;
/// Policy bounds private to the vault (`contracts/vault/src/lib.rs`).
const MAX_ASSETS: usize = 8;
const MAX_VENUES: usize = 8;
const MAX_POOL_TOKENS: usize = 4;
const MAX_DECIMALS: u32 = 18;
/// Length of the vault's rolling trade window.
const WINDOW_SECS: u64 = 86_400;
/// Keep this much headroom before an oracle price or signal would go stale,
/// so the authorization is still valid when the transaction lands.
const STALENESS_MARGIN_SECS: u64 = 30;
/// Steps `amount_for_usd` may take to correct its closed-form answer. The form
/// is exact, so none is expected; more than this means the math went wrong.
const ROUNDING_GUARD_STEPS: u32 = 4;

/// An asset in the vault policy.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetSnap {
    pub token: String,
    pub symbol: String,
    pub decimals: u32,
}

/// A venue in the vault policy (pool plus pinned token order).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct VenueSnap {
    pub pool: String,
    pub tokens: Vec<String>,
}

/// One trade in the vault's rolling window.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TradeMark {
    pub timestamp: u64,
    #[serde(with = "crate::num::i128_str")]
    pub usd: i128,
}

/// The vault policy, as read from `Vault::policy`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PolicySnap {
    pub leader: String,
    pub assets: Vec<AssetSnap>,
    pub venues: Vec<VenueSnap>,
    /// Token (`C...`) the vault is funded with. A swap into it is an exit.
    pub funding_asset: String,
    pub max_trade_bps: u32,
    #[serde(with = "crate::num::i128_str")]
    pub max_trade_usd: i128,
    #[serde(with = "crate::num::i128_str")]
    pub max_daily_usd: i128,
    pub max_daily_trades: u32,
    pub max_slippage_bps: u32,
    pub max_signal_age_secs: u64,
    pub max_oracle_age_secs: u64,
    pub expires_at: u64,
}

/// Everything the enclave needs to know about one vault.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultSnapshot {
    pub vault: String,
    pub paused: bool,
    pub policy: PolicySnap,
    /// Token contract → vault balance (base units).
    #[serde(with = "crate::num::i128_map")]
    pub balances: BTreeMap<String, i128>,
    pub recent: Vec<TradeMark>,
    pub signal_used: bool,
}

/// One pool's live state.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PoolSnapshot {
    pub pool: String,
    pub tokens: Vec<String>,
    #[serde(with = "crate::num::u128_vec")]
    pub reserves: Vec<u128>,
    pub fee_bps: u32,
}

/// One oracle price.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PricePoint {
    #[serde(with = "crate::num::i128_str")]
    pub price: i128,
    pub timestamp: u64,
}

/// Oracle prices by ticker.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct OracleSnapshot {
    pub decimals: u32,
    pub prices: BTreeMap<String, PricePoint>,
}

/// The on-chain record of the signal being executed.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SignalRecordSnap {
    pub leader: String,
    pub seq: u32,
    pub ledger: u32,
    pub timestamp: u64,
    /// sha256 of the sealed signal the leader committed (64 hex).
    pub ciphertext_hash: String,
}

/// Enclave-side sizing knobs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SizingConfig {
    /// `min_out` = pool estimate less this many basis points.
    pub slippage_bps: u32,
    /// Most of a pool's input reserve one signal may consume across all vaults.
    pub max_pool_share_bps: u32,
    /// Smallest trade worth sending, in policy USD units (7 decimals).
    pub min_trade_usd: u128,
    /// Furthest a pool's own price may sit from the oracle before the enclave
    /// refuses to trade through it, whatever band the vault allows.
    pub max_pool_deviation_bps: u32,
    /// How far inside the tightest vault band a planned fan-out stops: the
    /// band budget is computed against `band - fanout_margin_bps`.
    pub fanout_margin_bps: u32,
}

impl Default for SizingConfig {
    fn default() -> Self {
        Self {
            slippage_bps: 50,
            max_pool_share_bps: 200,
            min_trade_usd: 10_000_000,
            max_pool_deviation_bps: 100,
            fanout_margin_bps: 50,
        }
    }
}

/// The swap to authorize for one vault.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Plan {
    pub pool: String,
    pub token_in: String,
    pub token_out: String,
    pub in_idx: u32,
    pub out_idx: u32,
    #[serde(with = "crate::num::u128_str")]
    pub amount_in: u128,
    #[serde(with = "crate::num::u128_str")]
    pub min_out: u128,
    #[serde(with = "crate::num::u128_str")]
    pub usd_value: u128,
}

/// One vault's trade, sized but not yet priced.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SizedTrade {
    pub pool: String,
    pub token_in: String,
    pub token_out: String,
    pub in_idx: u32,
    pub out_idx: u32,
    pub amount_in: u128,
    pub usd_value: u128,
    /// What `amount_in` buys at the oracle price, with no fee and no impact.
    pub fair_out: u128,
    /// The vault's oracle band: `min_out` may sit at most this far below `fair_out`.
    pub max_slippage_bps: u32,
    /// The pool state the trade was sized against.
    pub reserve_in: u128,
    pub reserve_out: u128,
    pub fee_bps: u32,
    /// The oracle prices it was sized with.
    pub price: FairPrice,
}

/// The oracle's view of one traded pair: everything the vault's USD and
/// fair-output formulas need.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FairPrice {
    /// Oracle price of the asset sold.
    pub p_in: u128,
    /// Oracle price of the asset bought.
    pub p_out: u128,
    pub in_decimals: u32,
    pub out_decimals: u32,
    pub oracle_decimals: u32,
}

impl FairPrice {
    /// USD value (7 decimals) of `amount` of the asset sold, as the vault computes it.
    pub fn usd_value(&self, amount: u128) -> Result<u128, Skip> {
        usd_value(amount, self.p_in, self.in_decimals, self.oracle_decimals)
    }

    /// What `amount_in` buys at the oracle price, with no fee and no impact.
    pub fn fair_output(&self, amount_in: u128) -> Result<u128, Skip> {
        fair_output(
            amount_in,
            self.p_in,
            self.p_out,
            self.in_decimals,
            self.out_decimals,
        )
    }
}

/// What other vaults already hold of a signal's pool depth, and the ceiling
/// on this vault's own trade.
#[derive(Clone, Copy, Debug)]
pub struct Usage<'a> {
    /// Input other vaults were *authorized* for, per pool. The pool-deviation
    /// guard treats it as traded when it looks for the price the signal found.
    pub traded: &'a BTreeMap<String, u128>,
    /// Input other vaults hold of the per-signal depth cap, per pool:
    /// authorized or allocated. `None` sizes without the depth cap (a plan's
    /// desired amount).
    pub reserved: Option<&'a BTreeMap<String, u128>>,
    /// The vault's own fan-out allocation: its trade is at most this.
    pub allocation: Option<u128>,
}

impl SizedTrade {
    /// The constant-product quote for this trade, from the reserves it was sized against.
    pub fn constant_product_quote(&self) -> Result<u128, Skip> {
        constant_product_out(
            self.amount_in,
            self.reserve_in,
            self.reserve_out,
            self.fee_bps,
        )
    }
}

/// Why a vault gets no trade for this signal.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Skip {
    #[error("snapshot is invalid: {0}")]
    InvalidSnapshot(&'static str),
    #[error("vault is paused")]
    Paused,
    #[error("vault delegation expired")]
    Expired,
    #[error("vault follows another leader")]
    WrongLeader,
    #[error("vault already traded this signal")]
    SignalUsed,
    #[error("signal is too old for this vault")]
    SignalTooOld,
    #[error("asset {0} is not in the vault policy")]
    AssetNotInPolicy(String),
    #[error("the vault's {0} is not the asset this enclave supports under that ticker")]
    UnsupportedAsset(String),
    #[error("no allowlisted pool with live state trades this pair")]
    NoVenue,
    #[error("pool token order changed since the owner pinned it")]
    VenueMismatch,
    #[error("oracle has no price for {0}")]
    OracleUnavailable(String),
    #[error("oracle price for {0} is stale")]
    OracleStale(String),
    #[error("vault holds none of the asset to sell")]
    NothingToSell,
    #[error("vault reached its daily trade count")]
    DailyTradeLimit,
    #[error("vault reached its daily USD volume")]
    DailyVolumeLimit,
    #[error("signal already used its share of pool depth")]
    PoolDepthExhausted,
    #[error("pool price is further from the oracle than the enclave allows")]
    PoolDeviatesFromOracle,
    #[error("trade is below the minimum size")]
    TooSmall,
    #[error("allocation below the minimum trade")]
    AllocationTooSmall,
    #[error("pool price is outside the vault's oracle band")]
    PoolOutsideOracleBand,
    #[error("arithmetic overflow")]
    Math,
}

fn wide(x: u128) -> U256 {
    U256::from(x)
}

/// `x` as a `u128`, or `Skip::Math` when it does not fit.
fn narrow(x: U256) -> Result<u128, Skip> {
    u128::try_from(x).map_err(|_| Skip::Math)
}

fn add(a: U256, b: U256) -> Result<U256, Skip> {
    a.checked_add(b).ok_or(Skip::Math)
}

fn sub(a: U256, b: U256) -> Result<U256, Skip> {
    a.checked_sub(b).ok_or(Skip::Math)
}

fn mul(a: U256, b: U256) -> Result<U256, Skip> {
    a.checked_mul(b).ok_or(Skip::Math)
}

/// `floor(a / b)`; a zero divisor is `Skip::Math`.
fn div(a: U256, b: U256) -> Result<U256, Skip> {
    a.checked_div(b).ok_or(Skip::Math)
}

/// `10^n`, or `Skip::Math` from `n = 78`, where it no longer fits 256 bits.
fn pow10(n: u32) -> Result<U256, Skip> {
    U256::from(10u8).checked_pow(n).ok_or(Skip::Math)
}

/// `10^(token_decimals + oracle_decimals)`: the divisor of the vault's USD formula.
fn usd_scale(token_decimals: u32, oracle_decimals: u32) -> Result<U256, Skip> {
    pow10(
        token_decimals
            .checked_add(oracle_decimals)
            .ok_or(Skip::Math)?,
    )
}

/// `floor(a * b / c)`.
fn mul_div(a: u128, b: u128, c: u128) -> Result<u128, Skip> {
    narrow(div(mul(wide(a), wide(b))?, wide(c))?)
}

/// `BPS - bps`: what is left of a whole after taking `bps` basis points.
fn bps_less(bps: u32) -> Result<u128, Skip> {
    BPS.checked_sub(u128::from(bps)).ok_or(Skip::Math)
}

/// Seconds from `timestamp` to `now`, plus the staleness margin.
fn age_with_margin(now: u64, timestamp: u64) -> Result<u64, Skip> {
    now.saturating_sub(timestamp)
        .checked_add(STALENESS_MARGIN_SECS)
        .ok_or(Skip::Math)
}

/// Vault formula: `amount * price * 10^7 / 10^(token_decimals + oracle_decimals)`.
pub fn usd_value(
    amount: u128,
    price: u128,
    token_decimals: u32,
    oracle_decimals: u32,
) -> Result<u128, Skip> {
    let value = mul(mul(wide(amount), wide(price))?, pow10(USD_DECIMALS)?)?;
    narrow(div(value, usd_scale(token_decimals, oracle_decimals)?)?)
}

/// Largest amount whose `usd_value` is at most `usd`.
fn amount_for_usd(
    usd: u128,
    price: u128,
    token_decimals: u32,
    oracle_decimals: u32,
) -> Result<u128, Skip> {
    // usd_value(a) = floor(a * p * 10^7 / N) <= usd  <=>  a <= ((usd + 1) * N - 1) / (p * 10^7),
    // with N = 10^(token_decimals + oracle_decimals).
    let n = usd_scale(token_decimals, oracle_decimals)?;
    let numerator = sub(mul(add(wide(usd), U256::ONE)?, n)?, U256::ONE)?;
    let mut amount = narrow(div(numerator, mul(wide(price), pow10(USD_DECIMALS)?)?)?)?;
    for _ in 0..ROUNDING_GUARD_STEPS {
        if amount == 0 || usd_value(amount, price, token_decimals, oracle_decimals)? <= usd {
            return Ok(amount);
        }
        amount -= 1;
    }
    Err(Skip::Math)
}

/// Vault formula: `amount_in * p_in * 10^out_dec / (p_out * 10^in_dec)`.
pub fn fair_output(
    amount_in: u128,
    p_in: u128,
    p_out: u128,
    in_dec: u32,
    out_dec: u32,
) -> Result<u128, Skip> {
    let value = mul(mul(wide(amount_in), wide(p_in))?, pow10(out_dec)?)?;
    narrow(div(value, mul(wide(p_out), pow10(in_dec)?)?)?)
}

/// Constant-product output after an input fee, as Aquarius volatile pools compute it.
pub fn constant_product_out(
    amount_in: u128,
    reserve_in: u128,
    reserve_out: u128,
    fee_bps: u32,
) -> Result<u128, Skip> {
    let in_net = mul_div(amount_in, bps_less(fee_bps)?, BPS)?;
    let depth = add(wide(reserve_in), wide(in_net))?;
    narrow(div(mul(wide(reserve_out), wide(in_net))?, depth)?)
}

fn pool_is_valid(pool: &PoolSnapshot) -> bool {
    u128::from(pool.fee_bps) < BPS
        && pool.tokens.len() == pool.reserves.len()
        && pool.tokens.len() <= MAX_POOL_TOKENS
}

/// Whether the vault's `policy_is_valid` would accept the numeric limits of `p`.
fn limits_are_valid(p: &PolicySnap) -> bool {
    (1..=BPS).contains(&u128::from(p.max_trade_bps))
        && (1..=MAX_SLIPPAGE_BPS).contains(&p.max_slippage_bps)
        && (1..=MAX_DAILY_TRADES).contains(&p.max_daily_trades)
        && p.max_trade_usd > 0
        && p.max_daily_usd >= p.max_trade_usd
}

/// Refuse a snapshot no real vault, pool or oracle could produce, before any
/// arithmetic touches it. The policy bounds mirror `policy_is_valid` in
/// `contracts/vault/src/lib.rs`; the rest bounds what the caller adds to it.
fn validate_snapshot(
    vault: &VaultSnapshot,
    pools: &[PoolSnapshot],
    oracle: &OracleSnapshot,
) -> Result<(), Skip> {
    let p = &vault.policy;
    let invalid = |what| Err(Skip::InvalidSnapshot(what));
    if !(2..=MAX_ASSETS).contains(&p.assets.len())
        || p.assets.iter().any(|a| a.decimals > MAX_DECIMALS)
    {
        return invalid("policy assets");
    }
    if !p.assets.iter().any(|a| a.token == p.funding_asset) {
        return invalid("policy funding asset");
    }
    if !(1..=MAX_VENUES).contains(&p.venues.len())
        || p.venues
            .iter()
            .any(|v| !(2..=MAX_POOL_TOKENS).contains(&v.tokens.len()))
    {
        return invalid("policy venues");
    }
    if !limits_are_valid(p) {
        return invalid("policy limits");
    }
    let most_marks = usize::try_from(MAX_DAILY_TRADES).unwrap_or(usize::MAX);
    if vault.recent.len() > most_marks || vault.recent.iter().any(|m| m.usd < 0) {
        return invalid("recent trades");
    }
    if oracle.decimals > MAX_DECIMALS {
        return invalid("oracle decimals");
    }
    if pools.len() > MAX_VENUES || !pools.iter().all(pool_is_valid) {
        return invalid("pools");
    }
    Ok(())
}

/// The reasons a vault takes no signal at all, whatever the market looks like.
fn check_vault(
    signal: &Signal,
    record: &SignalRecordSnap,
    vault: &VaultSnapshot,
    now: u64,
) -> Result<(), Skip> {
    let policy = &vault.policy;
    if vault.paused {
        return Err(Skip::Paused);
    }
    if now >= policy.expires_at {
        return Err(Skip::Expired);
    }
    if policy.leader != record.leader || signal.leader != record.leader {
        return Err(Skip::WrongLeader);
    }
    if vault.signal_used {
        return Err(Skip::SignalUsed);
    }
    if age_with_margin(now, record.timestamp)? > policy.max_signal_age_secs {
        return Err(Skip::SignalTooOld);
    }
    Ok(())
}

/// The policy asset quoted under `symbol`. Under a pinned deployment it must be
/// exactly the supported asset of that ticker: same token, same decimals.
fn resolve_asset<'a>(
    policy: &'a PolicySnap,
    symbol: &str,
    pinned: Option<&Pinned>,
) -> Result<&'a AssetSnap, Skip> {
    let asset = policy
        .assets
        .iter()
        .find(|a| a.symbol == symbol)
        .ok_or_else(|| Skip::AssetNotInPolicy(symbol.to_string()))?;
    let supported = pinned.is_none_or(|p| {
        p.asset(symbol)
            .is_some_and(|s| s.token == asset.token && s.decimals == asset.decimals)
    });
    if !supported {
        return Err(Skip::UnsupportedAsset(symbol.to_string()));
    }
    Ok(asset)
}

/// The pool a trade goes through and the two reserves it trades against.
struct Route<'a> {
    pool: &'a PoolSnapshot,
    in_idx: usize,
    out_idx: usize,
    reserve_in: u128,
    reserve_out: u128,
}

/// Check a pool's live state against the venue it is traded as. Under a pinned
/// deployment the state must carry the pinned token order and fee, so the
/// caller cannot choose what the pool is priced with.
fn check_pool_state(
    pool: &PoolSnapshot,
    venue: &VenueSnap,
    pinned: Option<&Pinned>,
) -> Result<(), Skip> {
    if let Some(supported) = pinned.and_then(|p| p.venue(&pool.pool)) {
        if pool.tokens != supported.tokens {
            return Err(Skip::InvalidSnapshot("pool tokens are not the pinned ones"));
        }
        if pool.fee_bps != supported.fee_bps {
            return Err(Skip::InvalidSnapshot("pool fee is not the pinned one"));
        }
    }
    if pool.tokens != venue.tokens {
        return Err(Skip::VenueMismatch);
    }
    Ok(())
}

/// The allowlisted venue with the deepest input reserve for `sell` → `buy`.
///
/// A venue is passed over when it does not hold both tokens, when the caller
/// sent no live state for it, or, under a pinned deployment, when its pool is
/// not a supported one listed with the same token order.
fn select_route<'a>(
    policy: &PolicySnap,
    pools: &'a [PoolSnapshot],
    sell: &AssetSnap,
    buy: &AssetSnap,
    pinned: Option<&Pinned>,
) -> Result<Route<'a>, Skip> {
    let mut best: Option<Route<'a>> = None;
    for venue in &policy.venues {
        let (Some(in_idx), Some(out_idx)) = (
            venue.tokens.iter().position(|t| *t == sell.token),
            venue.tokens.iter().position(|t| *t == buy.token),
        ) else {
            continue;
        };
        let supported = pinned.is_none_or(|p| {
            p.venue(&venue.pool)
                .is_some_and(|s| s.tokens == venue.tokens)
        });
        if !supported {
            continue;
        }
        let Some(pool) = pools.iter().find(|p| p.pool == venue.pool) else {
            continue;
        };
        check_pool_state(pool, venue, pinned)?;
        let (Some(&reserve_in), Some(&reserve_out)) =
            (pool.reserves.get(in_idx), pool.reserves.get(out_idx))
        else {
            return Err(Skip::VenueMismatch);
        };
        if best.as_ref().is_none_or(|b| reserve_in > b.reserve_in) {
            best = Some(Route {
                pool,
                in_idx,
                out_idx,
                reserve_in,
                reserve_out,
            });
        }
    }
    best.ok_or(Skip::NoVenue)
}

/// The oracle price of `symbol`, refused when missing, not positive, or within
/// the staleness margin of `max_age`.
fn price_of(oracle: &OracleSnapshot, symbol: &str, now: u64, max_age: u64) -> Result<u128, Skip> {
    let unavailable = || Skip::OracleUnavailable(symbol.to_string());
    let point = oracle.prices.get(symbol).ok_or_else(unavailable)?;
    let price = u128::try_from(point.price)
        .ok()
        .filter(|p| *p > 0)
        .ok_or_else(unavailable)?;
    if age_with_margin(now, point.timestamp)? > max_age {
        return Err(Skip::OracleStale(symbol.to_string()));
    }
    Ok(price)
}

/// The traded pair with its oracle prices.
struct Pair<'a> {
    sell: &'a AssetSnap,
    price: FairPrice,
}

impl Pair<'_> {
    /// USD value of `amount` of the asset being sold.
    fn usd_value(&self, amount: u128) -> Result<u128, Skip> {
        self.price.usd_value(amount)
    }

    /// Largest amount of the asset being sold worth at most `usd`.
    fn amount_for_usd(&self, usd: u128) -> Result<u128, Skip> {
        amount_for_usd(
            usd,
            self.price.p_in,
            self.sell.decimals,
            self.price.oracle_decimals,
        )
    }

    /// What `amount_in` buys at the oracle price, with no fee and no impact.
    fn fair_output(&self, amount_in: u128) -> Result<u128, Skip> {
        self.price.fair_output(amount_in)
    }
}

/// USD volume the vault may still trade in its rolling 24-hour window, counted
/// exactly as the vault prunes it.
fn remaining_daily_usd(vault: &VaultSnapshot, now: u64) -> Result<u128, Skip> {
    let policy = &vault.policy;
    let window: Vec<&TradeMark> = vault
        .recent
        .iter()
        .filter(|m| m.timestamp.saturating_add(WINDOW_SECS) > now)
        .collect();
    if u32::try_from(window.len()).map_or(true, |n| n >= policy.max_daily_trades) {
        return Err(Skip::DailyTradeLimit);
    }
    let used = window
        .iter()
        .try_fold(0i128, |sum, m| sum.checked_add(m.usd))
        .ok_or(Skip::Math)?;
    let remaining = policy.max_daily_usd.checked_sub(used).ok_or(Skip::Math)?;
    match u128::try_from(remaining) {
        Ok(usd) if usd > 0 => Ok(usd),
        _ => Err(Skip::DailyVolumeLimit),
    }
}

/// The reserves `route` held before this signal traded through it.
///
/// `used` is the input already authorized for the signal through this pool.
/// Undoing it along the constant-product curve (`x * y = k`, with the fee kept
/// out of the swapped amount) gives the reserves the signal found. With
/// nothing used yet these are the current reserves, exactly.
fn reserves_before_signal(route: &Route, used: u128) -> Result<(u128, u128), Skip> {
    reserves_before(
        route.reserve_in,
        route.reserve_out,
        route.pool.fee_bps,
        used,
    )
}

/// [`reserves_before_signal`] on bare reserves: what a pool now holding
/// `reserve_in` / `reserve_out` held before `used` of input went in.
fn reserves_before(
    reserve_in: u128,
    reserve_out: u128,
    fee_bps: u32,
    used: u128,
) -> Result<(u128, u128), Skip> {
    let used_net = mul_div(used, bps_less(fee_bps)?, BPS)?;
    let before_in = reserve_in
        .checked_sub(used_net)
        .filter(|r| *r > 0)
        .ok_or(Skip::PoolDepthExhausted)?;
    let before_out = mul_div(reserve_in, reserve_out, before_in)?;
    Ok((before_in, before_out))
}

/// Refuse a pool whose own price is further from the oracle than `limit_bps`,
/// whatever band the vault allows.
///
/// A vault's `max_slippage_bps` is what its owner can lose per trade to anyone
/// able to move the pool to the edge of that band first. This limit is the
/// enclave's own and is the same for every vault.
///
/// The price is taken before this signal's own flow. One signal fans out to
/// many vaults and each fill moves the pool for the next, which must not count
/// against the pool. The estimate treats authorized input as traded: an
/// authorization that never lands overstates the signal's flow, and the
/// measured deviation is then off by about twice that input's share of the
/// pool. The vault's band, checked next and again on-chain, does not rely on it.
fn check_pool_deviation(
    route: &Route,
    used: u128,
    pair: &Pair,
    limit_bps: u32,
) -> Result<(), Skip> {
    let (reserve_in, reserve_out) = reserves_before_signal(route, used)?;
    let fair = pair.fair_output(reserve_in)?;
    // |reserve_out - fair| / fair > limit_bps / BPS, without dividing.
    let off = mul(wide(reserve_out.abs_diff(fair)), wide(BPS))?;
    let allowed = mul(wide(fair), wide(u128::from(limit_bps)))?;
    if off > allowed {
        return Err(Skip::PoolDeviatesFromOracle);
    }
    Ok(())
}

/// Decide how much one vault trades, before the pool is asked for its price.
///
/// An entry is sized `min(balance * size_bps, balance * max_trade_bps, the
/// policy's USD cap, what is left of its daily volume, pool depth cap)` and
/// skipped once the daily trade count or volume is used up. An exit (the asset
/// bought is the policy's `funding_asset`) is sized `min(balance * size_bps,
/// pool depth cap)` and is not held to the share, USD or daily limits, exactly
/// as the vault decides it on-chain.
///
/// `used_in` is the input this signal already had authorized through each pool
/// for other vaults. `pinned` is the deployment the enclave serves; `None`
/// (unit tests only) takes assets, pools and fees from the snapshot as given.
///
/// Reasons to skip are checked from the vault outwards: the snapshot itself,
/// the vault's state, its assets and venues, the oracle, the vault's own
/// limits, and only then the state of the pool.
// Pure function of distinct inputs; bundling them would only hide what it reads.
#[allow(clippy::too_many_arguments)]
pub fn size_trade(
    signal: &Signal,
    record: &SignalRecordSnap,
    vault: &VaultSnapshot,
    pools: &[PoolSnapshot],
    oracle: &OracleSnapshot,
    now: u64,
    used_in: &BTreeMap<String, u128>,
    cfg: &SizingConfig,
    pinned: Option<&Pinned>,
) -> Result<SizedTrade, Skip> {
    let usage = Usage {
        traded: used_in,
        reserved: Some(used_in),
        allocation: None,
    };
    size_trade_with(
        signal, record, vault, pools, oracle, now, usage, cfg, pinned,
    )
}

/// [`size_trade`] with the pool usage split in two (see [`Usage`]): the flow
/// the deviation guard discounts, and what counts against the depth cap,
/// which may be left out. The vault's allocation, when it has one, is one
/// more cap on the trade.
// Pure function of distinct inputs; bundling them would only hide what it reads.
#[allow(clippy::too_many_arguments)]
pub fn size_trade_with(
    signal: &Signal,
    record: &SignalRecordSnap,
    vault: &VaultSnapshot,
    pools: &[PoolSnapshot],
    oracle: &OracleSnapshot,
    now: u64,
    usage: Usage,
    cfg: &SizingConfig,
    pinned: Option<&Pinned>,
) -> Result<SizedTrade, Skip> {
    validate_snapshot(vault, pools, oracle)?;
    check_vault(signal, record, vault, now)?;

    let policy = &vault.policy;
    let sell = resolve_asset(policy, signal.sell_symbol(), pinned)?;
    let buy = resolve_asset(policy, signal.buy_symbol(), pinned)?;
    let route = select_route(policy, pools, sell, buy, pinned)?;
    let pair = Pair {
        sell,
        price: FairPrice {
            p_in: price_of(oracle, &sell.symbol, now, policy.max_oracle_age_secs)?,
            p_out: price_of(oracle, &buy.symbol, now, policy.max_oracle_age_secs)?,
            in_decimals: sell.decimals,
            out_decimals: buy.decimals,
            oracle_decimals: oracle.decimals,
        },
    };

    let held = vault.balances.get(&sell.token).copied().unwrap_or(0);
    let balance = u128::try_from(held).unwrap_or(0);
    if balance == 0 {
        return Err(Skip::NothingToSell);
    }
    let is_exit = buy.token == policy.funding_asset;
    // Entries only: the vault neither limits nor counts exits in its window.
    let remaining_usd = if is_exit {
        None
    } else {
        Some(remaining_daily_usd(vault, now)?)
    };

    let mut caps = vec![mul_div(balance, u128::from(signal.size_bps), BPS)?];
    if let Some(reserved) = usage.reserved {
        let used = reserved.get(&route.pool.pool).copied().unwrap_or(0);
        let pool_share = mul_div(route.reserve_in, u128::from(cfg.max_pool_share_bps), BPS)?;
        let pool_cap = pool_share.saturating_sub(used);
        if pool_cap == 0 {
            return Err(Skip::PoolDepthExhausted);
        }
        caps.push(pool_cap);
    }
    let traded = usage.traded.get(&route.pool.pool).copied().unwrap_or(0);
    check_pool_deviation(&route, traded, &pair, cfg.max_pool_deviation_bps)?;

    if let Some(remaining_usd) = remaining_usd {
        let max_trade_usd = u128::try_from(policy.max_trade_usd).map_err(|_| Skip::Math)?;
        caps.extend([
            mul_div(balance, u128::from(policy.max_trade_bps), BPS)?,
            pair.amount_for_usd(max_trade_usd)?,
            pair.amount_for_usd(remaining_usd)?,
        ]);
    }
    caps.extend(usage.allocation);
    let amount_in = caps.into_iter().min().unwrap_or(0);

    let usd = pair.usd_value(amount_in)?;
    if amount_in == 0 || usd < cfg.min_trade_usd {
        return Err(Skip::TooSmall);
    }

    Ok(SizedTrade {
        pool: route.pool.pool.clone(),
        token_in: sell.token.clone(),
        token_out: buy.token.clone(),
        in_idx: u32::try_from(route.in_idx).map_err(|_| Skip::Math)?,
        out_idx: u32::try_from(route.out_idx).map_err(|_| Skip::Math)?,
        amount_in,
        usd_value: usd,
        fair_out: pair.fair_output(amount_in)?,
        max_slippage_bps: policy.max_slippage_bps,
        reserve_in: route.reserve_in,
        reserve_out: route.reserve_out,
        fee_bps: route.pool.fee_bps,
        price: pair.price,
    })
}

/// The largest total input `X`, at most `limit`, that one signal may put
/// through a constant-product pool before the *last* unit in no longer clears
/// the vaults' oracle floor.
///
/// With reserves `R_in`, `R_out` before the signal and pool fee `f`, once `X`
/// has gone in the next unit of input buys (the derivative of the
/// constant-product output `R_out * (1-f) X / (R_in + (1-f) X)`):
///
/// ```text
/// marginal(X) = (1-f) * R_in * R_out / (R_in + (1-f) X)^2
/// ```
///
/// The enclave signs `min_out` at the pool's quote less its slippage `s`, and
/// the vault refuses a `min_out` below `fair * (1-b)`, where `fair` is the
/// oracle rate (`p_in 10^out_dec / (p_out 10^in_dec)`, output per input) and
/// `b` is `band_bps`. The budget is the largest `X` with
///
/// ```text
/// marginal(X) * (1-s) >= fair * (1-b)
/// ```
///
/// which, multiplied out with `D = R_in BPS + (BPS - f_bps) X`, is the exact
/// integer test
///
/// ```text
/// R_out R_in (BPS - f_bps) (BPS - s_bps) BPS p_out 10^in_dec
///     >= D^2 p_in 10^out_dec (BPS - b_bps)
/// ```
///
/// The left side does not depend on `X` and the right side grows with it, so
/// a binary search over `[0, limit]` finds the largest `X` that passes. When
/// even `X = 0` fails (the pool's own price, less fee and slippage, is already
/// outside the band), the budget is 0.
///
/// Every vault's fill is the average over its own slice of `[0, X]`, which on
/// a constant-product curve is better than the marginal price at the end of
/// that slice: so whatever order the vaults land in, each one's quote clears
/// the floor, as long as nothing else moves the pool meanwhile. Arithmetic
/// that does not fit 256 bits (no realistic 7-decimal pool comes near) fails
/// closed with `Skip::Math`.
// Pure function of distinct inputs; bundling them would only hide what it reads.
#[allow(clippy::too_many_arguments)]
pub fn band_budget(
    reserve_in: u128,
    reserve_out: u128,
    fee_bps: u32,
    slippage_bps: u32,
    price: &FairPrice,
    band_bps: u32,
    limit: u128,
) -> Result<u128, Skip> {
    let fee_kept = bps_less(fee_bps)?;
    let lhs = [
        wide(reserve_in),
        wide(fee_kept),
        wide(bps_less(slippage_bps)?),
        wide(BPS),
        wide(price.p_out),
        pow10(price.in_decimals)?,
    ]
    .into_iter()
    .try_fold(wide(reserve_out), mul)?;
    let per_d2 = mul(
        mul(wide(price.p_in), pow10(price.out_decimals)?)?,
        wide(bps_less(band_bps)?),
    )?;
    let base = mul(wide(reserve_in), wide(BPS))?;
    // A right side past 256 bits is past the left side too: the test fails.
    let clears = |x: u128| -> bool {
        wide(fee_kept)
            .checked_mul(wide(x))
            .and_then(|fx| fx.checked_add(base))
            .and_then(|d| d.checked_mul(d))
            .and_then(|d2| d2.checked_mul(per_d2))
            .is_some_and(|rhs| rhs <= lhs)
    };
    if !clears(0) {
        return Ok(0);
    }
    if clears(limit) {
        return Ok(limit);
    }
    // clears(lo) and !clears(hi), always.
    let (mut lo, mut hi) = (0u128, limit);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if clears(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(lo)
}

/// How much more input one signal may put through `sample`'s pool, for vaults
/// whose tightest oracle band is `band_bps`: `min(depth cap, band budget)`
/// less what the signal already holds of the pool.
///
/// - The depth cap is `max_pool_share_bps` of the pool's input reserve, as in
///   [`size_trade`].
/// - The band budget is [`band_budget`] on the reserves exactly as read,
///   against the band less `fanout_margin_bps`.
/// - `committed` is the input the signal already holds of the pool: every
///   vault's allocation or authorization, whichever is larger.
///
/// Input that is allocated or signed but has not landed is not in the read
/// reserves yet, and counts once, through `committed`: so slicing a fan-out
/// into several plans, with authorizations in between, never hands out more
/// than one plan would. Input that has landed is in the reserves *and* in
/// `committed`, so it counts twice: after fills land the budget is smaller
/// than it needs to be, never larger. A plan made before any authorization
/// (the relayer's normal order) is exact.
///
/// Exits share the budget like entries: a vault leaving a position is held to
/// the same pool depth and the same band, so a scaled exit sells only part of
/// what the leader asked for, the signal counts as used for that vault, and
/// the rest of its position stays until the leader sends another close.
pub fn pool_budget(
    sample: &SizedTrade,
    committed: u128,
    band_bps: u32,
    cfg: &SizingConfig,
) -> Result<u128, Skip> {
    let depth_cap = mul_div(sample.reserve_in, u128::from(cfg.max_pool_share_bps), BPS)?;
    let total = band_budget(
        sample.reserve_in,
        sample.reserve_out,
        sample.fee_bps,
        cfg.slippage_bps,
        &sample.price,
        band_bps.saturating_sub(cfg.fanout_margin_bps),
        depth_cap,
    )?;
    Ok(total.saturating_sub(committed))
}

/// Share `budget` between `desired` amounts: each in full when they fit,
/// otherwise each `desired * budget / sum`, rounded down, so every vault gets
/// the same fraction of what it asked for and the total never exceeds the budget.
pub fn pro_rata(desired: &[u128], budget: u128) -> Result<Vec<u128>, Skip> {
    let sum = desired
        .iter()
        .try_fold(U256::ZERO, |sum, d| add(sum, wide(*d)))?;
    if sum <= wide(budget) {
        return Ok(desired.to_vec());
    }
    desired
        .iter()
        .map(|d| narrow(div(mul(wide(*d), wide(budget))?, sum)?))
        .collect()
}

/// Price a sized trade with `estimate`, the pool's quote for exactly
/// `sized.amount_in`: `min_out` is the quote less the enclave's slippage, and
/// must clear the vault's oracle band, or the vault would refuse the swap.
pub fn price_trade(sized: &SizedTrade, estimate: u128, cfg: &SizingConfig) -> Result<Plan, Skip> {
    // A constant-product pool cannot pay out its whole reserve.
    if estimate >= sized.reserve_out {
        return Err(Skip::InvalidSnapshot("pool quote exceeds its reserve"));
    }
    let min_out = mul_div(estimate, bps_less(cfg.slippage_bps)?, BPS)?;
    if min_out == 0 {
        return Err(Skip::TooSmall);
    }
    let floor = mul_div(sized.fair_out, bps_less(sized.max_slippage_bps)?, BPS)?;
    if min_out < floor {
        return Err(Skip::PoolOutsideOracleBand);
    }

    Ok(Plan {
        pool: sized.pool.clone(),
        token_in: sized.token_in.clone(),
        token_out: sized.token_out.clone(),
        in_idx: sized.in_idx,
        out_idx: sized.out_idx,
        amount_in: sized.amount_in,
        min_out,
        usd_value: sized.usd_value,
    })
}

/// Decide the swap for one vault, quoting the pool with the constant-product
/// formula on the snapshot's reserves: `size_trade` then `price_trade`.
// Pure function of distinct inputs; bundling them would only hide what it reads.
#[allow(clippy::too_many_arguments)]
pub fn plan_trade(
    signal: &Signal,
    record: &SignalRecordSnap,
    vault: &VaultSnapshot,
    pools: &[PoolSnapshot],
    oracle: &OracleSnapshot,
    now: u64,
    used_in: &BTreeMap<String, u128>,
    cfg: &SizingConfig,
    pinned: Option<&Pinned>,
) -> Result<Plan, Skip> {
    let sized = size_trade(
        signal, record, vault, pools, oracle, now, used_in, cfg, pinned,
    )?;
    price_trade(&sized, sized.constant_product_quote()?, cfg)
}

#[cfg(test)]
mod tests {
    use std::panic::{catch_unwind, AssertUnwindSafe};

    use super::*;
    use crate::deployment::tests::{pinned, POOL, USDC, XLM};
    use crate::signal::tests::{entry_json, LEADER};

    const ONE: i128 = 10_000_000;
    const NOW: u64 = 1_795_060_300;
    /// A second pool address, for venues the deployment does not list.
    const OTHER_POOL: &str = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
    /// Reserves of the fixture pool: 1,000,000 USDC / 7,142,857 XLM, the oracle's 0.14.
    const POOL_USDC: u128 = 1_000_000 * ONE as u128;
    const POOL_XLM: u128 = 7_142_857 * ONE as u128;

    fn record() -> SignalRecordSnap {
        SignalRecordSnap {
            leader: LEADER.into(),
            seq: 1,
            ledger: 100,
            timestamp: NOW - 10,
            ciphertext_hash: "00".repeat(32),
        }
    }

    fn vault() -> VaultSnapshot {
        VaultSnapshot {
            vault: "CVAULT".into(),
            paused: false,
            policy: PolicySnap {
                leader: LEADER.into(),
                assets: vec![
                    AssetSnap {
                        token: USDC.into(),
                        symbol: "USDC".into(),
                        decimals: 7,
                    },
                    AssetSnap {
                        token: XLM.into(),
                        symbol: "XLM".into(),
                        decimals: 7,
                    },
                ],
                venues: vec![VenueSnap {
                    pool: POOL.into(),
                    tokens: vec![USDC.into(), XLM.into()],
                }],
                funding_asset: USDC.into(),
                max_trade_bps: 5_000,
                max_trade_usd: 1_000 * ONE,
                max_daily_usd: 3_000 * ONE,
                max_daily_trades: 5,
                max_slippage_bps: 100,
                max_signal_age_secs: 3_600,
                max_oracle_age_secs: 900,
                expires_at: NOW + 86_400,
            },
            balances: BTreeMap::from([(USDC.into(), 2_000 * ONE), (XLM.into(), 0)]),
            recent: vec![],
            signal_used: false,
        }
    }

    fn pools() -> Vec<PoolSnapshot> {
        vec![PoolSnapshot {
            pool: POOL.into(),
            tokens: vec![USDC.into(), XLM.into()],
            reserves: vec![POOL_USDC, POOL_XLM],
            fee_bps: 30,
        }]
    }

    fn oracle() -> OracleSnapshot {
        OracleSnapshot {
            decimals: 14,
            prices: BTreeMap::from([
                (
                    "USDC".into(),
                    PricePoint {
                        price: 100_000_000_000_000,
                        timestamp: NOW - 60,
                    },
                ),
                (
                    "XLM".into(),
                    PricePoint {
                        price: 14_000_000_000_000,
                        timestamp: NOW - 60,
                    },
                ),
            ]),
        }
    }

    /// Every input of one `plan_trade` call. A test changes the part it is about.
    struct Case {
        signal: Signal,
        record: SignalRecordSnap,
        vault: VaultSnapshot,
        pools: Vec<PoolSnapshot>,
        oracle: OracleSnapshot,
        now: u64,
        used: BTreeMap<String, u128>,
        cfg: SizingConfig,
        pinned: Option<Pinned>,
    }

    impl Case {
        /// An entry for `size_bps` of the quote balance, against the fixtures above.
        fn entry(size_bps: u32) -> Self {
            Self::of(Signal::parse(entry_json(size_bps).as_bytes()).unwrap())
        }

        /// A close of `size_bps` of the XLM position back into USDC, the funding
        /// asset (an exit), from a vault holding 3,000 XLM.
        fn exit(size_bps: u32) -> Self {
            let mut case = Self::of(Signal::parse(close_json(size_bps).as_bytes()).unwrap());
            case.vault.balances.insert(XLM.into(), 3_000 * ONE);
            case
        }

        fn of(signal: Signal) -> Self {
            Self {
                signal,
                record: record(),
                vault: vault(),
                pools: pools(),
                oracle: oracle(),
                now: NOW,
                used: BTreeMap::new(),
                cfg: SizingConfig::default(),
                pinned: None,
            }
        }

        fn plan(&self) -> Result<Plan, Skip> {
            plan_trade(
                &self.signal,
                &self.record,
                &self.vault,
                &self.pools,
                &self.oracle,
                self.now,
                &self.used,
                &self.cfg,
                self.pinned.as_ref(),
            )
        }

        fn set_price(&mut self, symbol: &str, price: i128) {
            self.oracle.prices.get_mut(symbol).unwrap().price = price;
        }
    }

    fn close_json(size_bps: u32) -> String {
        format!(
            r#"{{"v":1,"kind":"close","leader":"{LEADER}","base":"XLM","quote":"USDC","size_bps":{size_bps},"entry_ref":"{}","salt":"{}","ts":1795060600}}"#,
            "cd".repeat(32),
            "ef".repeat(32)
        )
    }

    fn plan(
        signal_json: &str,
        v: &VaultSnapshot,
        p: &[PoolSnapshot],
        o: &OracleSnapshot,
    ) -> Result<Plan, Skip> {
        let signal = Signal::parse(signal_json.as_bytes()).unwrap();
        plan_trade(
            &signal,
            &record(),
            v,
            p,
            o,
            NOW,
            &BTreeMap::new(),
            &SizingConfig::default(),
            None,
        )
    }

    #[test]
    fn sizes_an_entry_from_the_quote_balance() {
        let p = plan(&entry_json(2_500), &vault(), &pools(), &oracle()).unwrap();
        assert_eq!(p.amount_in, (500 * ONE) as u128); // 25% of 2,000 USDC
        assert_eq!((p.in_idx, p.out_idx), (0, 1));
        assert_eq!(p.usd_value, (500 * ONE) as u128);
        let estimate = constant_product_out(p.amount_in, POOL_USDC, POOL_XLM, 30).unwrap();
        assert_eq!(p.min_out, estimate * 9_950 / 10_000);
    }

    #[test]
    fn caps_by_balance_share_usd_and_daily_volume() {
        // 100% requested, 50% share cap -> 1,000 USDC, also the USD cap.
        assert_eq!(
            plan(&entry_json(10_000), &vault(), &pools(), &oracle())
                .unwrap()
                .amount_in,
            (1_000 * ONE) as u128
        );

        let mut v = vault();
        v.recent = vec![TradeMark {
            timestamp: NOW - 100,
            usd: 2_800 * ONE,
        }];
        assert_eq!(
            plan(&entry_json(10_000), &v, &pools(), &oracle())
                .unwrap()
                .amount_in,
            (200 * ONE) as u128
        );

        v.recent = vec![TradeMark {
            timestamp: NOW - 100,
            usd: 3_000 * ONE,
        }];
        assert_eq!(
            plan(&entry_json(10_000), &v, &pools(), &oracle()),
            Err(Skip::DailyVolumeLimit)
        );

        // Trades older than a day no longer count.
        v.recent = vec![TradeMark {
            timestamp: NOW - 86_400,
            usd: 3_000 * ONE,
        }];
        assert!(plan(&entry_json(10_000), &v, &pools(), &oracle()).is_ok());
    }

    #[test]
    fn respects_the_daily_trade_count() {
        let mut v = vault();
        v.recent = (0..5)
            .map(|i| TradeMark {
                timestamp: NOW - 10 - i,
                usd: ONE,
            })
            .collect();
        assert_eq!(
            plan(&entry_json(100), &v, &pools(), &oracle()),
            Err(Skip::DailyTradeLimit)
        );
    }

    #[test]
    fn caps_total_size_per_signal_by_pool_depth() {
        let mut case = Case::entry(10_000);
        case.vault.balances.insert(USDC.into(), 1_000_000 * ONE);
        case.vault.policy.max_trade_usd = 1_000_000 * ONE;
        case.vault.policy.max_daily_usd = 1_000_000 * ONE;
        // Price impact of 5,000 USDC plus fee and slippage is ~1.3%: widen the
        // oracle band so this test isolates the depth cap.
        case.vault.policy.max_slippage_bps = 300;
        // For the same reason switch the deviation guard off: the fixture keeps the
        // reserves at the oracle price although 15,000 USDC already went in, which
        // the guard would read as a pool that started 3% away from it.
        case.cfg.max_pool_deviation_bps = 10_000;

        // 2% of the 1,000,000 USDC reserve = 20,000 USDC, minus 15,000 already used.
        case.used = BTreeMap::from([(POOL.to_string(), (15_000 * ONE) as u128)]);
        assert_eq!(case.plan().unwrap().amount_in, (5_000 * ONE) as u128);

        case.used = BTreeMap::from([(POOL.to_string(), (20_000 * ONE) as u128)]);
        assert_eq!(case.plan(), Err(Skip::PoolDepthExhausted));
    }

    #[test]
    fn skips_when_the_pool_is_far_from_the_oracle() {
        // Testnet reality: pool at 0.56 USDC/XLM while the oracle says 0.14.
        let mut case = Case::entry(2_500);
        case.pools[0].reserves = vec![(20_657 * ONE) as u128, (36_646 * ONE) as u128];
        // The enclave's own limit is checked first and refuses the pool for every vault.
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
        // Without it, the vault's oracle band still does.
        case.cfg.max_pool_deviation_bps = u32::MAX;
        assert_eq!(case.plan(), Err(Skip::PoolOutsideOracleBand));
    }

    #[test]
    fn refuses_a_pool_off_the_oracle_even_inside_the_vault_band() {
        // 2% fewer XLM in the pool than the oracle price implies, and a vault that
        // accepts 5%: the band alone would let this trade through.
        let mut case = Case::entry(2_500);
        case.vault.policy.max_slippage_bps = 500;
        case.pools[0].reserves = vec![POOL_USDC, POOL_XLM * 98 / 100];
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
        case.cfg.max_pool_deviation_bps = 300;
        assert!(case.plan().is_ok());

        // A pool that is 2% too generous is refused as well: it is just as wrong.
        let mut case = Case::entry(2_500);
        case.pools[0].reserves = vec![POOL_USDC, POOL_XLM * 102 / 100];
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
    }

    #[test]
    fn trades_through_a_pool_within_the_deviation_limit() {
        // 0.5% off, in the direction that costs the vault: inside the enclave's
        // 1% limit. A 1% band has no room for that plus fee and slippage...
        let mut case = Case::entry(2_500);
        case.pools[0].reserves = vec![POOL_USDC, POOL_XLM * 995 / 1_000];
        assert_eq!(case.plan(), Err(Skip::PoolOutsideOracleBand));
        // ...and a 5% band has.
        case.vault.policy.max_slippage_bps = 500;
        assert_eq!(case.plan().unwrap().amount_in, (500 * ONE) as u128);

        // Exactly 1% from the oracle's value of the reserve is still inside the
        // limit; one stroop further is not.
        let fair = fair_output(POOL_USDC, 100_000_000_000_000, 14_000_000_000_000, 7, 7).unwrap();
        case.pools[0].reserves = vec![POOL_USDC, fair - fair / 100];
        assert!(case.plan().is_ok());
        case.pools[0].reserves = vec![POOL_USDC, fair - fair / 100 - 1];
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
    }

    #[test]
    fn the_signals_own_flow_does_not_count_as_deviation() {
        // The pool started at the oracle price. Vaults authorized earlier for this
        // signal then sold 10,000 USDC into it (1% of its depth), which moved its
        // price by 2%.
        let flow = (10_000 * ONE) as u128;
        let bought = constant_product_out(flow, POOL_USDC, POOL_XLM, 30).unwrap();
        let mut case = Case::entry(2_500);
        case.vault.policy.max_slippage_bps = 500;
        case.pools[0].reserves = vec![POOL_USDC + flow, POOL_XLM - bought];

        // Seen without that flow on record, the pool is 2% off and refused.
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
        // With it on record, the pool the signal found was fair, so the next vault trades.
        case.used = BTreeMap::from([(POOL.to_string(), flow)]);
        assert_eq!(case.plan().unwrap().amount_in, (500 * ONE) as u128);

        // The same record does not excuse a pool that was off to begin with.
        case.pools[0].reserves = vec![POOL_USDC + flow, (POOL_XLM - bought) * 98 / 100];
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));
    }

    #[test]
    fn plans_an_exit_from_the_base_balance() {
        let p = Case::exit(10_000).plan().unwrap();
        assert_eq!((p.in_idx, p.out_idx), (1, 0));
        assert_eq!((p.token_in.as_str(), p.token_out.as_str()), (XLM, USDC));
        // The whole 3,000 XLM = 420 USD, past the 50% share cap.
        assert_eq!(p.amount_in, (3_000 * ONE) as u128);
        assert_eq!(p.usd_value, (420 * ONE) as u128);
        // A partial close sells what the leader asked for.
        assert_eq!(
            Case::exit(2_500).plan().unwrap().amount_in,
            (750 * ONE) as u128
        );
    }

    /// A full exit of 10,000 XLM (1,400 USD: above the 1,000 USD trade cap and
    /// the 50% share cap) from a vault whose daily count and volume are used up.
    fn exit_past_every_entry_cap() -> Case {
        let mut case = Case::exit(10_000);
        case.vault.balances.insert(XLM.into(), 10_000 * ONE);
        case.vault.recent = (0..5)
            .map(|i| TradeMark {
                timestamp: NOW - 10 - i,
                usd: 600 * ONE,
            })
            .collect();
        case
    }

    #[test]
    fn an_exit_sells_the_whole_position_past_every_entry_cap() {
        let case = exit_past_every_entry_cap();
        let p = case.plan().unwrap();
        assert_eq!(p.amount_in, (10_000 * ONE) as u128);
        assert_eq!(p.usd_value, (1_400 * ONE) as u128);

        // The same limits stop an entry.
        let mut entry = Case::entry(10_000);
        entry.vault.recent = case.vault.recent.clone();
        assert_eq!(entry.plan(), Err(Skip::DailyTradeLimit));
        entry.vault.recent.truncate(4);
        entry
            .vault
            .recent
            .iter_mut()
            .for_each(|m| m.usd = 750 * ONE);
        assert_eq!(entry.plan(), Err(Skip::DailyVolumeLimit));
    }

    #[test]
    fn an_exit_is_still_capped_by_pool_depth() {
        // 2% of the pool's 7,142,857 XLM reserve, whatever the vault holds.
        let mut case = Case::exit(10_000);
        case.vault.balances.insert(XLM.into(), 1_000_000 * ONE);
        // Room in the vault's band for the 2% price impact.
        case.vault.policy.max_slippage_bps = 500;
        assert_eq!(case.plan().unwrap().amount_in, POOL_XLM * 200 / 10_000);
        case.used = BTreeMap::from([(POOL.to_string(), POOL_XLM * 200 / 10_000)]);
        assert_eq!(case.plan(), Err(Skip::PoolDepthExhausted));
    }

    #[test]
    fn an_exit_still_skips_a_deviated_pool_a_price_below_the_band_or_a_dust_trade() {
        // 2% fewer USDC in the pool than the oracle implies: off by more than the
        // enclave allows.
        let mut case = exit_past_every_entry_cap();
        case.pools[0].reserves = vec![POOL_USDC * 98 / 100, POOL_XLM];
        assert_eq!(case.plan(), Err(Skip::PoolDeviatesFromOracle));

        // 0.5% off: inside the enclave's limit, but with the 0.3% fee and 0.5%
        // slippage the fill is below the vault's 1% band.
        let mut case = exit_past_every_entry_cap();
        case.pools[0].reserves = vec![POOL_USDC * 995 / 1_000, POOL_XLM];
        assert_eq!(case.plan(), Err(Skip::PoolOutsideOracleBand));

        // Below the minimum trade size.
        let mut case = Case::exit(10_000);
        case.vault.balances.insert(XLM.into(), 5 * ONE);
        assert_eq!(case.plan(), Err(Skip::TooSmall));

        // And every vault-state reason still applies.
        let mut case = Case::exit(10_000);
        case.vault.signal_used = true;
        assert_eq!(case.plan(), Err(Skip::SignalUsed));
        let mut case = Case::exit(10_000);
        case.vault.paused = true;
        assert_eq!(case.plan(), Err(Skip::Paused));
        let mut case = Case::exit(10_000);
        case.vault.policy.max_signal_age_secs = 30;
        assert_eq!(case.plan(), Err(Skip::SignalTooOld));
    }

    #[test]
    fn exit_or_entry_follows_the_funding_asset_not_the_signal_kind() {
        // Funded in XLM: buying XLM is the exit, selling it for USDC an entry.
        let mut close = Case::exit(10_000);
        close.vault.policy.funding_asset = XLM.into();
        assert_eq!(close.plan().unwrap().amount_in, (1_500 * ONE) as u128);

        let mut entry = Case::entry(10_000);
        entry.vault.policy.funding_asset = XLM.into();
        entry.vault.policy.max_slippage_bps = 250;
        entry.vault.recent = vec![
            TradeMark {
                timestamp: NOW - 10,
                usd: ONE,
            };
            5
        ];
        assert_eq!(entry.plan().unwrap().amount_in, (2_000 * ONE) as u128);
    }

    #[test]
    fn skips_vaults_that_cannot_or_should_not_trade() {
        let s = entry_json(2_500);
        let mut v = vault();
        v.paused = true;
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::Paused));

        let mut v = vault();
        v.policy.expires_at = NOW;
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::Expired));

        let mut v = vault();
        v.policy.leader = "GOTHER".into();
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::WrongLeader));

        let mut v = vault();
        v.signal_used = true;
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::SignalUsed));

        let mut v = vault();
        v.policy.max_signal_age_secs = 30;
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::SignalTooOld));

        let mut v = vault();
        v.balances.insert(USDC.into(), 0);
        assert_eq!(plan(&s, &v, &pools(), &oracle()), Err(Skip::NothingToSell));

        // The policy trades USDC against something else, not the signal's XLM.
        let mut v = vault();
        v.policy.assets[1].symbol = "BTC".into();
        assert_eq!(
            plan(&s, &v, &pools(), &oracle()),
            Err(Skip::AssetNotInPolicy("XLM".into()))
        );

        assert_eq!(plan(&s, &vault(), &[], &oracle()), Err(Skip::NoVenue));

        let mut p = pools();
        p[0].tokens.reverse();
        assert_eq!(plan(&s, &vault(), &p, &oracle()), Err(Skip::VenueMismatch));

        let mut o = oracle();
        o.prices.get_mut("XLM").unwrap().timestamp = NOW - 900;
        assert_eq!(
            plan(&s, &vault(), &pools(), &o),
            Err(Skip::OracleStale("XLM".into()))
        );

        let mut o = oracle();
        o.prices.remove("XLM");
        assert_eq!(
            plan(&s, &vault(), &pools(), &o),
            Err(Skip::OracleUnavailable("XLM".into()))
        );

        let mut v = vault();
        v.balances.insert(USDC.into(), ONE / 2);
        assert_eq!(
            plan(&entry_json(10_000), &v, &pools(), &oracle()),
            Err(Skip::TooSmall)
        );
    }

    #[test]
    fn usd_conversions_match_the_vault_and_never_overshoot() {
        assert_eq!(
            usd_value((100 * ONE) as u128, 14_000_000_000_000, 7, 14).unwrap(),
            (14 * ONE) as u128
        );
        for usd in [1u128, 7, 10_000_000, 123_456_789, 10_000_000_000] {
            let a = amount_for_usd(usd, 13_680_133_896_323, 7, 14).unwrap();
            assert!(usd_value(a, 13_680_133_896_323, 7, 14).unwrap() <= usd);
            assert!(usd_value(a + 1, 13_680_133_896_323, 7, 14).unwrap() > usd || a == 0);
        }
        assert_eq!(
            fair_output(
                (100 * ONE) as u128,
                100_000_000_000_000,
                14_000_000_000_000,
                7,
                7
            )
            .unwrap(),
            7_142_857_142
        );
    }

    #[test]
    fn constant_product_matches_a_live_aquarius_quote() {
        // Testnet pool CAYBMZYJ…: estimate_swap(1 -> 0, 10 XLM) returned 69,267,878.
        let out =
            constant_product_out(100_000_000, 26_160_532_488_582, 18_175_441_355_403, 30).unwrap();
        assert!(out.abs_diff(69_267_878) <= 2, "{out}");
    }

    // --- Pinned deployment ---

    #[test]
    fn a_pinned_deployment_accepts_its_own_assets_and_pool() {
        let mut case = Case::entry(2_500);
        let unpinned = case.plan().unwrap();
        case.pinned = Some(pinned(30));
        assert_eq!(case.plan().unwrap(), unpinned);
    }

    #[test]
    fn a_pinned_deployment_refuses_another_token_or_decimals_for_a_ticker() {
        let pin = Some(pinned(30));

        // A different token traded under the supported ticker.
        let mut case = Case::entry(2_500);
        case.pinned = pin.clone();
        case.vault.policy.assets[0].token = OTHER_POOL.into();
        case.vault.policy.funding_asset = OTHER_POOL.into();
        assert_eq!(case.plan(), Err(Skip::UnsupportedAsset("USDC".into())));

        // The right token with decimals of the caller's choosing.
        let mut case = Case::entry(2_500);
        case.pinned = pin.clone();
        case.vault.policy.assets[1].decimals = 6;
        assert_eq!(case.plan(), Err(Skip::UnsupportedAsset("XLM".into())));

        // A ticker the deployment does not list at all.
        let mut case = Case::entry(2_500);
        case.pinned = pin;
        case.pinned.as_mut().unwrap().assets.remove("XLM");
        assert_eq!(case.plan(), Err(Skip::UnsupportedAsset("XLM".into())));
    }

    #[test]
    fn a_pinned_deployment_ignores_pools_it_does_not_list() {
        let other_venue = VenueSnap {
            pool: OTHER_POOL.into(),
            tokens: vec![USDC.into(), XLM.into()],
        };
        let other_pool = PoolSnapshot {
            pool: OTHER_POOL.into(),
            tokens: vec![USDC.into(), XLM.into()],
            reserves: vec![POOL_USDC * 10, POOL_XLM * 10],
            fee_bps: 30,
        };

        // An unlisted pool is the vault's only venue: nothing to trade through.
        let mut case = Case::entry(2_500);
        case.pinned = Some(pinned(30));
        case.vault.policy.venues = vec![other_venue.clone()];
        case.pools = vec![other_pool.clone()];
        assert_eq!(case.plan(), Err(Skip::NoVenue));

        // Next to the supported pool it is passed over, though it is deeper.
        case.vault.policy.venues = vec![other_venue, case.vault.policy.venues[0].clone()];
        case.vault.policy.venues[1].pool = POOL.into();
        case.pools = vec![other_pool, pools().remove(0)];
        assert_eq!(case.plan().unwrap().pool, POOL);
        case.pinned = None;
        assert_eq!(case.plan().unwrap().pool, OTHER_POOL);

        // A policy that lists the supported pool with another token order.
        let mut case = Case::entry(2_500);
        case.pinned = Some(pinned(30));
        case.vault.policy.venues[0].tokens.reverse();
        assert_eq!(case.plan(), Err(Skip::NoVenue));
    }

    #[test]
    fn a_pinned_deployment_refuses_pool_state_with_another_order_or_fee() {
        let mut case = Case::entry(2_500);
        case.pinned = Some(pinned(30));
        case.pools[0].fee_bps = 0;
        assert!(matches!(case.plan(), Err(Skip::InvalidSnapshot(_))));

        let mut case = Case::entry(2_500);
        case.pinned = Some(pinned(30));
        case.pools[0].tokens.reverse();
        assert!(matches!(case.plan(), Err(Skip::InvalidSnapshot(_))));
    }

    // --- Hostile snapshots: a request must never crash the service ---

    /// One way to corrupt a `Case` before sizing it.
    type Corruption = fn(&mut Case);

    #[test]
    fn the_snapshot_that_crashed_the_enclave_is_refused() {
        // A request that once crashed the service: sell-asset decimals 300 and a price of 10^38.
        let mut case = Case::entry(2_500);
        case.vault.policy.assets[0].decimals = 300;
        case.set_price("USDC", 10i128.pow(38));
        assert!(matches!(case.plan(), Err(Skip::InvalidSnapshot(_))));
    }

    #[test]
    fn refuses_snapshots_outside_the_vaults_own_bounds() {
        let invalid: Vec<(&str, Corruption)> = vec![
            ("one asset", |c| c.vault.policy.assets.truncate(1)),
            ("nine assets", |c| {
                let asset = c.vault.policy.assets[0].clone();
                c.vault.policy.assets.resize(9, asset)
            }),
            ("19 decimals", |c| c.vault.policy.assets[1].decimals = 19),
            ("no venues", |c| c.vault.policy.venues.clear()),
            ("nine venues", |c| {
                let venue = c.vault.policy.venues[0].clone();
                c.vault.policy.venues.resize(9, venue)
            }),
            ("one-token venue", |c| {
                c.vault.policy.venues[0].tokens.truncate(1)
            }),
            ("five-token venue", |c| {
                c.vault.policy.venues[0].tokens.resize(5, USDC.into())
            }),
            ("share of 0", |c| c.vault.policy.max_trade_bps = 0),
            ("share above 100%", |c| {
                c.vault.policy.max_trade_bps = 10_001
            }),
            ("band of 0", |c| c.vault.policy.max_slippage_bps = 0),
            ("band above 5%", |c| c.vault.policy.max_slippage_bps = 501),
            ("funding asset outside the assets", |c| {
                c.vault.policy.funding_asset = OTHER_POOL.into()
            }),
            ("no daily trades", |c| c.vault.policy.max_daily_trades = 0),
            ("51 daily trades", |c| c.vault.policy.max_daily_trades = 51),
            ("no USD cap", |c| c.vault.policy.max_trade_usd = 0),
            ("daily cap below the trade cap", |c| {
                c.vault.policy.max_daily_usd = c.vault.policy.max_trade_usd - 1
            }),
            ("51 recent trades", |c| {
                c.vault.recent = vec![
                    TradeMark {
                        timestamp: 0,
                        usd: 1
                    };
                    51
                ]
            }),
            ("negative recent trade", |c| {
                c.vault.recent = vec![TradeMark {
                    timestamp: NOW,
                    usd: -1,
                }]
            }),
            ("19 oracle decimals", |c| c.oracle.decimals = 19),
            ("nine pools", |c| {
                let pool = c.pools[0].clone();
                c.pools.resize(9, pool)
            }),
            ("fee of 100%", |c| c.pools[0].fee_bps = 10_000),
            ("reserves shorter than tokens", |c| {
                c.pools[0].reserves.truncate(1)
            }),
            ("five-token pool", |c| {
                c.pools[0].tokens.resize(5, USDC.into());
                c.pools[0].reserves.resize(5, 1)
            }),
        ];
        for (name, corrupt) in invalid {
            let mut case = Case::entry(2_500);
            corrupt(&mut case);
            assert!(
                matches!(case.plan(), Err(Skip::InvalidSnapshot(_))),
                "{name}: {:?}",
                case.plan()
            );
        }
    }

    /// A plan is only ever sized inside the vault's balance, and an entry also
    /// inside its USD cap.
    fn assert_plan_is_sane(case: &Case, plan: &Plan, name: &str) {
        let balance = case
            .vault
            .balances
            .get(&plan.token_in)
            .copied()
            .unwrap_or(0);
        assert!(plan.amount_in > 0 && plan.min_out > 0, "{name}");
        assert!(plan.amount_in <= balance.max(0) as u128, "{name}");
        if plan.token_out != case.vault.policy.funding_asset {
            assert!(
                plan.usd_value <= case.vault.policy.max_trade_usd as u128,
                "{name}"
            );
        }
    }

    /// Run `case` and fail the test if sizing panics or returns a senseless plan.
    fn assert_no_panic(case: &Case, name: &str) {
        let outcome = catch_unwind(AssertUnwindSafe(|| case.plan()));
        match outcome {
            Ok(Ok(plan)) => assert_plan_is_sane(case, &plan, name),
            Ok(Err(_)) => {}
            Err(_) => panic!("plan_trade panicked on: {name}"),
        }
    }

    #[test]
    fn hostile_values_never_panic() {
        let hostile: Vec<(&str, Corruption)> = vec![
            ("sell decimals u32::MAX", |c| {
                c.vault.policy.assets[0].decimals = u32::MAX
            }),
            ("buy decimals u32::MAX", |c| {
                c.vault.policy.assets[1].decimals = u32::MAX
            }),
            ("oracle decimals u32::MAX", |c| c.oracle.decimals = u32::MAX),
            ("sell price i128::MAX", |c| c.set_price("USDC", i128::MAX)),
            ("buy price i128::MAX", |c| c.set_price("XLM", i128::MAX)),
            ("both prices i128::MAX", |c| {
                c.set_price("USDC", i128::MAX);
                c.set_price("XLM", i128::MAX)
            }),
            ("price i128::MIN", |c| c.set_price("USDC", i128::MIN)),
            ("buy price of 1", |c| c.set_price("XLM", 1)),
            ("reserves u128::MAX", |c| {
                c.pools[0].reserves = vec![u128::MAX, u128::MAX]
            }),
            ("input reserve u128::MAX, output 1", |c| {
                c.pools[0].reserves = vec![u128::MAX, 1]
            }),
            ("input reserve 1, output u128::MAX", |c| {
                c.pools[0].reserves = vec![1, u128::MAX]
            }),
            ("empty pool", |c| c.pools[0].reserves = vec![0, 0]),
            ("fee 10001", |c| c.pools[0].fee_bps = 10_001),
            ("fee u32::MAX", |c| c.pools[0].fee_bps = u32::MAX),
            ("slippage 20000", |c| {
                c.vault.policy.max_slippage_bps = 20_000
            }),
            ("enclave slippage 20000", |c| c.cfg.slippage_bps = 20_000),
            ("enclave pool share u32::MAX", |c| {
                c.cfg.max_pool_share_bps = u32::MAX
            }),
            ("enclave deviation limit u32::MAX", |c| {
                c.cfg.max_pool_deviation_bps = u32::MAX
            }),
            ("now u64::MAX, timestamps 0", |c| {
                c.now = u64::MAX;
                c.record.timestamp = 0;
                c.oracle.prices.values_mut().for_each(|p| p.timestamp = 0)
            }),
            ("ages that overflow the staleness margin", |c| {
                c.now = u64::MAX - 1;
                c.vault.policy.expires_at = u64::MAX;
                c.vault.policy.max_signal_age_secs = u64::MAX;
                c.vault.policy.max_oracle_age_secs = u64::MAX;
                c.record.timestamp = 0;
                c.oracle.prices.values_mut().for_each(|p| p.timestamp = 0)
            }),
            ("negative recent usd", |c| {
                c.vault.recent = vec![TradeMark {
                    timestamp: NOW,
                    usd: i128::MIN,
                }]
            }),
            ("recent usd that sums past i128", |c| {
                c.vault.policy.max_daily_usd = i128::MAX;
                c.vault.recent = vec![
                    TradeMark {
                        timestamp: NOW,
                        usd: i128::MAX
                    };
                    2
                ]
            }),
            ("recent timestamps u64::MAX", |c| {
                c.vault.recent = vec![TradeMark {
                    timestamp: u64::MAX,
                    usd: 1,
                }]
            }),
            ("huge max_trade_usd", |c| {
                c.vault.policy.max_trade_usd = i128::MAX;
                c.vault.policy.max_daily_usd = i128::MAX
            }),
            ("balance i128::MAX", |c| {
                c.vault.balances.insert(USDC.into(), i128::MAX);
            }),
            ("balance i128::MIN", |c| {
                c.vault.balances.insert(USDC.into(), i128::MIN);
            }),
            ("max_trade_bps u32::MAX", |c| {
                c.vault.policy.max_trade_bps = u32::MAX
            }),
            ("max_daily_trades u32::MAX", |c| {
                c.vault.policy.max_daily_trades = u32::MAX
            }),
            ("pool without reserves", |c| c.pools[0].reserves.clear()),
            ("pool usage u128::MAX", |c| {
                c.used.insert(POOL.into(), u128::MAX);
            }),
            ("everything at its largest", |c| {
                c.vault
                    .policy
                    .assets
                    .iter_mut()
                    .for_each(|a| a.decimals = 18);
                c.oracle.decimals = 18;
                c.set_price("USDC", i128::MAX);
                c.set_price("XLM", i128::MAX);
                c.pools[0].reserves = vec![u128::MAX, u128::MAX];
                c.vault.balances.insert(USDC.into(), i128::MAX);
                c.vault.policy.max_trade_bps = 10_000;
                c.vault.policy.max_trade_usd = i128::MAX;
                c.vault.policy.max_daily_usd = i128::MAX
            }),
            ("everything at its smallest", |c| {
                c.vault
                    .policy
                    .assets
                    .iter_mut()
                    .for_each(|a| a.decimals = 0);
                c.oracle.decimals = 0;
                c.set_price("USDC", 1);
                c.set_price("XLM", 1);
                c.pools[0].reserves = vec![1, 1];
                c.vault.balances.insert(USDC.into(), 1);
                c.vault.policy.max_trade_usd = 1;
                c.vault.policy.max_daily_usd = 1;
                c.cfg.min_trade_usd = 0
            }),
        ];
        for (name, corrupt) in hostile {
            for size_bps in [1, 2_500, 10_000] {
                for mut case in [Case::entry(size_bps), Case::exit(size_bps)] {
                    corrupt(&mut case);
                    assert_no_panic(&case, name);
                }
            }
        }
    }

    /// Small deterministic generator, so a failure names a seed that reproduces it.
    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            self.0 >> 33
        }

        fn pick<T: Copy>(&mut self, edges: &[T]) -> T {
            edges[self.next() as usize % edges.len()]
        }
    }

    #[test]
    fn edge_value_combinations_never_panic() {
        // Every field that feeds the arithmetic, drawn from its edges, a few at a
        // time: validation lets many of these through, and the checked math has to
        // hold on its own.
        const DECIMALS: [u32; 6] = [0, 1, 7, 18, 19, u32::MAX];
        const PRICES: [i128; 7] = [
            i128::MIN,
            0,
            1,
            14_000_000_000_000,
            100_000_000_000_000,
            10i128.pow(38),
            i128::MAX,
        ];
        const AMOUNTS: [u128; 6] = [0, 1, 20_000_000_000, POOL_USDC, u128::MAX / 2, u128::MAX];
        const USD: [i128; 6] = [i128::MIN, 0, 1, 10_000_000_000, i128::MAX / 2, i128::MAX];
        const BPS_EDGES: [u32; 7] = [0, 1, 100, 1_000, 10_000, 10_001, u32::MAX];
        const TIMES: [u64; 5] = [0, 1, NOW - 60, NOW, u64::MAX];

        for seed in 0..20_000u64 {
            let mut rng = Lcg(seed);
            let size_bps = rng.pick(&[1, 2_500, 10_000]);
            let mut case = if rng.next().is_multiple_of(2) {
                Case::entry(size_bps)
            } else {
                Case::exit(size_bps)
            };
            for _ in 0..rng.pick(&[1usize, 2, 4, 8]) {
                match rng.next() % 20 {
                    0 => case.vault.policy.assets[0].decimals = rng.pick(&DECIMALS),
                    1 => case.vault.policy.assets[1].decimals = rng.pick(&DECIMALS),
                    2 => case.oracle.decimals = rng.pick(&DECIMALS),
                    3 => case.set_price("USDC", rng.pick(&PRICES)),
                    4 => case.set_price("XLM", rng.pick(&PRICES)),
                    5 => case.pools[0].reserves[0] = rng.pick(&AMOUNTS),
                    6 => case.pools[0].reserves[1] = rng.pick(&AMOUNTS),
                    7 => case.pools[0].fee_bps = rng.pick(&BPS_EDGES),
                    8 => {
                        let balance = rng.pick(&USD);
                        let token = if rng.next().is_multiple_of(2) {
                            USDC
                        } else {
                            XLM
                        };
                        case.vault.balances.insert(token.into(), balance);
                    }
                    9 => case.vault.policy.max_trade_usd = rng.pick(&USD),
                    10 => case.vault.policy.max_daily_usd = rng.pick(&USD),
                    11 => case.vault.policy.max_trade_bps = rng.pick(&BPS_EDGES),
                    12 => case.vault.policy.max_slippage_bps = rng.pick(&BPS_EDGES),
                    13 => case.cfg.slippage_bps = rng.pick(&BPS_EDGES),
                    14 => case.cfg.max_pool_share_bps = rng.pick(&BPS_EDGES),
                    15 => case.cfg.max_pool_deviation_bps = rng.pick(&BPS_EDGES),
                    16 => {
                        let used = rng.pick(&AMOUNTS);
                        case.used.insert(POOL.into(), used);
                    }
                    17 => case.now = rng.pick(&TIMES),
                    18 => case.record.timestamp = rng.pick(&TIMES),
                    _ => {
                        case.vault.recent = vec![TradeMark {
                            timestamp: rng.pick(&TIMES),
                            usd: rng.pick(&USD),
                        }]
                    }
                }
            }
            assert_no_panic(&case, &format!("seed {seed}"));
        }
    }

    // --- Fan-out budget ---

    /// One unit of input is worth one unit of output, at any decimals.
    const PAR: FairPrice = FairPrice {
        p_in: 1,
        p_out: 1,
        in_decimals: 0,
        out_decimals: 0,
        oracle_decimals: 0,
    };

    #[test]
    fn band_budget_matches_a_hand_checked_constant_product_example() {
        // No fee, no slippage, reserves 1,000,000 / 1,000,000 at the oracle's
        // 1:1, a 1.99% band: the last unit must still buy 0.9801 = 0.99^2.
        // marginal(X) = R^2 / (R + X)^2 >= 0.99^2  <=>  R + X <= R / 0.99,
        // so X <= 1,000,000 / 99 = 10,101.01: the budget is 10,101.
        let r = 1_000_000;
        assert_eq!(band_budget(r, r, 0, 0, &PAR, 199, u128::MAX), Ok(10_101));
        // The search is capped by the limit it is given (the depth cap).
        assert_eq!(band_budget(r, r, 0, 0, &PAR, 199, 5_000), Ok(5_000));
        // With no band at all, the first unit already sits on the floor.
        assert_eq!(band_budget(r, r, 0, 0, &PAR, 0, u128::MAX), Ok(0));
        // A 1% fee and 0.5% slippage leave the pool's own price (98.5% of the
        // oracle's) outside a 1% band before anything trades.
        assert_eq!(band_budget(r, r, 100, 50, &PAR, 100, u128::MAX), Ok(0));
    }

    /// The baseline's shallow Testnet pool: 9,500 USDC against 80,000 XLM, at
    /// the oracle's 0.11875 USDC per XLM.
    fn baseline_trade() -> SizedTrade {
        SizedTrade {
            pool: POOL.into(),
            token_in: USDC.into(),
            token_out: XLM.into(),
            in_idx: 0,
            out_idx: 1,
            amount_in: (10 * ONE) as u128,
            usd_value: (10 * ONE) as u128,
            fair_out: 0,
            max_slippage_bps: 500,
            reserve_in: 9_500 * ONE as u128,
            reserve_out: 80_000 * ONE as u128,
            fee_bps: 100,
            price: FairPrice {
                p_in: 100_000_000_000_000,
                p_out: 11_875_000_000_000,
                in_decimals: 7,
                out_decimals: 7,
                oracle_decimals: 14,
            },
        }
    }

    #[test]
    fn on_the_baseline_pool_the_band_binds_before_the_depth_cap() {
        // 1% fee, 0.5% slippage, a 5% band less the 0.5% margin: the last unit
        // must buy 95.5% of fair, so (1 + 0.99 X / R)^2 <= 0.99 * 0.995 / 0.955,
        // X <= R * (1.0156111 - 1) / 0.99 = 1.5769% of R = 149.80 USDC.
        let t = baseline_trade();
        let cfg = SizingConfig::default();
        let band = band_budget(
            t.reserve_in,
            t.reserve_out,
            100,
            50,
            &t.price,
            450,
            u128::MAX,
        )
        .unwrap();
        assert_eq!(band, 1_498_037_784);
        let depth_cap = t.reserve_in * 200 / 10_000; // 190 USDC
        assert!(band < depth_cap);
        assert_eq!(pool_budget(&t, 0, 500, &cfg), Ok(band));
        // What the signal already holds comes off it.
        assert_eq!(
            pool_budget(&t, 1_000_000_000, 500, &cfg),
            Ok(band - 1_000_000_000)
        );
        assert_eq!(pool_budget(&t, band + 1, 500, &cfg), Ok(0));
        // The tightest band decides: a 2.5% band leaves 2% - fee - slippage.
        assert!(pool_budget(&t, 0, 250, &cfg).unwrap() < band / 2);

        // The same pool 20 times deeper, with no fee: the band allows far more
        // than 2% of the reserve, so the depth cap binds.
        let mut deep = t.clone();
        deep.reserve_in *= 20;
        deep.reserve_out *= 20;
        deep.fee_bps = 0;
        assert_eq!(
            pool_budget(&deep, 0, 500, &cfg),
            Ok(deep.reserve_in * 200 / 10_000)
        );

        // The exit direction is held to the same band: about the same share
        // of the XLM reserve.
        let exit = band_budget(
            t.reserve_out,
            t.reserve_in,
            100,
            50,
            &FairPrice {
                p_in: t.price.p_out,
                p_out: t.price.p_in,
                ..t.price.clone()
            },
            450,
            u128::MAX,
        )
        .unwrap();
        assert_eq!(exit / ONE as u128, 1_261);
    }

    #[test]
    fn signed_input_counts_once_until_it_lands_and_then_errs_small() {
        // 100 USDC of this signal is signed but has not landed: the pool reads
        // as it was, and the 100 comes off the band budget exactly once.
        let t = baseline_trade();
        let cfg = SizingConfig::default();
        let band = pool_budget(&t, 0, 500, &cfg).unwrap();
        let flow = (100 * ONE) as u128;
        let unlanded = pool_budget(&t, flow, 500, &cfg).unwrap();
        assert_eq!(unlanded, band - flow);

        // Once it lands, it is in the reserves (the price moved) and still in
        // what the signal holds: counted twice, so the budget only shrinks.
        let bought = constant_product_out(flow, t.reserve_in, t.reserve_out, 100).unwrap();
        let mut landed = t.clone();
        landed.reserve_in += flow;
        landed.reserve_out -= bought;
        let after = pool_budget(&landed, flow, 500, &cfg).unwrap();
        assert!(after < unlanded, "{after} >= {unlanded}");
    }

    #[test]
    fn pro_rata_gives_everyone_the_same_fraction() {
        assert_eq!(pro_rata(&[100, 200, 300], 1_000), Ok(vec![100, 200, 300]));
        assert_eq!(pro_rata(&[100, 200, 300], 600), Ok(vec![100, 200, 300]));
        assert_eq!(pro_rata(&[100, 200, 300], 300), Ok(vec![50, 100, 150]));
        // Rounded down: never more than the budget in total.
        assert_eq!(pro_rata(&[100, 200, 300], 100), Ok(vec![16, 33, 50]));
        assert_eq!(pro_rata(&[], 100), Ok(vec![]));
        assert_eq!(pro_rata(&[5, 5], 0), Ok(vec![0, 0]));
        let huge = pro_rata(&[u128::MAX, u128::MAX], u128::MAX).unwrap();
        assert_eq!(huge, vec![u128::MAX / 2, u128::MAX / 2]);
    }

    #[test]
    fn the_budget_math_never_panics() {
        const AMOUNTS: [u128; 6] = [0, 1, 20_000_000_000, POOL_USDC, u128::MAX / 2, u128::MAX];
        const BPS_EDGES: [u32; 6] = [0, 1, 100, 10_000, 10_001, u32::MAX];
        const DECIMALS: [u32; 5] = [0, 7, 18, 77, u32::MAX];
        for seed in 0..20_000u64 {
            let mut rng = Lcg(seed);
            let price = FairPrice {
                p_in: rng.pick(&AMOUNTS),
                p_out: rng.pick(&AMOUNTS),
                in_decimals: rng.pick(&DECIMALS),
                out_decimals: rng.pick(&DECIMALS),
                oracle_decimals: rng.pick(&DECIMALS),
            };
            let (r_in, r_out, limit) = (rng.pick(&AMOUNTS), rng.pick(&AMOUNTS), rng.pick(&AMOUNTS));
            let (fee, slippage, band) = (
                rng.pick(&BPS_EDGES),
                rng.pick(&BPS_EDGES),
                rng.pick(&BPS_EDGES),
            );
            let outcome = catch_unwind(AssertUnwindSafe(|| {
                band_budget(r_in, r_out, fee, slippage, &price, band, limit)
            }));
            match outcome {
                Ok(Ok(budget)) => assert!(budget <= limit, "seed {seed}"),
                Ok(Err(_)) => {}
                Err(_) => panic!("band_budget panicked, seed {seed}"),
            }
            let desired = [rng.pick(&AMOUNTS), rng.pick(&AMOUNTS), rng.pick(&AMOUNTS)];
            let budget = rng.pick(&AMOUNTS);
            let shares = catch_unwind(|| pro_rata(&desired, budget))
                .unwrap_or_else(|_| panic!("pro_rata panicked, seed {seed}"))
                .unwrap();
            let total = shares.iter().fold(U256::ZERO, |t, s| t + U256::from(*s));
            let asked = desired.iter().fold(U256::ZERO, |t, s| t + U256::from(*s));
            assert!(
                total <= U256::from(budget).max(asked).min(asked),
                "seed {seed}"
            );
            assert!(
                shares.iter().zip(desired).all(|(s, d)| *s <= d),
                "seed {seed}"
            );
        }
    }

    #[test]
    fn the_math_fails_closed_without_validation() {
        // No power of ten from 10^78 fits 256 bits; before, 10^300 wrapped to zero.
        assert!(pow10(77).is_ok());
        assert_eq!(pow10(78), Err(Skip::Math));
        assert_eq!(pow10(300), Err(Skip::Math));

        assert_eq!(usd_value(1, 1, 300, 14), Err(Skip::Math));
        assert_eq!(usd_value(1, 1, u32::MAX, 1), Err(Skip::Math));
        assert_eq!(usd_value(u128::MAX, u128::MAX, 7, 14), Err(Skip::Math));
        assert_eq!(
            amount_for_usd(5_000_000_000, 10u128.pow(38), 300, 14),
            Err(Skip::Math)
        );
        assert_eq!(fair_output(1, 1, 1, 300, 7), Err(Skip::Math));
        assert_eq!(fair_output(1, 1, 1, 7, 300), Err(Skip::Math));

        // Zero divisors.
        assert_eq!(mul_div(1, 1, 0), Err(Skip::Math));
        assert_eq!(amount_for_usd(1, 0, 7, 14), Err(Skip::Math));
        assert_eq!(fair_output(1, 1, 0, 7, 7), Err(Skip::Math));
        assert_eq!(constant_product_out(0, 0, 1, 30), Err(Skip::Math));

        // Subtractions that used to wrap.
        assert_eq!(bps_less(10_001), Err(Skip::Math));
        assert_eq!(constant_product_out(1, 1, 1, 10_001), Err(Skip::Math));
        assert_eq!(age_with_margin(u64::MAX, 0), Err(Skip::Math));
    }
}
