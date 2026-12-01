/**
 * The auto-import pass: a storefront (p2collective.app) campaign's orders
 * come into Ops without anyone pressing Import, so members' Paid status and
 * progress bars move on their own. Run by the server every 2 minutes (the
 * Neon Function in server/, whether or not anyone has Ops open) and by
 * AutoImportProvider when Ops opens and every few minutes while any tab is
 * open; it imports through THE import (src/lib/orderImport.ts, the same
 * code as the button, under the same per-campaign lease) and decides only
 * WHAT to hand it.
 *
 * What it imports: rows the storefront changed since they last imported
 * clean, live orders with no copy here, and cancellations that have not
 * reached their copy here (import_due, from v_storefront_import_rows).
 * Before any of it, the rejected claims of EVERY pulled row are released,
 * exactly as on a button pull — due or not: a stale copy a button import
 * left on an unchanged row must never keep blocking another claimant.
 *
 * What it leaves for a person ("needs you"), never written:
 *  - a row the mapper refuses (no SKU, bad quantity, a hash that does not
 *    fit its rail, no customer name, …);
 *  - every due row in a shared-hash conflict (two storefront orders claim
 *    one transaction: which order it pays is a person's call — the button
 *    still imports the conflict as before);
 *  - an order whose claims sit on several rails;
 *  - and, read from Ops right before the row would be written (the
 *    screen): a number Ops holds in another campaign or from another
 *    source, a SKU the campaign does not sell, a claimed hash live on
 *    another order here or rejected on this one;
 *  - a cancellation of an order Ops holds money for (decided in the same
 *    database call that would cancel it, under the order's lock).
 * A row the import still turns red is listed too (and kept in the failure
 * basin, as from the button). A held or red row records no digest, so the
 * next look tries it again; the list on Campaign Setup is replaced by every
 * look, and emptied once nothing is due.
 */
import { mapStorefrontOrders, type StorefrontOrderRow } from '@/lib/mapStorefrontOrder';
import { rows } from '@/lib/rows';
import { withRetry, type ImportHooks, type ImportOutcome, type NeedsYouItem, type PreparedImport } from '@/lib/orderImport';
import type { ParsedOrder } from '@/lib/parseOrderImport';

/** How often an open Ops looks for new storefront orders. */
export const AUTO_IMPORT_EVERY_MS = 3 * 60 * 1000;

export function isDue(v: unknown): boolean {
  return v === true || v === 't' || v === 'true';
}

const shortHash = (h: string | null | undefined) => {
  const s = String(h ?? '');
  return s.length > 18 ? `${s.slice(0, 10)}…${s.slice(-6)}` : s;
};

/** Strip the mapper's tag from a conflict claimant ("2026-X-001 (cancelled)"). */
function claimantNumber(n: string): string {
  return n.replace(/ \((cancelled|skipped by validation)\)$/, '');
}

export type AutoImportSelection = PreparedImport & {
  /** storefront rows read, and how many of them were due */
  rowCount: number;
  dueCount: number;
};

/**
 * From the campaign's storefront rows (listStorefrontOrders), what the pass
 * hands the import and what it holds for a person. Every row is mapped (the
 * mapper's conflict index needs them all); only due rows are imported.
 */
export function selectAutoImport(rowsIn: StorefrontOrderRow[]): AutoImportSelection {
  const mapped = mapStorefrontOrders(rowsIn);
  const due = new Set<string>();
  for (const r of rowsIn) {
    const n = String(r.order_number || '').trim();
    if (n && isDue(r.import_due)) due.add(n);
  }
  const held: NeedsYouItem[] = [];
  const heldNums = new Set<string>();
  const hold = (orderNumber: string, reason: string) => {
    held.push({ orderNumber, reason });
    heldNums.add(orderNumber);
  };

  // the mapper refused the row as it stands — the button skips it too
  for (const e of mapped.errors) {
    const label = e.reason === 'Missing order number' ? `storefront order id ${e.text}` : e.text;
    hold(label, `the storefront row cannot be imported as it stands: ${e.reason}. Fix it on the storefront (or the campaign's products here) and it imports on the next look.`);
  }
  // one transaction claimed by several storefront orders: which order it
  // pays is a person's call, so every DUE claimant waits (a claimant that
  // already imported clean is not touched either)
  for (const c of mapped.conflicts ?? []) {
    const nums = c.orderNumbers.map(claimantNumber);
    for (const n of nums) {
      if (!due.has(n)) continue;
      const others = c.orderNumbers.filter(x => claimantNumber(x) !== n);
      hold(n, `tx ${shortHash(c.txHash)} is also claimed by ${others.join(', ')} on the storefront — Ops holds a hash on ONE order, so which order it pays is your call. Have the member withdraw the wrong claim (or import it from Import, where the first claimant keeps the hash and the others show red).`);
    }
  }
  // claims on several rails: an order reconciles on ONE rail
  for (const o of mapped.orders) {
    if (due.has(o.orderNumber) && o.raw.rail_conflict && !heldNums.has(o.orderNumber)) {
      hold(o.orderNumber, `its payment claims sit on several rails (${o.raw.rail_conflict}) — an order reconciles on ONE rail, so settle which by hand, then import it from Import.`);
    }
  }

  return {
    orders: mapped.orders.filter(o => due.has(o.orderNumber) && !heldNums.has(o.orderNumber)),
    cancellations: mapped.cancellations.filter(c => due.has(c.orderNumber) && !heldNums.has(c.orderNumber)),
    // released for EVERY pulled row, due or not, held or not — the rule of
    // every pull: a rejected claim's local pending copy must never keep
    // blocking another claimant (Codex review). Idempotent: an unchanged
    // row whose copy is already rejected writes nothing.
    releases: mapped.releases ?? [],
    held,
    rowCount: rowsIn.length,
    dueCount: due.size,
  };
}

