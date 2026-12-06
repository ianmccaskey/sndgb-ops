/**
 * The server's look: the auto-import pass of src/lib/autoImport.ts and the
 * auto-reconcile pass of src/lib/autoRecon.ts, run by the Neon Function on a
 * schedule (server/index.ts) instead of by an open Ops tab. Nothing here
 * decides what to import or what to verify: it wires THE import
 * (runOrderImport, via runAutoImport) and THE reconcile pass (runAutoRecon)
 * to the app's own SQL actions (server/sql.ts), exactly as ImportRunner.tsx,
 * AutoImport.tsx and AutoRecon.tsx wire them to UI Bakery in the browser.
 *
 * The same per-campaign import lease fences it against every Ops tab and
 * every other invocation, so a tab's pass, the Import button and this run
 * never import one campaign at once.
 *
 * Differences from the browser, all narrowing:
 *  - it never waits for a held lease (another run of the campaign is on it;
 *    the next look picks up what is left);
 *  - it never talks to the ordering app (base44): its settings carry no
 *    base44 keys, and a rail correction — which the reconcile pass pushes
 *    upstream for base44 orders — is refused before anything is written.
 *    A storefront campaign holds only storefront orders (1790101100), whose
 *    rail the pass only reports, so this refuses nothing it would do;
 *  - after a campaign's import WROTE, it reconciles that campaign at once
 *    (as runQuiet does in the browser); every RECONCILE_EVERY_MIN minutes it
 *    also reconciles every storefront campaign, so a hash the chain had not
 *    indexed at import time is verified without anyone opening Ops.
 */
import { runOrderImport, type ImportEnv, type ImportOutcome } from '../src/lib/orderImport';
import { runAutoImport, autoImportLine, type DueRow } from '../src/lib/autoImport';
import { runAutoRecon, type AutoReconDeps, type AutoReconSummary } from '../src/lib/autoRecon';
import { rows } from '../src/lib/rows';
import importUpsertOrder from '../src/actions/orders/importUpsertOrder';
import upsertOrderItem from '../src/actions/orders/upsertOrderItem';
import deleteOrderItemsNotIn from '../src/actions/orders/deleteOrderItemsNotIn';
import importPayments from '../src/actions/orders/importPayments';
import noteStorefrontClaimConflict from '../src/actions/storefront/noteStorefrontClaimConflict';
import syncStorefrontMemberCredit from '../src/actions/storefront/syncStorefrontMemberCredit';
import syncStorefrontRejectedClaims from '../src/actions/storefront/syncStorefrontRejectedClaims';
import releaseCancelledStorefrontClaims from '../src/actions/storefront/releaseCancelledStorefrontClaims';
import recordStorefrontImportDigests from '../src/actions/storefront/recordStorefrontImportDigests';
import cancelStorefrontOrderUnlessMoney from '../src/actions/storefront/cancelStorefrontOrderUnlessMoney';
import syncOrderStatus from '../src/actions/orders/syncOrderStatus';
import recordImportFailure from '../src/actions/orders/recordImportFailure';
import resolveImportFailuresForOrders from '../src/actions/orders/resolveImportFailuresForOrders';
import claimOrderImport from '../src/actions/orders/claimOrderImport';
import renewOrderImport from '../src/actions/orders/renewOrderImport';
import finishOrderImport from '../src/actions/orders/finishOrderImport';
import listStorefrontImportDue from '../src/actions/storefront/listStorefrontImportDue';
import listStorefrontOrders from '../src/actions/storefront/listStorefrontOrders';
import screenStorefrontImport from '../src/actions/storefront/screenStorefrontImport';
import listPendingCryptoPayments from '../src/actions/recon/listPendingCryptoPayments';
import listRailCandidates from '../src/actions/recon/listRailCandidates';
import logAutoReconRun from '../src/actions/recon/logAutoReconRun';
import recordChainVerification from '../src/actions/payments/recordChainVerification';
import repointPendingPaymentNetwork from '../src/actions/payments/repointPendingPaymentNetwork';
import getSettings from '../src/actions/settings/getSettings';
import type { ActionFn, Exec } from './sql';

