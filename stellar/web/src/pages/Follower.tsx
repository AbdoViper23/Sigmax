import { MAX_SLIPPAGE_BPS, policyToScVal, type AssetConfig, type Policy, type VaultCheck, type VaultState } from "@sigmax/stellar-client";
import { Address, nativeToScVal, scValToNative, StrKey } from "@stellar/stellar-sdk";
import { useCallback, useEffect, useRef, useState } from "react";

import { chain, deployment, fmt, loadList, parseAmount, plainAmount, saveList, symbolFor, USD } from "../env";
import { Addr, Card, Field, Notice, Pill, Row, TxLink, WalletBar } from "../ui";
import type { Wallet } from "../wallet";

const vaultsKey = (owner: string) => `sigmax.vaults.${owner}`;

const DAY = 86_400;
const BPS = 10_000;
/** "Renew" moves the delegation's end to this many days from now. */
const RENEW_DAYS = 30;
/** Warn when the delegation ends within this many days. */
const EXPIRY_WARNING_DAYS = 7;
/** Most trades per 24 hours a vault accepts (`MAX_DAILY_TRADES` in `sigmax-types`; the client does not export it). */
const MAX_DAILY_TRADES = 50;

/**
 * The oracle band is the most a vault can lose on one copied trade if the pool price is pushed
 * against it, so the default is tight. Testnet needs more room: the demo pool charges 1% and
 * drifts from the oracle between alignments (docs/stellar/decisions.md, D10 and D11).
 */
const DEFAULT_BAND_PCT = deployment.network === "testnet" ? "5" : "1";
const MAX_BAND_PCT = MAX_SLIPPAGE_BPS / 100;

const nowSecs = () => Math.floor(Date.now() / 1000);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const addrKind = (a: string) => (a.startsWith("C") ? "contract" : "account");

/** What the follower edits. Strings, so a bad entry is reported instead of coerced. */
interface PolicyForm {
  leader: string;
  /** Token (C...) of the funding asset. */
  fundingAsset: string;
  maxTradePct: string;
  maxTradeUsd: string;
  maxDailyUsd: string;
  maxDailyTrades: string;
  bandPct: string;
  /** Delegation length in days from now. Empty when editing keeps the current end date. */
  days: string;
}
type FormErrors = Partial<Record<keyof PolicyForm, string>>;

/** Every asset of the deployment, as a vault policy lists it. */
function deploymentAssets(): AssetConfig[] {
  return Object.entries(deployment.assets).map(([symbol, a]) => ({ token: a.token, symbol, decimals: a.decimals }));
}

function defaultPolicyForm(): PolicyForm {
  return {
    leader: "",
    fundingAsset: deployment.assets.USDC?.token ?? deploymentAssets()[0]!.token,
    maxTradePct: "100",
    maxTradeUsd: "50",
    maxDailyUsd: "500",
    maxDailyTrades: "10",
    bandPct: DEFAULT_BAND_PCT,
    days: "30",
  };
}

function formFromPolicy(p: Policy): PolicyForm {
  return {
    leader: p.leader,
    fundingAsset: p.fundingAsset,
    maxTradePct: String(p.maxTradeBps / 100),
    maxTradeUsd: plainAmount(p.maxTradeUsd),
    maxDailyUsd: plainAmount(p.maxDailyUsd),
    maxDailyTrades: String(p.maxDailyTrades),
    bandPct: String(p.maxSlippageBps / 100),
    days: "",
  };
}

const PCT = /^\d+(\.\d{1,2})?$/;
const PCT_FORMAT = "Enter a percentage with at most two decimals, for example 1 or 0.5.";
/** Percent text to basis points; NaN unless it has at most two decimals (nothing is rounded away). */
const pctToBps = (s: string) => (PCT.test(s.trim()) ? Math.round(Number(s.trim()) * 100) : NaN);

function tryAmount(s: string): bigint | null {
  try {
    return parseAmount(s);
  } catch {
    return null;
  }
}

/**
 * The same bounds `validate_policy` in the vault enforces, as messages per field. `base` is the
 * policy being edited; without it the form creates a vault.
 */
