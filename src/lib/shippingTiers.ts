/**
 * A campaign's shipping steps (group_buys.shipping_tiers, migration 1790106900),
 * as Campaign Setup edits and shows them.
 *
 * Every order pays the campaign's shipping fee up to the first step; an order
 * whose shipped kits are MORE than a step's `over_kits` pays that step's fee
 * (the highest step it passes). Only kits we ship count: not COA reports, not
 * vendor-direct lines; half kits count as half.
 *
 * p2collective.app prices it (its lib/pricing.ts) and Ops imports each order's
 * shipping fee as stated, so nothing here prices an order. The database's
 * CHECK (public.shipping_tiers_valid) decides what may be stored; checkSteps
 * only says why a typed list would be refused before the save is sent.
 */

export type ShippingTier = { over_kits: number; fee_usd: number };
/** one editor row, as typed */
export type TierDraft = { over: string; fee: string };

export const MAX_TIERS = 10;

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The stored steps; anything unreadable reads as none (the database never holds it). */
export function parseTiers(raw: unknown): ShippingTier[] {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(v)) return [];
  const out: ShippingTier[] = [];
  for (const t of v) {
    if (!t || typeof t !== 'object') return [];
    const over = num((t as Record<string, unknown>).over_kits);
    const fee = num((t as Record<string, unknown>).fee_usd);
    if (over === null || fee === null) return [];
    out.push({ over_kits: over, fee_usd: fee });
  }
  return out;
}

export const toDrafts = (tiers: ShippingTier[]): TierDraft[] =>
  tiers.map(t => ({ over: String(t.over_kits), fee: String(t.fee_usd) }));

/** The steps as the database will hold them (sorted by kits), or the sentence that says why not. */
export function checkSteps(drafts: TierDraft[]): { ok: true; tiers: ShippingTier[] } | { ok: false; error: string } {
  if (drafts.length > MAX_TIERS) return { ok: false, error: `At most ${MAX_TIERS} shipping steps.` };
  const tiers: ShippingTier[] = [];
  for (const d of drafts) {
    const over = num(d.over);
    const fee = num(d.fee);
    if (over === null || over <= 0 || over > 100000 || Math.abs(over * 2 - Math.round(over * 2)) > 1e-9) {
      return { ok: false, error: 'Each shipping step needs a number of kits above 0, in whole or half kits.' };
    }
    if (fee === null || fee < 0 || fee > 100000 || Math.abs(fee * 100 - Math.round(fee * 100)) > 1e-6) {
      return { ok: false, error: 'Each shipping step needs a fee in dollars and cents. Type 0 for free shipping.' };
    }
    tiers.push({ over_kits: over, fee_usd: Math.round(fee * 100) / 100 });
  }
  tiers.sort((a, b) => a.over_kits - b.over_kits);
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].over_kits === tiers[i - 1].over_kits) {
      return { ok: false, error: `Two shipping steps start over ${tiers[i].over_kits} kits.` };
    }
  }
  return { ok: true, tiers };
}

/** Same steps, whatever order they were typed in: compares a draft with what is stored. */
export function sameSteps(drafts: TierDraft[], stored: ShippingTier[]): boolean {
  const c = checkSteps(drafts);
  if (!c.ok) return false;
  return JSON.stringify(c.tiers) === JSON.stringify(stored);
}

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const kits = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** "$10 up to 30 kits · $20 over 30 kits · $30 over 60 kits", or the flat fee alone. */
export function describeShipping(baseFeeUsd: number, tiers: ShippingTier[]): string {
  if (tiers.length === 0) return `${usd(baseFeeUsd)} per order`;
  return [
    `${usd(baseFeeUsd)} up to ${kits(tiers[0].over_kits)} kits`,
    ...tiers.map(t => `${t.fee_usd === 0 ? 'free' : usd(t.fee_usd)} over ${kits(t.over_kits)} kits`),
  ].join(' · ');
}