/** Who the server's audit rows name. */
export const SERVER_ACTOR = 'Ops server';
/** How often the schedule fires (the Neon trigger's cron is every 2 minutes). */
export const SERVER_TRIGGER = 'server, every 2 minutes';
/** The trigger's cadence in minutes (cron every 2 minutes). */
export const SCHEDULE_EVERY_MIN = 2;
/** Every storefront campaign is reconciled once per this many minutes. */
export const RECONCILE_EVERY_MIN = 15;

/** Every action the server runs — the build checks each one compiles. */
export const SERVER_ACTIONS: ActionFn[] = [
  importUpsertOrder, upsertOrderItem, deleteOrderItemsNotIn, importPayments,
  noteStorefrontClaimConflict, syncStorefrontMemberCredit, syncStorefrontRejectedClaims, releaseCancelledStorefrontClaims,
  recordStorefrontImportDigests, cancelStorefrontOrderUnlessMoney, syncOrderStatus,
  recordImportFailure, resolveImportFailuresForOrders, claimOrderImport, renewOrderImport,
  finishOrderImport, listStorefrontImportDue, listStorefrontOrders, screenStorefrontImport,
  listPendingCryptoPayments, listRailCandidates, logAutoReconRun, recordChainVerification,
  repointPendingPaymentNetwork, getSettings,
];

/** The import's actions, as ImportRunner.tsx's envFor('auto-import') hands them over. */
export function serverImportEnv(exec: Exec): ImportEnv {
  const act = (fn: ActionFn) => (p: Record<string, unknown>) => exec(fn, p);
  return {
    actor: `${SERVER_ACTOR} (auto-import)`,
    upsertOrder: act(importUpsertOrder),
    upsertItem: act(upsertOrderItem),
    pruneItems: act(deleteOrderItemsNotIn),
    importPayments: act(importPayments),
    noteClaimConflict: act(noteStorefrontClaimConflict),
    syncMemberCredit: act(syncStorefrontMemberCredit),
    syncRejectedClaims: act(syncStorefrontRejectedClaims),
    releaseCancelled: act(releaseCancelledStorefrontClaims),
    syncStatus: act(syncOrderStatus),
    cancelUnlessMoney: act(cancelStorefrontOrderUnlessMoney),
    recordFailure: act(recordImportFailure),
    autoResolve: act(resolveImportFailuresForOrders),
    claimLease: act(claimOrderImport),
    renewLease: act(renewOrderImport),
    finishRun: act(finishOrderImport),
    recordDigests: act(recordStorefrontImportDigests),
  };
}

/** app_settings as AppContext maps it, minus the ordering app's keys: the server never talks to base44. */
export async function serverSettings(exec: Exec): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const r of rows<{ key: string; value: string | null }>(await exec(getSettings, {}))) {
    if (/^base44_/i.test(r.key)) continue;
    map[r.key] = r.value || '';
  }
  return map;
}

export const RAIL_REFUSED = 'the server does not correct rails or write to the ordering app — open Ops to correct this one';

/** The reconcile pass's deps, as AutoRecon.tsx builds them, with the rail writes refused. */
export function serverReconDeps(exec: Exec, settings: Record<string, string>): AutoReconDeps {
  const refuse = async (): Promise<never> => { throw new Error(RAIL_REFUSED); };
  return {
    settings,
    actor: `${SERVER_ACTOR} (auto-reconcile)`,
    listPending: gb => exec(listPendingCryptoPayments, { group_buy_id: gb }),
    recordVerification: p => exec(recordChainVerification, p),
    repoint: p => exec(repointPendingPaymentNetwork, p),
    listRailCandidates: gb => exec(listRailCandidates, { group_buy_id: gb }),
    rail: { updateRail: refuse, appendNote: refuse },
    logRun: p => exec(logAutoReconRun, p),
  };
}

export type CampaignReport = {
  groupBuyId: number;
  due: number;
  import: string | null;
  needsYou: number;
  reconcile: string | null;
};

export type LookReport = {
  scheduledAt: string | null;
  startedAt: string;
  finishedAt: string;
  campaigns: CampaignReport[];
  error: string | null;
};

