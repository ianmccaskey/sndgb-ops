/**
 * THE order import: one implementation for the Import button (ImportPage →
 * ImportRunnerProvider.startImport) and the auto-import pass (AutoImport →
 * ImportRunnerProvider.runQuiet). Every rule the import keeps lives here
 * once — the storefront is another upstream, a hash is held by ONE order,
 * an order reconciles on the rail its money sits on, rejected claims are
 * released before any payment imports, one platform per campaign (the
 * database refuses the rest) — so the pass can never import differently
 * from the button.
 *
 * A run, in order:
 *  1. claims the campaign's import LEASE (claim_order_import, 1790106200):
 *     two tabs or two operators never import one campaign at once. A held
 *     lease is waited for (the button, up to waitForLeaseMs) or refused;
 *  2. prepare() reads what to import — AFTER the lease is held, so the pass
 *     never imports a read another run's writes have overtaken;
 *  3. releases claims the source rejected, for every row handed in; a
 *     release that fails aborts the run before any order or payment is
 *     touched;
 *  4. releases a cancelled storefront order's PENDING copy of a hash a live
 *     order in this run claims;
 *  5. imports each order (header, items, prune, payments, conflict notes),
 *     then applies each cancellation; the pass's screen() may hold an
 *     order back for a person, and its cancellations go through one call
 *     that cancels only an order holding no money. EVERY write is fenced by
 *     the lease (see fenced());
 *  6. closes open import failures of every order that ran fully clean,
 *     records the source digest of every storefront row that ran clean,
 *     and gives the lease back with what the run did.
 *
 * Pure (no React): the provider passes the actions in `env`, read again at
 * every call so a late-resolving operator name is never frozen into audit
 * rows.
 */
import type { ParsedOrder } from '@/lib/parseOrderImport';
import type { B44Cancellation, ClaimRelease } from '@/lib/mapB44Order';
import { rows } from '@/lib/rows';

export type ImportRowResult = {
  orderNumber: string;
  ok: boolean;
  message: string;
  /** held back for a person by the pass's screen — never written, never a recorded failure */
  held?: boolean;
};

/**
 * The row to show for an order: its LATEST result. An order can collect
 * several in one run (a pre-pass note that stale claims were released, then
 * its import result, or an abort marker) and the last one is the verdict.
 */
export function lastResultFor(results: ImportRowResult[], orderNumber: string): ImportRowResult | undefined {
  for (let i = results.length - 1; i >= 0; i--) if (results[i].orderNumber === orderNumber) return results[i];
  return undefined;
}

export type ImportArgs = {
  orders: ParsedOrder[];
  cancellations: B44Cancellation[];
  /** claims the source has rejected, from EVERY source row (also rows that
   * failed validation and are not in `orders`) — released before any import */
  releases?: ClaimRelease[];
};

/** Something the pass leaves for a person: the order and why, in a sentence. */
export type NeedsYouItem = { orderNumber: string; reason: string };

export type PreparedImport = ImportArgs & {
  /** rows the caller already decided to leave for a person (the pass) */
  held?: NeedsYouItem[];
};

/**
 * Retry wrapper for the import's database calls. A bulk import fires hundreds
 * of rapid sequential queries and UI Bakery's gateway occasionally 502s under
 * the burst ("Failed to request http://.../postgres/query, response
 * status=502") — transient transport failures, not data problems. Retrying is
 * SAFE here because every import-path action is idempotent by design (order
 * and item upserts, NOT-EXISTS-guarded payment inserts, prune, status sync):
 * a request that actually landed before its response was lost re-runs to the
 * same end state. Only transport-shaped errors retry; SQL/data errors fail
 * immediately and surface per-order like before.
 */
const TRANSIENT = /failed to request|response status=5\d\d|network|timeout|econn|socket/i;
export async function withRetry<T>(fn: () => Promise<T>, delays: number[] = [500, 2000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt >= delays.length || !TRANSIENT.test(msg)) throw e;
      await new Promise(r => setTimeout(r, delays[attempt]));
    }
  }
}

/**
 * Compact deterministic fingerprint for bulky raw payloads: two independent
 * 32-bit hashes (djb2 + sdbm) plus the length — ~64 bits of separation, so a
 * changed payload mapping to the same fingerprint is not a realistic event
 * for this UI equality check (unlike a single 32-bit hash).
 */
function hashStr(s: string): string {
  let a = 5381;
  let b = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = ((a << 5) + a + c) | 0;
    b = (c + (b << 6) + (b << 16) - b) | 0;
  }
  return `${a}:${b}:${s.length}`;
}

/**
 * Content key for an import input. The Import page shows per-row results only
 * while its CURRENT parsed input matches the job's key — editing the paste
 * (or re-pulling different data) must not keep showing results from the old
 * payload under the same order numbers. `raw` participates as a hash, not
 * verbatim: it IS persisted by the import (raw_import), so a re-pull that
 * changes only unmapped source fields still needs a fresh run — but the full
 * JSON of every order would make the key needlessly huge.
 */
export function importSourceKey({ groupBuyId, orders, cancellations, releases }: ImportArgs & { groupBuyId: number }): string {
  return JSON.stringify([
    groupBuyId,
    orders.map(({ raw, ...rest }) => ({ ...rest, rawHash: hashStr(JSON.stringify(raw)) })),
    cancellations,
    releases ?? [],
  ]);
}