function policyErrors(f: PolicyForm, assets: AssetConfig[], base?: Policy): FormErrors {
  const e: FormErrors = {};
  if (!StrKey.isValidEd25519PublicKey(f.leader.trim())) e.leader = "Enter the leader's G... account.";
  if (!assets.some((a) => a.token === f.fundingAsset)) e.fundingAsset = "Choose one of the vault's assets.";
  const tradeBps = pctToBps(f.maxTradePct);
  if (Number.isNaN(tradeBps)) e.maxTradePct = PCT_FORMAT;
  else if (!(tradeBps >= 1 && tradeBps <= BPS)) e.maxTradePct = "Enter a share from 0.01 to 100.";
  const tradeUsd = tryAmount(f.maxTradeUsd);
  if (tradeUsd === null || tradeUsd <= 0n) e.maxTradeUsd = "Enter a USD amount above 0, at most 7 decimals.";
  const dailyUsd = tryAmount(f.maxDailyUsd);
  if (dailyUsd === null || dailyUsd <= 0n) e.maxDailyUsd = "Enter a USD amount above 0, at most 7 decimals.";
  else if (tradeUsd !== null && dailyUsd < tradeUsd) e.maxDailyUsd = "Must be at least the per-trade limit.";
  const trades = /^\d+$/.test(f.maxDailyTrades.trim()) ? Number(f.maxDailyTrades.trim()) : NaN;
  if (!(trades >= 1 && trades <= MAX_DAILY_TRADES)) e.maxDailyTrades = `Enter a whole number from 1 to ${MAX_DAILY_TRADES}.`;
  const bandBps = pctToBps(f.bandPct);
  if (Number.isNaN(bandBps)) e.bandPct = PCT_FORMAT;
  else if (!(bandBps >= 1 && bandBps <= MAX_SLIPPAGE_BPS)) {
    e.bandPct = `Enter a band from 0.01% to ${MAX_BAND_PCT}%. Vaults refuse a wider band.`;
  }
  const days = f.days.trim();
  if (days === "") {
    if (!base) e.days = "Enter how many days the enclave may trade this vault.";
    else if (base.expiresAt <= BigInt(nowSecs())) e.days = "The delegation has ended: enter a new length in days.";
  } else if (!/^\d+$/.test(days) || Number(days) < 1) {
    e.days = "Enter a whole number of days, at least 1.";
  }
  return e;
}

/**
 * The policy the form describes. When editing, the vault's assets, venues and age limits carry
 * over unchanged, and an empty length keeps the current end date.
 */
function buildPolicy(f: PolicyForm, base?: Policy): Policy {
  const assets = base?.assets ?? deploymentAssets();
  const first = Object.values(policyErrors(f, assets, base))[0];
  if (first) throw new Error(first);
  return {
    leader: f.leader.trim(),
    assets,
    venues: base?.venues ?? deployment.venues.map((v) => ({ pool: v.pool, tokens: v.tokens })),
    fundingAsset: f.fundingAsset,
    maxTradeBps: pctToBps(f.maxTradePct),
    maxTradeUsd: parseAmount(f.maxTradeUsd),
    maxDailyUsd: parseAmount(f.maxDailyUsd),
    maxDailyTrades: Number(f.maxDailyTrades.trim()),
    maxSlippageBps: pctToBps(f.bandPct),
    maxSignalAgeSecs: base?.maxSignalAgeSecs ?? 3_600n,
    maxOracleAgeSecs: base?.maxOracleAgeSecs ?? 900n,
    expiresAt: f.days.trim() === "" && base ? base.expiresAt : BigInt(nowSecs() + Number(f.days.trim()) * DAY),
  };
}