export function reconLine(s: AutoReconSummary): string {
  const parts: string[] = [];
  if (s.verified) parts.push(`${s.verified} verified`);
  if (s.repointed) parts.push(`${s.repointed} re-pointed`);
  if (s.mismatch) parts.push(`${s.mismatch} mismatch`);
  if (s.needsYou) parts.push(`${s.needsYou} need you`);
  if (s.skipped) parts.push(`${s.skipped} skipped`);
  if (s.errors) parts.push(`${s.errors} error(s)`);
  if (s.configMissing.length) parts.push(`no key/wallet for ${s.configMissing.join(', ')}`);
  return parts.length ? `${s.pendingSeen} pending: ${parts.join(' · ')}` : `${s.pendingSeen} pending, nothing to do`;
}

/**
 * Whether this occurrence reconciles every storefront campaign: the first
 * occurrence of each quarter hour (UTC). The schedule fires on even minutes,
 * which :15 and :45 are not, so the quarter is matched by its first
 * SCHEDULE_EVERY_MIN-minute slot — :00, :16, :30, :46 on the 2-minute cron.
 */
export function reconcileAllAt(scheduledAt: string | null, now: Date): boolean {
  const at = scheduledAt ? new Date(scheduledAt) : now;
  const t = isNaN(at.getTime()) ? now : at;
  return t.getUTCMinutes() % RECONCILE_EVERY_MIN < SCHEDULE_EVERY_MIN;
}

/**
 * The isolate's memory of the every-campaign reconcile, so a quarter's run
 * that was skipped (the previous look still running) or failed (the
 * campaign list or Settings could not be read) is OWED and made up by the
 * next look, and a look that finds none done for RECONCILE_EVERY_MIN
 * minutes does one. A campaign whose own reconcile failed (it threw, or a
 * lookup errored this run) is tried again at each of the next
 * RECONCILE_RETRIES looks, then left to the next every-campaign pass, so a
 * provider outage costs a few extra lookups, not one every 2 minutes. Lost
 * when Neon evicts the isolate; the quarter-hour slots alone still bring it
 * all back within 15 minutes.
 */
export type FullReconState = {
  lastAt: number | null;
  owed: boolean;
  since: number;
  /** campaign → consecutive failed reconciles still to be retried */
  retry: Map<number, number>;
};

export const RECONCILE_RETRIES = 3;

export function newFullReconState(since: number): FullReconState {
  return { lastAt: null, owed: false, since, retry: new Map() };
}

/** Whether a campaign's reconcile failed this run: it threw, or a lookup or write errored (the server's refused rail writes aside). */
export function reconFailed(s: AutoReconSummary | null): boolean {
  if (!s) return true;
  return s.items.some(i => i.kind === 'error' && !i.message.includes(RAIL_REFUSED));
}

/** Whether this look reconciles every storefront campaign. */
export function fullReconDue(state: FullReconState | undefined, scheduledAt: string | null, now: Date): boolean {
  if (reconcileAllAt(scheduledAt, now)) return true;
  if (!state) return false;
  return state.owed || now.getTime() - (state.lastAt ?? state.since) >= RECONCILE_EVERY_MIN * 60_000;
}

export type LookDeps = {
  exec: Exec;
  /** the isolate's every-campaign reconcile memory (server/index.ts keeps one) */
  fullRecon?: FullReconState;
  /** test seams */
  now?: () => Date;
  log?: (line: string) => void;
  runImport?: typeof runOrderImport;
  runRecon?: typeof runAutoRecon;
};

/**
 * One scheduled look. Imports every storefront campaign with something due
 * (runAutoImport → runOrderImport under the campaign's lease), then
 * reconciles each campaign whose import wrote — and, once each quarter hour,
 * every storefront campaign. Never throws: a failure is reported and the
 * next occurrence looks again.
 */
