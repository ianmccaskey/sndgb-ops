/**
 * Kits taken off a p2collective.app order (1790110700) as the order sheet's
 * form builds and shows them. The database (storefront.order_kits_remove)
 * holds every rule and works out what comes off and what comes back; this
 * only turns the form's fields into the request and the stored lines into a
 * sentence.
 */

/** A line of a removal as the database records it (storefront.order_kit_removals.lines). */
export type KitRemovalLine = {
  group_buy_product_id: number;
  name: string | null;
  qty: number;
  from_qty?: number;
  to_qty?: number;
  unit_price_usd?: number;
  split_fee_usd?: number;
  value_usd?: number;
};

/** What the form offers to take off: each line of the order with its quantity. */
export type KitRemovalOffer = { gbp: number; label: string; qty: number };

const HALF_STEP = /^(?:\d{1,4}(?:\.(?:0|00|5|50))?|\.5)$/;

/**
 * The request the writer takes ([{group_buy_product_id, qty}], kits OFF, half steps), from the form's fields:
 * a blank or zero field is not part of it. `error` says why the fields can't be sent as they are.
 */
export function kitRemovalRequest(lines: readonly KitRemovalOffer[], take: Readonly<Record<number, string>>): {
  lines: { group_buy_product_id: number; qty: number }[];
  error: string | null;
} {
  const out: { group_buy_product_id: number; qty: number }[] = [];
  for (const l of lines) {
    const raw = (take[l.gbp] ?? '').trim();
    if (raw === '' || Number(raw) === 0) continue;
    if (!HALF_STEP.test(raw)) return { lines: [], error: `${l.label}: take off a number of kits (a half kit as .5).` };
    const qty = Number(raw);
    if (qty > l.qty) return { lines: [], error: `${l.label}: the order has ${l.qty}, so ${qty} can't come off.` };
    out.push({ group_buy_product_id: l.gbp, qty });
  }
  if (out.length === 0) return { lines: [], error: 'Put how many kits come off next to a line.' };
  return { lines: out, error: null };
}

const trimQty = (q: number) => String(Number(q.toFixed(2)));

/** "1 × T30, 2 × Elora 10": what a removal took off, in the order the database lists it. */
export function kitRemovalSummary(lines: readonly KitRemovalLine[]): string {
  if (lines.length === 0) return 'Kits';
  return lines.map(l => `${trimQty(Number(l.qty))} × ${l.name ?? `line ${l.group_buy_product_id}`}`).join(', ');
}