/** One problem screenStorefrontImport found. */
export type ScreenRow = {
  problem: string;
  sku?: string | null;
  hash?: string | null;
  holder?: string | null;
  holder_status?: string | null;
};

/** The screen's findings as one sentence; null when the row is safe to write. */
export function screenReason(found: ScreenRow[]): string | null {
  const parts = found.map(r => {
    switch (r.problem) {
      case 'number_taken':
        return 'its number is already an order here in another campaign or from another source, so the import would refuse it';
      case 'unknown_sku':
        return `${r.sku} is not a product of this campaign here, so that line would not import — add it on Products, and the order imports on the next look`;
      case 'hash_held':
        return `tx ${shortHash(r.hash)} is ${r.holder_status} on ${r.holder} here and Ops holds a hash on ONE order, so this order would import short. If it is ${r.holder}'s payment, have the member correct this claim; if it is this order's, reject it on ${r.holder}`;
      case 'hash_rejected_here':
        return `tx ${shortHash(r.hash)} was rejected on this order here, but the member's claim of it is still live on the storefront. If the rejection was right, have the member correct or withdraw the claim; if it was a mistake, use Undo rejection under that payment`;
      default:
        return `Ops found a problem it does not know (${r.problem})`;
    }
  });
  return parts.length > 0 ? parts.join('; ') : null;
}

type Act = (params: Record<string, unknown>) => Promise<unknown>;

/** The pass's screen: ask Ops about one row right before it would be written.
 * The query ends with a 'checked' row; without it the answer is missing and
 * the order is held (the engine turns a throw into a hold). */
export function screenFor(groupBuyId: number, screenAction: Act): NonNullable<ImportHooks['screen']> {
  return async (orderNumber: string, o: ParsedOrder) => {
    const found = rows<ScreenRow>(await withRetry(() => screenAction({
      group_buy_id: groupBuyId,
      order_number: orderNumber,
      hashes: JSON.stringify(o.payments.filter(p => p.kind === 'tx_hash').map(p => p.value)),
      skus: JSON.stringify([...new Set(o.items.map(i => i.sku))]),
    })));
    if (!found.some(r => r.problem === 'checked')) throw new Error('the check came back without an answer');
    return screenReason(found.filter(r => r.problem !== 'checked'));
  };
}

export type DueRow = { group_buy_id: number | string; orders: number | string; due: number | string };

export type AutoImportCampaign = {
  groupBuyId: number;
  /** storefront orders on the campaign, and how many were due at the look */
  orders: number;
  due: number;
  /** the import's outcome; null when it did not run (see skipped) */
  outcome: ImportOutcome | null;
  /** why it did not run: this tab was importing, or the read failed */
  skipped: string | null;
  finishedAt: string;
};

export type AutoImportDeps = {
  listDue: () => Promise<unknown>;
  listRows: (groupBuyId: number) => Promise<unknown>;
  screen: Act;
  /** the runner's quiet run: null while this tab already imports something */
  runImport: (groupBuyId: number, hooks: ImportHooks) => Promise<ImportOutcome | null>;
  onCampaign?: (groupBuyId: number) => void;
};

/**
 * One look: every storefront campaign with something due is imported, one
 * at a time. `only` limits the look to one campaign (Campaign Setup's
 * "Check now"); its due count is read all the same.
 */
export async function runAutoImport(deps: AutoImportDeps, opts: { trigger: string; only?: number | null }): Promise<AutoImportCampaign[]> {
  const out: AutoImportCampaign[] = [];
  const dueRows = rows<DueRow>(await withRetry(() => deps.listDue()));
  for (const d of dueRows) {
    const groupBuyId = Number(d.group_buy_id);
    const due = Number(d.due) || 0;
    if (!Number.isFinite(groupBuyId) || due <= 0) continue;
    if (opts.only != null && groupBuyId !== opts.only) continue;
    deps.onCampaign?.(groupBuyId);
    const outcome = await deps.runImport(groupBuyId, {
      trigger: opts.trigger,
      checked: true,
      audit: true,
      cancelUnlessMoney: true,
      prepare: async () => {
        const sel = selectAutoImport(rows<StorefrontOrderRow>(await withRetry(() => deps.listRows(groupBuyId))));
        return { orders: sel.orders, cancellations: sel.cancellations, releases: sel.releases, held: sel.held };
      },
      screen: screenFor(groupBuyId, deps.screen),
    });
    out.push({
      groupBuyId,
      orders: Number(d.orders) || 0,
      due,
      outcome,
      skipped: outcome == null ? 'this tab was already importing — the next look picks it up' : null,
      finishedAt: new Date().toISOString(),
    });
  }
  return out;
}

/** One line for a campaign's look: what was imported and what waits. */
export function autoImportLine(c: AutoImportCampaign): string {
  if (c.skipped) return c.skipped;
  const o = c.outcome;
  if (!o) return 'did not run';
  if (o.refused) return o.refused;
  if (o.error) return `couldn't read the storefront: ${o.error}`;
  const parts: string[] = [];
  if (o.counts.imported) parts.push(`${o.counts.imported} imported`);
  if (o.counts.cancelled) parts.push(`${o.counts.cancelled} cancelled`);
  if (o.counts.released) parts.push(`${o.counts.released} rejected claim(s) released`);
  if (o.needsYou.length) parts.push(`${o.needsYou.length} need${o.needsYou.length === 1 ? 's' : ''} you`);
  return parts.length > 0 ? parts.join(' · ') : 'nothing new';
}