export async function serverLook(deps: LookDeps, opts: { scheduledAt: string | null }): Promise<LookReport> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const runImport = deps.runImport ?? runOrderImport;
  const runRecon = deps.runRecon ?? runAutoRecon;
  const startedAt = now().toISOString();
  const env = serverImportEnv(deps.exec);
  const report: LookReport = { scheduledAt: opts.scheduledAt, startedAt, finishedAt: startedAt, campaigns: [], error: null };
  const byId = new Map<number, CampaignReport>();
  const entry = (groupBuyId: number, due: number): CampaignReport => {
    let c = byId.get(groupBuyId);
    if (!c) { c = { groupBuyId, due, import: null, needsYou: 0, reconcile: null }; byId.set(groupBuyId, c); report.campaigns.push(c); }
    return c;
  };

  const full = fullReconDue(deps.fullRecon, opts.scheduledAt, now());
  let storefrontCampaigns: number[] = [];
  let listed = false;
  const wrote = new Set<number>();
  try {
    const looks = await runAutoImport({
      listDue: async () => {
        const r = await deps.exec(listStorefrontImportDue, {});
        storefrontCampaigns = rows<DueRow>(r).map(d => Number(d.group_buy_id)).filter(n => Number.isFinite(n));
        listed = true;
        return r;
      },
      listRows: gb => deps.exec(listStorefrontOrders, { group_buy_id: gb }),
      screen: p => deps.exec(screenStorefrontImport, p),
      runImport: (gb, hooks): Promise<ImportOutcome> => runImport(gb, () => env, hooks),
    }, { trigger: SERVER_TRIGGER });
    for (const l of looks) {
      const c = entry(l.groupBuyId, l.due);
      c.import = autoImportLine(l);
      c.needsYou = l.outcome?.needsYou.length ?? 0;
      if (l.outcome?.wrote) wrote.add(l.groupBuyId);
      log(`[auto-import] campaign ${l.groupBuyId}: ${l.due} due — ${c.import}`);
    }
  } catch (e: unknown) {
    report.error = `the look failed: ${e instanceof Error ? e.message : String(e)}`;
    log(`[auto-import] ${report.error}`);
  }

  const retry = deps.fullRecon?.retry;
  // a failed campaign is tried again at the next looks, up to RECONCILE_RETRIES
  // in a row; after that the next every-campaign pass picks it up
  const noteRecon = (gb: number, failed: boolean) => {
    if (!retry) return;
    const n = (retry.get(gb) ?? 0) + 1;
    if (failed && n <= RECONCILE_RETRIES) retry.set(gb, n);
    else retry.delete(gb);
  };
  const reconcile = new Set<number>(wrote);
  if (full) for (const gb of storefrontCampaigns) reconcile.add(gb);
  if (retry) for (const gb of retry.keys()) reconcile.add(gb);
  let settings: Record<string, string> | null = null;
  if (reconcile.size > 0) {
    try {
      settings = await serverSettings(deps.exec);
    } catch (e: unknown) {
      const msg = `couldn't read Settings for the reconcile pass: ${e instanceof Error ? e.message : String(e)}`;
      report.error = report.error ? `${report.error}; ${msg}` : msg;
      log(`[auto-reconcile] ${msg}`);
      for (const gb of reconcile) noteRecon(gb, true);
    }
    if (settings) {
      const reconDeps = serverReconDeps(deps.exec, settings);
      for (const gb of reconcile) {
        const c = byId.get(gb) ?? entry(gb, 0);
        let s: AutoReconSummary | null = null;
        try {
          s = await runRecon(gb, reconDeps);
          c.reconcile = reconLine(s);
        } catch (e: unknown) {
          c.reconcile = `failed: ${e instanceof Error ? e.message : String(e)}`;
        }
        const failed = reconFailed(s);
        noteRecon(gb, failed);
        const again = retry?.has(gb) ? ` — tried again at the next look (${retry.get(gb)}/${RECONCILE_RETRIES})` : '';
        log(`[auto-reconcile] campaign ${gb}${wrote.has(gb) ? ' (after import)' : ''}: ${c.reconcile}${failed ? again : ''}`);
      }
    }
  }
  if (full && deps.fullRecon) {
    // done once every storefront campaign was handed to the pass: the list
    // was read, and Settings too whenever there was a campaign to reconcile
    // (a campaign whose own pass failed is retried through `retry`).
    // Otherwise it is owed to the next look.
    const done = listed && (storefrontCampaigns.length === 0 || settings != null);
    if (done) { deps.fullRecon.lastAt = now().getTime(); deps.fullRecon.owed = false; }
    else deps.fullRecon.owed = true;
  }
  report.finishedAt = now().toISOString();
  return report;
}