export const canonHash = (h: string) => (/^0x[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : h);

type SkippedHolder = { hash: string; order_number: string; status: string; same_order: boolean };
/** importPayments' `skipped` column: jsonb, which the gateway may hand back parsed or as text. */
function parseSkipped(v: unknown): SkippedHolder[] {
  try {
    const arr = typeof v === 'string' ? JSON.parse(v) : v;
    if (!Array.isArray(arr)) return [];
    return arr.map(x => ({ hash: String(x?.hash ?? ''), order_number: String(x?.order_number ?? ''), status: String(x?.status ?? ''), same_order: x?.same_order === true || x?.same_order === 'true' }));
  } catch {
    return [];
  }
}

/**
 * Cancelled storefront orders whose still-live claims collide with a hash a
 * LIVE order in this run claims — the only cancelled copies worth touching
 * (a cancelled order's hash nobody else wants is history, left for the
 * operator). Shared by the pre-pass and the progress total.
 */
export function cancelledReleases(orders: ParsedOrder[], cancellations: B44Cancellation[]): { orderNumber: string; hashes: { hash: string; claimant: string }[] }[] {
  const claimant = new Map<string, string>();
  for (const o of orders) for (const p of o.payments) if (p.kind === 'tx_hash') claimant.set(canonHash(p.value), o.orderNumber);
  const out: { orderNumber: string; hashes: { hash: string; claimant: string }[] }[] = [];
  for (const c of cancellations) {
    const hashes = (c.liveClaims ?? [])
      .map(l => canonHash(l.hash))
      .filter(h => claimant.has(h))
      .map(h => ({ hash: h, claimant: claimant.get(h) as string }));
    if (hashes.length > 0) out.push({ orderNumber: c.orderNumber, hashes });
  }
  return out;
}

/** How many result rows a run of these args produces at most (progress bars). */
export function importTotal(args: ImportArgs): number {
  return args.orders.length + args.cancellations.length
    + (args.releases?.length ?? 0)
    + cancelledReleases(args.orders, args.cancellations).length;
}

type Act = (params: Record<string, unknown>) => Promise<unknown>;

/** The actions a run calls, read again at every call (see the header). */
export type ImportEnv = {
  /** who the audit rows name: the operator, or "<operator> (auto-import)" */
  actor: string;
  upsertOrder: Act;
  upsertItem: Act;
  pruneItems: Act;
  importPayments: Act;
  noteClaimConflict: Act;
  /** a storefront order's member account credit, as its one 'member_credit' order credit (syncStorefrontMemberCredit, 1790107400) */
  syncMemberCredit: Act;
  syncRejectedClaims: Act;
  releaseCancelled: Act;
  syncStatus: Act;
  /** the pass: cancel a storefront order only while it holds no money (cancelStorefrontOrderUnlessMoney) */
  cancelUnlessMoney: Act;
  recordFailure: Act;
  autoResolve: Act;
  claimLease: Act;
  renewLease: Act;
  finishRun: Act;
  recordDigests: Act;
};

export type LeaseHolder = { holder: string; trigger: string; claimedAt: string | null; renewedAt: string | null };

export type ImportHooks = {
  /** what started the run: 'Import button' | 'auto-import' | … — on the lease and the campaign's state */
  trigger: string;
  /** the rows to import, read once the lease is held */
  prepare: () => Promise<PreparedImport>;
  /**
   * the pass's last look at one row right before it would be written (after
   * the release pre-pass): a sentence = leave it for a person, null = import
   */
  screen?: (orderNumber: string, order: ParsedOrder) => Promise<string | null>;
  /**
   * the pass: a storefront cancellation goes through one database call that
   * cancels the local copy only while it holds no payment that is not
   * rejected (under the order's 42001 lock), else holds it for a person
   */
  cancelUnlessMoney?: boolean;
  /** every time the result list grows */
  onProgress?: (results: ImportRowResult[], total: number) => void;
  /** while another run holds the lease and this one waits for it */
  onWaiting?: (holder: LeaseHolder) => void;
  /** how long to wait for a held lease before refusing (0 = refuse at once) */
  waitForLeaseMs?: number;
  /** the pass: record this look and its "needs you" list on the campaign */
  checked?: boolean;
  /** the pass: one audit row for a run that wrote something */
  audit?: boolean;
  /** test seams */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type ImportCounts = { imported: number; failed: number; held: number; cancelled: number; released: number };

export type ImportOutcome = {
  /** set when the run never started: the lease is held elsewhere, or the claim failed */
  refused: string | null;
  results: ImportRowResult[];
  /** what a person must look at: held rows, then every red row */
  needsYou: NeedsYouItem[];
  /** the run wrote something here (an order header, a status, a released claim) */
  wrote: boolean;
  counts: ImportCounts;
  /** prepare() failed: nothing was imported */
  error: string | null;
};

/** A lease renewal older than this is refreshed before the next write. */
export const LEASE_RENEW_MS = 30_000;
const LEASE_POLL_MS = 2_000;

/** A write refused by the fence: this run no longer holds the campaign's lease. */
export class LeaseLostError extends Error {
  constructor() { super('this run lost its turn at the campaign'); this.name = 'LeaseLostError'; }
}

export function holderText(h: LeaseHolder): string {
  const since = h.claimedAt ? new Date(h.claimedAt) : null;
  const at = since && !isNaN(since.getTime()) ? ` since ${since.toLocaleTimeString()}` : '';
  return `${h.trigger} by ${h.holder}${at}`;
}

/** Why a storefront cancellation waits for a person: the local copy holds money. */
export function moneyHereReason(payments: unknown, statuses: unknown, alreadyCancelled = false): string {
  const held = `${Number(payments) || 0} payment(s) on it (${String(statuses ?? '') || 'not rejected'})`;
  return alreadyCancelled
    ? `cancelled on the storefront and here, but Ops still holds ${held} — that money sits outside reconciliation. Settle it (refund, or reject or move the payment), and it clears on the next look`
    : `cancelled on the storefront, but Ops holds ${held} — cancelling here would take that money out of reconciliation. Settle the money, then cancel it from Import`;
}

function digestOf(v: unknown): string | null {
  const s = typeof v === 'string' ? v : '';
  return /^[0-9a-f]{32}$/.test(s) ? s : null;
}

export async function runOrderImport(groupBuyId: number, env: () => ImportEnv, hooks: ImportHooks): Promise<ImportOutcome> {
  const now = hooks.now ?? (() => Date.now());
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const counts: ImportCounts = { imported: 0, failed: 0, held: 0, cancelled: 0, released: 0 };
  const out: ImportRowResult[] = [];
  const empty = (refused: string | null, error: string | null = null): ImportOutcome =>
    ({ refused, results: out, needsYou: [], wrote: false, counts, error });

  // 1. the lease — waited for while another run holds it (the button), or refused
  let token: string | null = null;
  // when the last proven claim or renewal was SENT: the database stamped
  // it no earlier, so a write sent within LEASE_RENEW_MS of this runs well
  // inside the 5 minutes before anyone may take the lease over
  let renewedAt = now();
  const deadline = now() + Math.max(0, hooks.waitForLeaseMs ?? 0);
  for (;;) {
    let row: Record<string, unknown> | undefined;
    const sentAt = now();
    try {
      row = rows<Record<string, unknown>>(await withRetry(() => env().claimLease({ group_buy_id: groupBuyId, holder: env().actor, trigger: hooks.trigger })))[0];
    } catch (e: unknown) {
      return empty(`Couldn't take this campaign's import turn: ${e instanceof Error ? e.message : 'the request failed'} — nothing was imported.`);
    }
    if (row && typeof row.token === 'string' && row.token !== '') { token = row.token; renewedAt = sentAt; break; }
    const holder: LeaseHolder = {
      holder: String(row?.holder ?? 'someone'), trigger: String(row?.trigger ?? 'an import'),
      claimedAt: row?.claimed_at == null ? null : String(row.claimed_at), renewedAt: row?.renewed_at == null ? null : String(row.renewed_at),
    };
    if (!row || now() >= deadline) {
      return empty(`Another import of this campaign is running (${holderText(holder)}), so nothing was imported. Try again once it finishes; a tab that closed mid-run frees it 5 minutes after its last sign of life.`);
    }
    hooks.onWaiting?.(holder);
    await sleep(LEASE_POLL_MS);
  }
  let leaseLost = false;
  const ensureLease = async (): Promise<boolean> => {
    // A renewal proves the lease as of when it was SENT. One that answered
    // late (a slow or frozen connection) proves nothing about now: its age
    // is checked again before any write goes, and after three renewals too
    // slow to prove anything the run gives up (Codex review).
    for (let attempt = 0; attempt < 3; attempt++) {
      if (leaseLost) return false;
      if (now() - renewedAt < LEASE_RENEW_MS) return true;
      const sentAt = now();
      let ok = false;
      try {
        ok = rows(await withRetry(() => env().renewLease({ group_buy_id: groupBuyId, token }))).length > 0;
      } catch { /* a renewal that cannot be proven is a lost lease: stop writing */ }
      // another write of this run may have found the lease lost meanwhile
      if (leaseLost) return false;
      if (!ok) break;
      renewedAt = Math.max(renewedAt, sentAt);
    }
    leaseLost = true;
    return false;
  };
  // THE FENCE: every write of the run (each attempt of each retry) is sent
  // only within LEASE_RENEW_MS of a proven claim or renewal — renewing
  // first when that is older — and never once the lease is lost. A run
  // that stalls (a sleeping laptop, a frozen tab) past the 5-minute
  // takeover therefore cannot resume mid-order and write beside the run
  // that took over: its next write renews first, the renewal finds another
  // token, and the run stops (Codex review).
  const fenced = (): ImportEnv => {
    const e = env();
    const guard = (fn: Act): Act => async p => {
      if (!(await ensureLease())) throw new LeaseLostError();
      return fn(p);
    };
    return {
      ...e,
      upsertOrder: guard(e.upsertOrder),
      upsertItem: guard(e.upsertItem),
      pruneItems: guard(e.pruneItems),
      importPayments: guard(e.importPayments),
      noteClaimConflict: guard(e.noteClaimConflict),
      syncMemberCredit: guard(e.syncMemberCredit),
      syncRejectedClaims: guard(e.syncRejectedClaims),
      releaseCancelled: guard(e.releaseCancelled),
      syncStatus: guard(e.syncStatus),
      cancelUnlessMoney: guard(e.cancelUnlessMoney),
      // the failure basin too: a stalled recorder retry must never reopen a
      // failure the run that took over has since closed (Codex review)
      recordFailure: guard(e.recordFailure),
      autoResolve: guard(e.autoResolve),
      recordDigests: guard(e.recordDigests),
    };
  };

  // Durable failure basin: every failed row is recorded the moment it
  // happens (import_failures, one open row per order), so the Import
  // page's failures card survives the next pull and a reload. Recording
  // is ADVISORY — a failed write must never break the run — and the
  // abort broadcast rows are skipped (hundreds of copies of one root
  // cause would flood the basin; the root row is recorded by abort()).
  // Held rows are neither recorded nor clean: the pass's "needs you" list
  // carries them, and an open failure from an earlier run stays open.
  const okSet = new Set<string>();
  const failSet = new Set<string>();
  const heldSet = new Set<string>();
  // orders and cancellations that actually ran ok this run: only these may
  // close a failure or record a digest — a release alone proves nothing
  // about whether the order itself imports (Codex review)
  const processedOk = new Set<string>();
  const needsYou: NeedsYouItem[] = [];
  let total = 0;
  let wrote = false;
  // in-flight recorder writes are AWAITED (allSettled) before the
  // end-of-run auto-resolve and before the run resolves: a delayed
  // record landing after the next run's auto-resolve would resurrect
  // an open row for a failure that already cleared (Codex review)
  const recordPromises: Promise<unknown>[] = [];
  const progress = () => hooks.onProgress?.([...out], total);
  const noteResult = (r: ImportRowResult, broadcast = false) => {
    out.push(r);
    if (r.held) { heldSet.add(r.orderNumber); return; }
    if (r.ok) { okSet.add(r.orderNumber); return; }
    failSet.add(r.orderNumber);
    if (broadcast || r.orderNumber === '—') return;
    needsYou.push({ orderNumber: r.orderNumber, reason: r.message });
    recordPromises.push(
      withRetry(() => fenced().recordFailure({ group_buy_id: groupBuyId, order_number: r.orderNumber, message: r.message }))
        // advisory — the in-memory row still shows the failure; a write the
        // fence refused has already marked the lease lost, so the run stops
        // at its next write
        .catch(() => {}),
    );
  };

  let prepared: PreparedImport = { orders: [], cancellations: [], releases: [] };
  let finishedHere = false;
  const finish = async (error: string | null): Promise<ImportOutcome> => {
    finishedHere = true;
    await Promise.allSettled(recordPromises);
    const outcome: ImportOutcome = { refused: null, results: out, needsYou: [...(prepared.held ?? []), ...needsYou], wrote, counts, error };
    try {
      await withRetry(() => env().finishRun({
        group_buy_id: groupBuyId,
        token,
        actor: env().actor,
        trigger: hooks.trigger,
        imported: wrote ? 'true' : 'false',
        summary: JSON.stringify({
          ...counts,
          orders: out.filter(r => r.ok && !r.held && r.orderNumber !== '—').map(r => r.orderNumber).filter((n, i, a) => a.indexOf(n) === i).slice(0, 50),
        }),
        // a look that could not finish (prepare failed, the lease was lost)
        // leaves the last complete list standing
        checked: hooks.checked && error == null && !leaseLost ? 'true' : 'false',
        needs_you: JSON.stringify(outcome.needsYou.slice(0, 200)),
        audit: hooks.audit ? 'true' : 'false',
      }));
    } catch { /* the lease frees itself 5 minutes after its last renewal */ }
    return outcome;
  };

  try {
    // 2. what to import, read under the lease
    try {
      prepared = await hooks.prepare();
    } catch (e: unknown) {
      return await finish(e instanceof Error ? e.message : 'Could not read the orders to import');
    }
    const { orders, cancellations } = prepared;
    const releases = prepared.releases ?? [];
    const cancelledRel = cancelledReleases(orders, cancellations);
    total = orders.length + cancellations.length + releases.length + cancelledRel.length;
    counts.held = prepared.held?.length ?? 0;
    // rows the caller held before the run are held for the whole run
    for (const h of prepared.held ?? []) heldSet.add(h.orderNumber);
    progress();

    // Stops the run before anything more is written: one root row says why,
    // every order and cancellation not yet run gets a broadcast row (not
    // recorded in the basin — one cause, not hundreds).
    const done = new Set<string>();
    const stop = (at: string, why: string, notImported: string) => {
      noteResult({ orderNumber: at, ok: false, message: why }, at === '—');
      for (const o of orders) if (o.orderNumber !== at && !done.has(o.orderNumber)) noteResult({ orderNumber: o.orderNumber, ok: false, message: notImported }, true);
      for (const c of cancellations) if (c.orderNumber !== at && !done.has(`c:${c.orderNumber}`)) noteResult({ orderNumber: c.orderNumber, ok: false, message: notImported }, true);
      progress();
    };
    const lostLease = () => stop('—',
      'Stopped: this run lost its turn at the campaign (it stalled for over 5 minutes and another import took over) — nothing more was written.',
      'Not imported (or only partly): this run lost its turn at the campaign — another import took over after it stalled. The next import brings it in whole.');

    // 3. FIRST: every claim the source has rejected — on live orders, on
    // cancelled ones, and on rows the validator skipped (the mapper collects
    // `releases` from every source row, not from the orders it produced).
    // Their local pending copies must be released before ANY order below
    // imports a payment: orders import in source order, so a later (or
    // skipped) row's stale hash would otherwise block an earlier order's
    // legitimate claim within the same run. Idempotent, so it is safe on
    // every pull.
    // FAIL CLOSED. A release that did not provably succeed may have left a
    // stale non-rejected hash in place, and such a hash blocks every other
    // claimant — importing anything now could attach a payment to the wrong
    // order or drop it from the right one. Nothing is imported; every row
    // says so, and the next pull retries from scratch.
    const releaseAborted = 'Not imported: releasing a stale storefront claim failed earlier in this run, so no order or payment was touched. Fix the cause and pull again.';
    for (const r of releases) {
      try {
        const res = await withRetry(() => fenced().syncRejectedClaims({ order_number: r.orderNumber, group_buy_id: groupBuyId, rejected: JSON.stringify(r.rejected), actor: env().actor })) as unknown[] | null;
        const n = Array.isArray(res) ? res.length : (res ? 1 : 0);
        if (n > 0) { wrote = true; counts.released += n; noteResult({ orderNumber: r.orderNumber, ok: true, message: `${n} stale local payment(s) rejected to match the storefront` }); }
        progress();
      } catch (e: unknown) {
        if (e instanceof LeaseLostError) { lostLease(); return await finish(null); }
        stop(r.orderNumber, `${e instanceof Error ? e.message : 'Failed to release rejected claims'} — import aborted before any order or payment was touched`, releaseAborted);
        return await finish(null);
      }
    }
    // 4. SECOND: a CANCELLED storefront order may still hold, here, a hash
    // that a live order in this run claims (its claim was imported while the
    // order was live; this app keeps a hash on one order). A PENDING copy is
    // released to the live claimant; a VERIFIED/MISMATCH copy is money this
    // app saw land and is never moved by a pull — importPayments then names
    // it as the holder and the live order's row turns red.
    for (const rel of cancelledRel) {
      try {
        const res = await withRetry(() => fenced().releaseCancelled({ order_number: rel.orderNumber, group_buy_id: groupBuyId, hashes: JSON.stringify(rel.hashes), actor: env().actor })) as { hash: string; outcome: string; status: string }[] | null;
        const got = Array.isArray(res) ? res : [];
        const released = got.filter(x => x.outcome === 'released').length;
        const held = got.filter(x => x.outcome === 'held');
        if (released > 0) { wrote = true; counts.released += released; }
        if (released > 0 || held.length > 0) {
          noteResult({
            orderNumber: rel.orderNumber,
            ok: held.length === 0,
            message: [
              released > 0 ? `${released} pending hash(es) released to the live claimant` : '',
              held.length > 0 ? `${held.length} verified hash(es) still held on this cancelled order — reject or reassign by hand` : '',
            ].filter(Boolean).join(' · '),
          });
        }
        progress();
      } catch (e: unknown) {
        if (e instanceof LeaseLostError) { lostLease(); return await finish(null); }
        stop(rel.orderNumber, `${e instanceof Error ? e.message : "Failed to release a cancelled order's claims"} — import aborted before any order or payment was touched`, releaseAborted);
        return await finish(null);
      }
    }

    // 5. the orders, then the cancellations. The pass's screen looks at
    // each order right before it would be written; a screen that cannot
    // answer holds the row too (fail closed — the next look tries again).
    const screened = async (o: ParsedOrder): Promise<string | null> => {
      if (!hooks.screen) return null;
      try {
        return await hooks.screen(o.orderNumber, o);
      } catch (e: unknown) {
        return `couldn't check it before importing (${e instanceof Error ? e.message : 'the request failed'}) — it is tried again on the next look`;
      }
    };
    const cancelledOnStorefront = new Set(cancellations.map(c => c.orderNumber));
    for (const o of orders) {
      if (!(await ensureLease())) { lostLease(); return await finish(null); }
      let rr: ImportRowResult;
      try {
        const reason = await screened(o);
        if (reason) {
          counts.held++;
          needsYou.push({ orderNumber: o.orderNumber, reason });
          rr = { orderNumber: o.orderNumber, ok: false, held: true, message: `left for you: ${reason}` };
        } else {
          rr = await importOne(o, groupBuyId, fenced, cancelledOnStorefront, () => { wrote = true; });
          if (rr.ok) counts.imported++; else counts.failed++;
        }
      } catch (e: unknown) {
        if (e instanceof LeaseLostError) { lostLease(); return await finish(null); }
        counts.failed++;
        rr = { orderNumber: o.orderNumber, ok: false, message: e instanceof Error ? e.message : 'Import failed' };
      }
      done.add(o.orderNumber);
      if (rr.ok && !rr.held) processedOk.add(o.orderNumber);
      noteResult(rr);
      progress();
    }
    for (const c of cancellations) {
      if (!(await ensureLease())) { lostLease(); return await finish(null); }
      let rr: ImportRowResult;
      try {
        if (hooks.cancelUnlessMoney && c.source === 'storefront') {
          // the check and the cancel in ONE call, under the order's lock: a
          // payment landing a moment earlier is always seen (Codex review)
          const row = rows<{ outcome?: string; payments?: string | number; statuses?: string | null }>(
            await withRetry(() => fenced().cancelUnlessMoney({ group_buy_id: groupBuyId, order_number: c.orderNumber })))[0];
          const outcome = String(row?.outcome ?? '');
          if (outcome === 'held' || outcome === 'held_cancelled') {
            const reason = moneyHereReason(row?.payments, row?.statuses, outcome === 'held_cancelled');
            counts.held++;
            needsYou.push({ orderNumber: c.orderNumber, reason });
            rr = { orderNumber: c.orderNumber, ok: false, held: true, message: `left for you: ${reason}` };
          } else if (outcome === 'cancelled') {
            wrote = true; counts.cancelled++;
            rr = { orderNumber: c.orderNumber, ok: true, message: `marked ${c.status} (source: ${c.sourceStatus})` };
          } else if (outcome === 'absent' || outcome === 'unchanged') {
            rr = { orderNumber: c.orderNumber, ok: true, message: `${c.sourceStatus} upstream — ${outcome === 'absent' ? 'not present locally' : 'already cancelled here'}, nothing to do` };
          } else {
            throw new Error(`The cancellation came back without an answer (${outcome || 'no row'}) — nothing is assumed; the next import tries again`);
          }
        } else {
          const res = await withRetry(() => fenced().syncStatus({ order_number: c.orderNumber, group_buy_id: groupBuyId, status: c.status, source: c.source ?? '' })) as { id: number }[] | { id: number } | null;
          const touched = Array.isArray(res) ? res.length > 0 : !!res;
          if (touched) { wrote = true; counts.cancelled++; }
          rr = {
            orderNumber: c.orderNumber,
            ok: true,
            message: touched ? `marked ${c.status} (source: ${c.sourceStatus})` : `${c.sourceStatus} upstream — not present locally, nothing to do`,
          };
        }
      } catch (e: unknown) {
        if (e instanceof LeaseLostError) { lostLease(); return await finish(null); }
        counts.failed++;
        rr = { orderNumber: c.orderNumber, ok: false, message: e instanceof Error ? e.message : `Failed to mark ${c.status}` };
      }
      done.add(`c:${c.orderNumber}`);
      if (rr.ok && !rr.held) processedOk.add(c.orderNumber);
      noteResult(rr);
      progress();
    }

    // 6. Auto-resolve the basin for every order that ran FULLY CLEAN this run
    // (its import or cancellation ran ok — a release alone is not enough —
    // and it has zero failed or held results; an order can carry
    // both, e.g. a cancelled order whose status synced but whose verified
    // hash is still held; its open failure must survive). Set-based, one
    // call — and ANNOUNCED in the run output: an open failure the operator
    // was tracking must visibly close, not silently vanish from the card.
    await Promise.allSettled(recordPromises);
    const clean = [...okSet].filter(n => processedOk.has(n) && !failSet.has(n) && !heldSet.has(n));
    if (clean.length > 0) {
      try {
        const res = await withRetry(() => fenced().autoResolve({ group_buy_id: groupBuyId, order_numbers: JSON.stringify(clean), actor: env().actor })) as { order_number: string }[] | null;
        const closed = Array.isArray(res) ? res.map(r => r.order_number) : [];
        if (closed.length > 0) {
          const names = closed.slice(0, 5).join(', ') + (closed.length > 5 ? ` and ${closed.length - 5} more` : '');
          out.push({ orderNumber: '—', ok: true, message: `${closed.length} open import failure(s) auto-resolved — ${names} imported clean this run` });
          progress();
        }
      } catch { /* advisory — an open row that should have closed re-closes on the next clean run */ }
    }
    // the digest of every storefront row that ran clean: the pass leaves it
    // alone until the storefront changes it. A row left out (red, held, a
    // failed recording) is only looked at again — never skipped wrongly.
    const cleanSet = new Set(clean);
    const digests: { id: string; digest: string }[] = [];
    for (const o of orders) {
      const d = digestOf(o.sourceDigest);
      if (d && o.raw.storefront_order_id && cleanSet.has(o.orderNumber)) digests.push({ id: o.raw.storefront_order_id, digest: d });
    }
    for (const c of cancellations) {
      const d = digestOf(c.sourceDigest);
      if (d && c.storefrontOrderId && cleanSet.has(c.orderNumber)) digests.push({ id: c.storefrontOrderId, digest: d });
    }
    if (digests.length > 0 && !leaseLost) {
      try {
        await withRetry(() => fenced().recordDigests({ group_buy_id: groupBuyId, rows: JSON.stringify(digests) }));
      } catch { /* advisory — those rows import again next time, to the same end state */ }
    }
    return await finish(null);
  } finally {
    // an exception nobody caught above still gives the lease back
    if (!finishedHere) await finish('The import stopped unexpectedly');
  }
}

/** One order: header, items, prune, payments, conflict notes. */
async function importOne(o: ParsedOrder, gbId: number, env: () => ImportEnv, cancelledOnStorefront: Set<string>, onWrite: () => void): Promise<ImportRowResult> {
  // An empty item set would erase a previously imported order's items on
  // prune. Refuse it here for every source (pull and paste).
  if (o.items.length === 0) {
    throw new Error('Order has no line items — refusing to import (would erase existing items)');
  }
  // Cash-rail totals include the payment-processor gross-up; make the fee
  // explicit. Insurance is part of the known fees — without it the
  // derivation would mislabel insurance dollars as processor gross-up.
  const base = o.subtotal + o.tip + o.adminFee + o.shippingFee + (o.shippingInsurance ?? 0);
  // A source that states the gross-up (storefront) wins: its totals also
  // carry split-kit fees, which the residual would otherwise mislabel.
  const processorFee = o.processorFee != null
    ? o.processorFee
    : (o.paymentRail === 'cash' && o.total > base ? +(o.total - base).toFixed(2) : 0);

  // Items are written one row per product: UI Bakery's action layer rejects
  // multi-row inserts with repeated key columns, which is what silently
  // broke the old replaceOrderItems (and blocked payment sync behind it).
  // Duplicate SKU lines from the source are summed into one row first.
  // Summed in integer hundredths: quantities are 2-decimal values and the
  // write boundary rejects finer precision, so float addition (0.1 + 0.2 =
  // 0.30000000000000004) must never reach the qty param.
  const qtyBySku = new Map<string, { cents: number; directShip: boolean | undefined; unitPriceUsd: number | undefined; splitFeeUsd: number | undefined }>();
  for (const it of o.items) {
    const cur = qtyBySku.get(it.sku);
    qtyBySku.set(it.sku, {
      cents: (cur?.cents || 0) + Math.round(it.qty * 100),
      // merged duplicate-SKU lines reduce with OR: if ANY source line is
      // direct-shipped the merged row is; undefined only when no line knows
      directShip: cur?.directShip === undefined && it.directShip === undefined
        ? undefined : (cur?.directShip || it.directShip || false),
      // order-time price snapshots (storefront): first line's values win;
      // a source never prices one SKU two ways on one order
      unitPriceUsd: cur?.unitPriceUsd ?? it.unitPriceUsd,
      splitFeeUsd: cur?.splitFeeUsd ?? it.splitFeeUsd,
    });
  }
  const mergedItems = [...qtyBySku.entries()].map(([sku, v]) => ({
    sku, qty: v.cents / 100, directShip: v.directShip,
    // split_fee rides along for the header upsert's per-line snapshot
    ...(v.splitFeeUsd !== undefined ? { split_fee: v.splitFeeUsd } : {}),
    unitPriceUsd: v.unitPriceUsd, splitFeeUsd: v.splitFeeUsd,
  }));

  const upserted = await withRetry(() => env().upsertOrder({
    // the header upsert adopts any locally-added row whose SKU is in this
    // list ATOMICALLY with the total update — a failure later in this
    // function can never leave a product double-billed
    items: JSON.stringify(mergedItems),
    group_buy_id: gbId,
    order_number: o.orderNumber,
    external_id: o.externalId || '',
    customer_name: o.customerName,
    email: o.email || '',
    phone: o.phone || '',
    discord: o.discord || '',
    payment_rail: o.paymentRail,
    address_line1: o.addressLine1 || '',
    address_line2: o.addressLine2 || '',
    city: o.city || '',
    state_code: o.stateCode || '',
    postal_code: o.postalCode || '',
    subtotal_usd: o.subtotal,
    tip_usd: o.tip,
    admin_fee_usd: o.adminFee,
    shipping_fee_usd: o.shippingFee,
    shipping_insurance_usd: o.shippingInsurance === null ? '' : String(o.shippingInsurance),
    processor_fee_usd: processorFee,
    total_usd: o.total,
    placed_at: o.placedAt || '',
    customer_note: o.customerNote || '',
    raw_import: JSON.stringify(o.raw),
  })) as { id: number }[] | { id: number };
  const orderId = Array.isArray(upserted) ? upserted[0]?.id : upserted?.id;
  if (!orderId) throw new Error('Refused: this order number already exists under a different campaign or from a different source (ordering app vs storefront)');
  onWrite();

  // Upsert every row FIRST and prove the whole replacement set is writable;
  // only then prune items removed upstream. A mid-loop failure leaves stale
  // extra items (a harmless superset, healed on re-run) — never a
  // destructively pruned partial state.
  let itemsWritten = 0;
  for (const it of mergedItems) {
    const res = await withRetry(() => env().upsertItem({
      order_id: orderId, group_buy_id: gbId, sku: it.sku, qty: it.qty,
      direct_ship: it.directShip === undefined ? '' : String(it.directShip),
      // blank = price from the campaign product (ordering app, paste)
      unit_price_usd: it.unitPriceUsd === undefined ? '' : String(it.unitPriceUsd),
      split_fee_usd: it.splitFeeUsd === undefined ? '' : String(it.splitFeeUsd),
      actor: env().actor,
    })) as unknown[] | null;
    if (Array.isArray(res) ? res.length > 0 : !!res) itemsWritten++;
  }
  if (itemsWritten !== mergedItems.length) {
    throw new Error(`Only ${itemsWritten}/${mergedItems.length} items matched campaign products`);
  }
  await withRetry(() => env().pruneItems({ order_id: orderId, group_buy_id: gbId, items: JSON.stringify(mergedItems) }));

  // What the member's account credit pays of a storefront order (1790107400)
  // is this order's one 'member_credit' credit here, read by the function
  // from the storefront order itself: due = billed − credits, and P&L books
  // it against this buy. Idempotent; a failure leaves the row red, retried.
  if (o.raw.source === 'storefront') {
    await withRetry(() => env().syncMemberCredit({ order_id: orderId, actor: env().actor }));
  }

  // A hash the action did not insert is NOT silently fine: the action
  // names the holder, and only "already on THIS order, not rejected" is
  // an idempotent re-import. Any other holder — another order (live or
  // cancelled), or a rejection on this order — leaves this order short
  // of a payment, and its row must say so in red.
  const short: string[] = [];
  if (o.payments.length > 0) {
    const method = o.paymentRail === 'cash' ? 'other' : o.paymentRail;
    // Hashes go one per call (multi-row inserts trip the same platform
    // validation); receipts go together in one call because the action
    // clears pending receipts per invocation — per-receipt calls would
    // each wipe the previous one.
    // A source that states each claim's method (storefront) wins over the
    // order header's rail: a claim is imported on the network it was made on.
    const hashes = o.payments.filter(p => p.kind === 'tx_hash');
    const receipts = o.payments.filter(p => p.kind === 'receipt');
    for (const p of hashes) {
      const res = await withRetry(() => env().importPayments({ order_id: orderId, payments: JSON.stringify([{ kind: p.kind, value: p.value, method: p.method ?? method }]) })) as { hashes_added?: number | string; skipped?: unknown }[] | null;
      const row = Array.isArray(res) ? res[0] : null;
      if (!row || Number(row.hashes_added ?? 0) > 0) continue;
      const holders = parseSkipped(row.skipped).filter(h => h.hash === canonHash(p.value));
      if (holders.some(h => h.same_order && h.status !== 'rejected')) continue; // already attached here: idempotent
      const label = `tx ${p.value.slice(0, 10)}…${p.value.slice(-6)}`;
      if (holders.length === 0) short.push(`${label} was not attached and no holder was reported`);
      // Which side is wrong is the operator's call, but the two fixes live
      // in different places: a stale ref on THIS order (e.g. a customer's
      // old signature from an earlier buy) is corrected in the source —
      // resolving the failure row can't stick while the source still
      // carries it — whereas a wrong holder is rejected here.
      const fixAtSource = o.raw.source === 'storefront' ? 'have the member correct the claim on this order'
        : o.raw.source === 'base44' ? 'delete this ref from this order in the ordering app'
        : 'drop this ref from the pasted row';
      for (const h of holders) {
        // Plain-language on purpose: the operator who rejected the hash
        // usually fixed the order already and needs to know why the pull
        // still complains (the source still lists it) and the one click
        // that stops it.
        if (h.same_order) short.push(o.raw.source === 'base44'
          ? `the ordering app still lists ${label} on this order, but it was rejected here, so it is not counted and every pull flags it again. If the rejection was right, open this order and click "Push tx refs to ordering app" — it removes the rejected hash in the ordering app and adds the hashes verified here, and the next pull clears this. If the rejection was a mistake, use Undo rejection under that payment`
          : o.raw.source === 'storefront'
            ? `the member's claim of ${label} is still live on the storefront, but it was rejected here, so it is not counted and every pull flags it again. If the rejection was right, have the member correct or withdraw the claim; if it was a mistake, use Undo rejection under that payment`
            : `the pasted row lists ${label}, but it was rejected on this order, so it is not counted. Drop it from the pasted row, or use Undo rejection under that payment if the rejection was a mistake`);
        else short.push(`${label} is ${h.status} on ${h.order_number}${cancelledOnStorefront.has(h.order_number) ? ' (cancelled on the storefront)' : ''} — one order holds a hash here. If it is ${h.order_number}'s payment, ${fixAtSource} (Resolve alone won't stick — the next pull raises it again); if it is this order's, reject it on ${h.order_number}. Then pull again`);
      }
    }
    if (receipts.length > 0) {
      await withRetry(() => env().importPayments({ order_id: orderId, payments: JSON.stringify(receipts.map(p => ({ kind: p.kind, value: p.value, method: p.method ?? 'other' }))) }));
    }
  }

  // A source that reports the same hash on several of its orders (the
  // storefront) hands the duplicate here as raw.claim_conflicts: leave a
  // dated line on THIS order's admin notes so whoever reconciles sees both
  // claimants, instead of one order looking short for no visible reason.
  // The action is idempotent per (order, hash) — a retried request or the
  // next re-import of the same conflict writes nothing — so withRetry is safe.
  let conflictNoted = 0;
  if (o.raw.claim_conflicts) {
    try {
      const mine = JSON.parse(o.raw.claim_conflicts) as { txHash: string; others: string[] }[];
      const ts = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
      for (const c of mine) {
        const line = `${ts} storefront: tx ${c.txHash.slice(0, 10)}…${c.txHash.slice(-6)} is also claimed by ${c.others.join(', ')} — one order holds it here; reject the wrong claim.`;
        const res = await withRetry(() => env().noteClaimConflict({ order_id: orderId, tx_hash: c.txHash, others: JSON.stringify(c.others), note: line, actor: env().actor })) as unknown[] | null;
        if (Array.isArray(res) ? res.length > 0 : !!res) conflictNoted++;
      }
    } catch (e: unknown) {
      // a malformed marker must not fail the import of a valid order — but
      // a write the fence refused ends the run, it is never swallowed
      if (e instanceof LeaseLostError) throw e;
    }
  }

  // (claims the storefront rejected are released in the run's pre-pass, for
  // every order in the pull, BEFORE any payment import — never here, where
  // an earlier order's stale hash could still block this one)

  const extras = [
    conflictNoted > 0 ? `${conflictNoted} claim conflict(s) noted on the order` : '',
    // the storefront mapper moves the order onto the rail its claims sit on
    // (rail cards reconcile by the order rail): say so, it is visible state
    o.raw.rail_from_claims ? `rail ${o.raw.header_rail} → ${o.raw.rail_from_claims}, where its claims sit` : '',
  ].filter(Boolean);
  const summary = `${mergedItems.length} items, ${o.payments.length} payment refs${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
  const problems = [
    short.length > 0 ? `payment NOT attached: ${short.join('; ')}` : '',
    o.raw.rail_conflict
      ? `claims sit on several rails (${o.raw.rail_conflict}) — an order reconciles on ONE rail, so the ${o.paymentRail} card will carry money that is on another wallet until you settle this by hand`
      : '',
  ].filter(Boolean);
  if (problems.length > 0) {
    return { orderNumber: o.orderNumber, ok: false, message: `${summary} — ${problems.join('; ')}` };
  }
  return { orderNumber: o.orderNumber, ok: true, message: summary };
}