/** The policy fields, shared by "Create a vault" and "Edit limits". */
function PolicyFields({
  form,
  setForm,
  errors,
  assets,
  disabled,
  base,
}: {
  form: PolicyForm;
  setForm: (f: PolicyForm) => void;
  errors: FormErrors;
  assets: AssetConfig[];
  disabled: boolean;
  base?: Policy;
}) {
  const set = (k: keyof PolicyForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const input = (k: keyof PolicyForm, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input value={form[k]} onChange={set(k)} disabled={disabled} aria-invalid={errors[k] ? true : undefined} {...props} />
  );
  const funding = assets.find((a) => a.token === form.fundingAsset)?.symbol ?? "the funding asset";
  return (
    <div className="form">
      <Field label="Leader to follow" hint="The leader's G... account." error={errors.leader}>
        {input("leader", { placeholder: "G..." })}
      </Field>
      <Field
        label="Funding asset"
        hint={`The asset you fund the vault with. A swap back into ${funding} is an exit: the per-trade and daily caps below do not limit it, so a close can leave a position in full. Exits still need a fresh signal from your leader, the oracle band and the allowlisted pool.`}
        error={errors.fundingAsset}
      >
        <select value={form.fundingAsset} onChange={set("fundingAsset")} disabled={disabled}>
          {assets.map((a) => (
            <option key={a.token} value={a.token}>
              {a.symbol}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Max per trade, % of balance" hint="Entries only." error={errors.maxTradePct}>
        {input("maxTradePct", { inputMode: "decimal" })}
      </Field>
      <Field label="Max per trade, USD" hint="Entries only." error={errors.maxTradeUsd}>
        {input("maxTradeUsd", { inputMode: "decimal" })}
      </Field>
      <Field label="Max per 24 hours, USD" hint="Entries only." error={errors.maxDailyUsd}>
        {input("maxDailyUsd", { inputMode: "decimal" })}
      </Field>
      <Field label="Max trades per 24 hours" hint="Entries only." error={errors.maxDailyTrades}>
        {input("maxDailyTrades", { inputMode: "numeric" })}
      </Field>
      <Field
        label="Oracle band, %"
        hint={`How far below the Reflector price a trade may fill, pool fee included. It is also the most you can lose on each copied trade, entries and exits alike, if the price is manipulated, so keep it small. At most ${MAX_BAND_PCT}%.${deployment.network === "testnet" ? " The Testnet demo pool charges 1%." : ""}`}
        error={errors.bandPct}
      >
        {input("bandPct", { inputMode: "decimal" })}
      </Field>
      <Field
        label="Delegation length, days from now"
        hint={
          base
            ? `Leave empty to keep the current end date (${new Date(Number(base.expiresAt) * 1000).toLocaleString()}).`
            : "After this the enclave can no longer trade the vault until you renew."
        }
        error={errors.days}
      >
        {input("days", { inputMode: "numeric", placeholder: base ? "keep current" : undefined })}
      </Field>
    </div>
  );
}

/** What the page shows for a vault. `state` is null when its policy could not be decoded (an older vault). */
interface VaultView {
  vault: string;
  owner: string;
  paused: boolean;
  balances: Record<string, bigint>;
  state: VaultState | null;
  readError?: string;
}

/**
 * Read a vault. When the full state does not decode (for example a vault of an older contract
 * version), fall back to its owner, pause flag and balances of the deployment's assets, so the
 * owner can still withdraw and pause.
 */
async function loadVault(vault: string): Promise<VaultView> {
  try {
    const state = await chain.vaultState(vault);
    return { vault, owner: state.owner, paused: state.paused, balances: state.balances, state };
  } catch (e) {
    const [owner, paused] = await Promise.all([chain.read(vault, "owner"), chain.read(vault, "paused")]).catch(() => {
      throw e;
    });
    const assets = deploymentAssets();
    const balances = await Promise.all(assets.map((a) => chain.tokenBalance(a.token, vault).catch(() => null)));
    return {
      vault,
      owner: scValToNative(owner) as string,
      paused: scValToNative(paused) as boolean,
      balances: Object.fromEntries(assets.flatMap((a, i) => (balances[i] === null ? [] : [[a.token, balances[i]!]]))),
      state: null,
      readError: message(e),
    };
  }
}

const policyKey = (s: VaultState | null) =>
  s ? `${s.vault}:${JSON.stringify(s.policy, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v))}` : "";

export function Follower({ wallet }: { wallet: Wallet }) {
  const owner = wallet.address;
  const [vaults, setVaults] = useState<string[]>(() => (owner ? loadList(vaultsKey(owner)) : []));
  const [selected, setSelected] = useState<string | null>(vaults[0] ?? null);
  const [view, setView] = useState<VaultView | null>(null);
  /** Result of `chain.verifyVault` for the vault shown; null while it runs. */
  const [check, setCheck] = useState<VaultCheck | null>(null);
  /** The proposed owner; null when none, undefined when the vault cannot say (an older vault). */
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState(defaultPolicyForm);
  const [createTried, setCreateTried] = useState(false);
  const [editForm, setEditForm] = useState<PolicyForm | null>(null);
  const [newOwner, setNewOwner] = useState("");
  const [openAddr, setOpenAddr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [amount, setAmount] = useState("10");
  const [asset, setAsset] = useState("USDC");
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  useEffect(() => {
    if (!owner) return;
    const list = loadList<string>(vaultsKey(owner));
    setVaults(list);
    setSelected((s) => s ?? list[0] ?? null);
  }, [owner]);

  const refresh = useCallback(async () => {
    const vault = selected;
    if (!vault) return;
    try {
      const v = await loadVault(vault);
      if (selectedRef.current !== vault) return;
      setView(v);
      setLoadError(null);
      const [c, p] = await Promise.all([
        v.state
          ? chain.verifyVault(v.state).catch((e: unknown): VaultCheck => ({ ok: false, reason: `could not check it: ${message(e)}` }))
          : Promise.resolve<VaultCheck>({ ok: false, reason: "its policy could not be read" }),
        chain.pendingOwner(vault).catch(() => undefined),
      ]);
      if (selectedRef.current !== vault) return;
      setCheck(c);
      setPending(p);
    } catch (e) {
      if (selectedRef.current !== vault) return;
      setView(null);
      setLoadError(`Could not read vault ${vault}: ${message(e)}`);
    }
  }, [selected]);

  // A new selection starts from nothing, so no action ever targets one vault with another's state.
  useEffect(() => {
    setView(null);
    setCheck(null);
    setPending(undefined);
    setLoadError(null);
    setNewOwner("");
    void refresh();
  }, [refresh]);

  const state = view?.state ?? null;
  const editKey = policyKey(state);
  useEffect(() => {
    setEditForm(state ? formFromPolicy(state.policy) : null);
    // Reset only when the vault or its stored policy changes, not on every balance refresh.
  }, [editKey]);

  const remember = (vault: string) => {
    const next = [vault, ...vaults.filter((v) => v !== vault)];
    setVaults(next);
    if (owner) saveList(vaultsKey(owner), next);
    setSelected(vault);
  };

  async function run(label: string, f: () => Promise<{ hash: string }>) {
    setBusy(label);
    setError(null);
    try {
      const r = await f();
      setLastTx(r.hash);
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  async function scan() {
    if (!owner) return;
    setBusy("Looking for your vaults…");
    try {
      const all = await chain.vaults();
      const mine: string[] = [];
      for (const v of all) {
        const o = scValToNative(await chain.read(v, "owner")) as string;
        if (o === owner) mine.push(v);
      }
      setVaults(mine);
      saveList(vaultsKey(owner), mine);
      setSelected(mine[0] ?? null);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  const openError = openAddr.trim() && !StrKey.isValidContract(openAddr.trim()) ? "Enter a vault's C... address." : undefined;
  const openVault = () => {
    const a = openAddr.trim();
    if (!StrKey.isValidContract(a)) return;
    setOpenAddr("");
    remember(a);
  };

  const createAssets = deploymentAssets();
  const createErrors = policyErrors(form, createAssets);
  const create = () => {
    setCreateTried(true);
    if (Object.keys(createErrors).length > 0) return;
    void run("Creating your vault…", async () => {
      const policy = buildPolicy(form);
      const r = await chain.invoke(owner!, wallet.signer, deployment.contracts.vaultFactory, "create_vault", [
        new Address(owner!).toScVal(),
        policyToScVal(policy),
      ]);
      remember(scValToNative(r.returnValue!) as string);
      return r;
    });
  };
  // Before the first attempt, only flag fields the user has filled in.
  const shownCreateErrors: FormErrors = Object.fromEntries(
    Object.entries(createErrors).filter(([k]) => createTried || form[k as keyof PolicyForm].trim() !== ""),
  );

  const isOwner = !!owner && !!view && view.owner === owner;
  const isPendingOwner = !!owner && !!pending && pending === owner;
  const canDeposit = !!view?.state && check?.ok === true;

  const token = () => deployment.assets[asset]!.token;
  const deposit = () =>
    run("Depositing…", () =>
      chain.invoke(owner!, wallet.signer, selected!, "deposit", [
        new Address(owner!).toScVal(),
        new Address(token()).toScVal(),
        nativeToScVal(parseAmount(amount), { type: "i128" }),
      ]),
    );
  const withdraw = () =>
    run("Withdrawing…", () =>
      chain.invoke(owner!, wallet.signer, selected!, "withdraw", [
        new Address(token()).toScVal(),
        nativeToScVal(parseAmount(amount), { type: "i128" }),
        new Address(owner!).toScVal(),
      ]),
    );
  const togglePause = () => run(view?.paused ? "Resuming…" : "Pausing…", () => chain.invoke(owner!, wallet.signer, selected!, view?.paused ? "unpause" : "pause"));

  const renew = () =>
    run("Renewing the delegation…", () =>
      chain.setPolicy(owner!, wallet.signer, selected!, { ...state!.policy, expiresAt: BigInt(nowSecs() + RENEW_DAYS * DAY) }),
    );

  const editErrors = state && editForm ? policyErrors(editForm, state.policy.assets, state.policy) : {};
  const saveLimits = () => {
    if (!state || !editForm || Object.keys(editErrors).length > 0) return;
    void run("Saving your limits…", () => chain.setPolicy(owner!, wallet.signer, selected!, buildPolicy(editForm, state.policy)));
  };

  const newOwnerTrim = newOwner.trim();
  const newOwnerError = !newOwnerTrim
    ? undefined
    : !StrKey.isValidEd25519PublicKey(newOwnerTrim)
      ? "Enter the new owner's G... account."
      : newOwnerTrim === view?.owner
        ? "That account already owns this vault."
        : undefined;
  const propose = () => {
    if (!newOwnerTrim || newOwnerError) return;
    void run("Proposing a new owner…", async () => {
      const r = await chain.proposeOwner(owner!, wallet.signer, selected!, newOwnerTrim);
      setNewOwner("");
      return r;
    });
  };
  const cancelHandover = () => run("Cancelling the handover…", () => chain.cancelOwner(owner!, wallet.signer, selected!));
  const accept = () =>
    run("Accepting ownership…", async () => {
      const r = await chain.acceptOwner(owner!, wallet.signer, selected!);
      remember(selected!);
      return r;
    });

  const secsLeft = state ? Number(state.policy.expiresAt) - nowSecs() : 0;
  const expired = !!state && secsLeft <= 0;
  const endsSoon = !!state && !expired && secsLeft < EXPIRY_WARNING_DAYS * DAY;
  const statusPill = !view ? null : view.paused ? (
    <Pill tone="warn">paused</Pill>
  ) : !state ? (
    <Pill tone="warn">limited view</Pill>
  ) : expired ? (
    <Pill tone="bad">expired</Pill>
  ) : (
    <Pill tone="ok">copying</Pill>
  );
  const ownerOnly = isOwner ? undefined : "Only the vault owner can do this.";

  return (
    <div className="grid">
      <WalletBar address={wallet.address} error={wallet.error} connect={wallet.connect} />

      <Card title="Your vaults" aside={owner && <button className="btn btn-small" onClick={scan} disabled={!!busy}>Find on-chain</button>}>
        {vaults.length === 0 ? (
          <p className="muted">No vault yet. Create one below.</p>
        ) : (
          <div className="chips">
            {vaults.map((v) => (
              <button key={v} className={v === selected ? "chip chip-on" : "chip"} onClick={() => setSelected(v)}>
                {v.slice(0, 8)}…
              </button>
            ))}
          </div>
        )}
        <Field label="Open a vault by address" hint="For example a vault you were proposed as the new owner of." error={openError}>
          <div className="inline-form">
            <input value={openAddr} onChange={(e) => setOpenAddr(e.target.value)} placeholder="C..." aria-invalid={openError ? true : undefined} />
            <button className="btn" onClick={openVault} disabled={!openAddr.trim() || !!openError}>
              Open
            </button>
          </div>
        </Field>
      </Card>

      {loadError && <Notice tone="bad">{loadError}</Notice>}

      {view && (
        <Card title="Vault" aside={statusPill}>
          {check === null && view.state && <p className="muted small">Checking the vault&apos;s code and registries…</p>}
          {check?.ok === true && (
            <p className="small">
              <Pill tone="ok">verified</Pill> Official vault code and registries.
            </p>
          )}
          {check?.ok === false && view.state && (
            <Notice tone="bad">
              <b>Do not deposit into this vault.</b> It failed verification: {check.reason}. Deposits are disabled. The owner can
              still withdraw and pause.
            </Notice>
          )}
          {!view.state && (
            <Notice tone="warn">
              This app could not read the vault&apos;s policy ({view.readError}). It may be a vault of an older contract version.
              The owner can still withdraw and pause.
            </Notice>
          )}
          {expired && (
            <Notice tone="bad">
              <b>Expired: the enclave can no longer trade this vault.</b> Renew the delegation or set a new length under Edit
              limits to start copying again.
            </Notice>
          )}
          {endsSoon && (
            <Notice tone="warn">
              The delegation ends in {Math.max(1, Math.ceil(secsLeft / DAY))} day{Math.ceil(secsLeft / DAY) > 1 ? "s" : ""}. Renew it
              to keep copying.
            </Notice>
          )}
          <Row k="Address">
            <Addr value={view.vault} />
          </Row>
          <Row k="Owner">
            <Addr value={view.owner} kind={addrKind(view.owner)} />
          </Row>
          {state && (
            <Row k="Follows">
              <Addr value={state.policy.leader} kind="account" />
            </Row>
          )}
          {state && <Row k="Funding asset">{symbolFor(state.policy.fundingAsset)}</Row>}
          {Object.entries(view.balances).map(([t, b]) => (
            <Row key={t} k={`${symbolFor(t)} balance`}>
              {fmt(b)}
            </Row>
          ))}
          {state && (
            <>
              <Row k="Per trade (entries)">
                up to {state.policy.maxTradeBps / 100}% of balance and ${fmt(state.policy.maxTradeUsd, 2)}
              </Row>
              <Row k="Per 24 hours (entries)">
                {state.policy.maxDailyTrades} trades, ${fmt(state.policy.maxDailyUsd, 2)}
              </Row>
              <Row k="Oracle band">{state.policy.maxSlippageBps / 100}% below the Reflector price</Row>
              <Row k={expired ? "Delegation ended" : "Delegation ends"}>{new Date(Number(state.policy.expiresAt) * 1000).toLocaleString()}</Row>
              <Row k="Trades in last 24h">
                {state.recent.length} (${fmt(state.recent.reduce((a, m) => a + m.usd, 0n), 2)})
              </Row>
            </>
          )}
          <div className="actions">
            <select value={asset} onChange={(e) => setAsset(e.target.value)}>
              {Object.keys(deployment.assets).map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            <input value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="amount" />
            <button
              className="btn"
              onClick={deposit}
              disabled={!!busy || !isOwner || !canDeposit}
              title={!isOwner ? "Only the vault owner can deposit here: only the owner can withdraw." : canDeposit ? undefined : "Deposits open once the vault passes verification."}
            >
              Deposit
            </button>
            <button className="btn" onClick={withdraw} disabled={!!busy || !isOwner} title={ownerOnly}>
              Withdraw
            </button>
            <button className="btn" onClick={togglePause} disabled={!!busy || !isOwner} title={ownerOnly}>
              {view.paused ? "Resume" : "Pause"}
            </button>
          </div>
          {state && (
            <div className="btn-row">
              <button
                className="btn"
                onClick={renew}
                disabled={!!busy || !isOwner || secsLeft >= RENEW_DAYS * DAY}
                title={ownerOnly ?? (secsLeft >= RENEW_DAYS * DAY ? `The delegation already runs ${RENEW_DAYS} days or more.` : undefined)}
              >
                Renew: {RENEW_DAYS} days from now
              </button>
            </div>
          )}
          <p className="muted small">
            Only you can withdraw, change limits or pause. The enclave can only authorize a swap that fits these limits, on the
            allowlisted Aquarius pool. Test USDC: Circle&apos;s faucet (faucet.circle.com), Stellar Testnet.
          </p>
        </Card>
      )}

      {state && editForm && (
        <Card title="Edit limits">
          <PolicyFields form={editForm} setForm={setEditForm} errors={editErrors} assets={state.policy.assets} disabled={!!busy || !isOwner} base={state.policy} />
          <button className="btn btn-primary" onClick={saveLimits} disabled={!!busy || !isOwner || Object.keys(editErrors).length > 0}>
            Save limits
          </button>
          <p className="muted small">
            {isOwner
              ? "Saving replaces the whole policy at once. The vault's assets and pool stay as they are."
              : "Only the vault owner can change its limits."}
          </p>
        </Card>
      )}

      {view && (
        <Card title="Ownership" aside={pending ? <Pill tone="warn">handover pending</Pill> : undefined}>
          <Row k="Owner">
            <Addr value={view.owner} kind={addrKind(view.owner)} />
          </Row>
          <Row k="Proposed new owner">
            {pending === undefined ? "could not be read (an older vault version?)" : pending ? <Addr value={pending} kind={addrKind(pending)} /> : "none"}
          </Row>
          {isPendingOwner && (
            <Notice tone="info">
              You are the proposed new owner of this vault. Accepting makes your wallet its owner.
              <div className="btn-row">
                <button className="btn" onClick={accept} disabled={!!busy}>
                  Accept ownership
                </button>
              </div>
            </Notice>
          )}
          {pending !== undefined && (
            <>
              <Field label="Propose a new owner" hint="The new owner's G... account." error={newOwnerError}>
                <div className="inline-form">
                  <input
                    value={newOwner}
                    onChange={(e) => setNewOwner(e.target.value)}
                    placeholder="G..."
                    disabled={!!busy || !isOwner}
                    aria-invalid={newOwnerError ? true : undefined}
                  />
                  <button className="btn" onClick={propose} disabled={!!busy || !isOwner || !newOwnerTrim || !!newOwnerError} title={ownerOnly}>
                    Propose
                  </button>
                </div>
              </Field>
              {pending && (
                <div className="btn-row">
                  <button className="btn" onClick={cancelHandover} disabled={!!busy || !isOwner} title={ownerOnly}>
                    Cancel the proposal
                  </button>
                </div>
              )}
            </>
          )}
          <p className="muted small">
            A handover takes two steps: the owner proposes a new owner, and the new owner accepts from their own wallet. Until then
            the current owner keeps full control (withdraw, pause, limits) and can cancel or replace the proposal.
          </p>
        </Card>
      )}

      <Card title="Create a vault">
        <PolicyFields form={form} setForm={setForm} errors={shownCreateErrors} assets={createAssets} disabled={!!busy} />
        <button className="btn btn-primary" onClick={create} disabled={!owner || !!busy}>
          Create vault
        </button>
        <p className="muted small">
          Assets: {createAssets.map((a) => a.symbol).join(" and ")}. Venue: Aquarius pool <Addr value={deployment.venues[0]!.pool} />.
          Limits are in USD at the Reflector price (1 USD = {USD.toString().length - 1} decimals on-chain).
        </p>
      </Card>

      {busy && <Notice tone="info">{busy}</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      {lastTx && (
        <Notice tone="ok">
          Confirmed: <TxLink hash={lastTx} />
        </Notice>
      )}
    </div>
  );
}
