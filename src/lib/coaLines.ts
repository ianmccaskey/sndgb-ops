/**
 * COA lines shown under the product they are for (1790109000).
 *
 * A COA line's `coa_for_line_id` names the line of its campaign whose lab
 * report it sells; the database keeps that link (trigger
 * `group_buy_products_coa_for`). The line readers (`listCampaignProducts`,
 * `getOrderItems`) already return each COA right after its product, so a
 * list only has to decide how to DRAW a row:
 *
 * - `product`: not a COA line under anything (every product, and a COA line
 *   with no product named, which only a line from before 1790109000 can be);
 * - `under`: a COA line drawn as a sub item of the row above, which is its
 *   product or another COA of the same product;
 * - `alone`: a COA line whose product is not in this list (an order that
 *   bought the report but not the kit); it stands on its own and says which
 *   product it is for.
 *
 * Shown only: nothing prices, caps or checks by it.
 */

export type CoaPlacement = 'product' | 'under' | 'alone';

type Key = number | string | null | undefined;
const same = (a: Key, b: Key) => a != null && b != null && String(a) === String(b);

/**
 * How to draw row `i` of a list already in the readers' order. `lineId` is
 * the row's campaign line (`group_buy_product_id`), `coaForLineId` the line
 * it is for.
 */
export function coaPlacement<T>(rows: readonly T[], i: number, lineId: (row: T) => Key, coaForLineId: (row: T) => Key): CoaPlacement {
  const parent = coaForLineId(rows[i]);
  if (parent == null || parent === '') return 'product';
  let j = i - 1;
  while (j >= 0 && same(coaForLineId(rows[j]), parent)) j--;
  return j >= 0 && same(lineId(rows[j]), parent) ? 'under' : 'alone';
}

/** The placement of every row, in order. */
export function coaPlacements<T>(rows: readonly T[], lineId: (row: T) => Key, coaForLineId: (row: T) => Key): CoaPlacement[] {
  return rows.map((_, i) => coaPlacement(rows, i, lineId, coaForLineId));
}

/**
 * The line a new COA line goes under when nothing is picked: the one line of
 * the campaign whose SKU its own names ("COA - R30" → R30), the same match
 * the database fills in. Null when none or several do; then the operator picks.
 */
export function coaProductFromSku<T>(coaSku: string, lines: readonly T[], sku: (row: T) => string, isCoa: (row: T) => boolean): T | null {
  const named = coaSku.replace(/^coa[\s-]*/i, '').trim().toLowerCase();
  if (!named) return null;
  const hits = lines.filter(l => !isCoa(l) && sku(l).trim().toLowerCase() === named);
  return hits.length === 1 ? hits[0] : null;
}
