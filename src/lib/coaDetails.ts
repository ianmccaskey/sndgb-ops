import { toCsv } from './csv';
import { dbText } from './dbText';

/**
 * What members asked to be printed on the COAs they bought (1790107200), as
 * Ops shows and exports them. p2collective.app collects them and the
 * database holds every rule; this only shapes rows for the COA Reports list
 * (grouped and filtered by the product each COA is for), the order sheet and
 * the lab's CSV.
 */

/**
 * One row of listCoaDetails: a live storefront order of the campaign and one
 * product its COA lines are for. An order with COAs for two products is two
 * rows sharing its details.
 */
export type CoaDetailsRow = {
  storefront_order_id: number;
  order_number: string;
  /** the member's ship-to name, for chasing details; never exported to the lab */
  contact_name: string | null;
  paid: boolean | null;
  /** 'line:<product line id>', or 'coa:<COA line id>' for a COA line with no product picked */
  product_key: string;
  /** '#'-guarded; the product's name and mass label, or the COA line's own name when none is picked */
  product_label: string | null;
  product_sku: string | null;
  /** the COA line names no product yet (Products → edit the line → "COA for") */
  product_unpicked: boolean | null;
  /** this order's COA lines for that product: "1 × COA - R30" */
  coa_lines: string | null;
  /** '#'-guarded; null = no details given (that COA prints plain) */
  display_name: string | null;
  contact: string | null;
  contact_kind: string | null;
  logo_key: string | null;
  updated_at: string | null;
};

/** A link for a stored website (the database only stores well-formed ones); null for an email or nothing. */
export function coaWebsiteHref(contact: string | null, kind: string | null): string | null {
  if (!contact || kind !== 'website') return null;
  return /^https?:\/\//i.test(contact) ? contact : `https://${contact}`;
}

/** The product a row is grouped under, as the list and the filter name it. */
export function coaProductName(r: Pick<CoaDetailsRow, 'product_label' | 'product_unpicked'>): string {
  const label = dbText(r.product_label).trim() || 'Unnamed product';
  return r.product_unpicked ? `${label} (no product picked)` : label;
}

export type CoaProductGroup = {
  key: string;
  name: string;
  unpicked: boolean;
  rows: CoaDetailsRow[];
  /** how many of its orders gave details */
  given: number;
};

/** The rows grouped by product, in the order the list read them (products by SKU, an unpicked COA line last). */
export function coaDetailsByProduct(rows: readonly CoaDetailsRow[]): CoaProductGroup[] {
  const groups = new Map<string, CoaProductGroup>();
  for (const r of rows) {
    const key = String(r.product_key);
    let g = groups.get(key);
    if (!g) {
      g = { key, name: coaProductName(r), unpicked: !!r.product_unpicked, rows: [], given: 0 };
      groups.set(key, g);
    }
    g.rows.push(r);
    if (r.display_name != null) g.given++;
  }
  return [...groups.values()];
}

/** The rows of one product, or every row for `ALL_COA_PRODUCTS`. */
export const ALL_COA_PRODUCTS = 'all';
export function coaRowsFor(rows: readonly CoaDetailsRow[], productKey: string): CoaDetailsRow[] {
  return productKey === ALL_COA_PRODUCTS ? [...rows] : rows.filter(r => String(r.product_key) === productKey);
}

/** Orders (not rows: an order with COAs for two products counts once) and how many of them gave details. */
export function coaOrderCounts(rows: readonly CoaDetailsRow[]): { orders: number; given: number } {
  const seen = new Map<string, boolean>();
  for (const r of rows) seen.set(String(r.storefront_order_id), r.display_name != null);
  return { orders: seen.size, given: [...seen.values()].filter(Boolean).length };
}

const asTyped = (s: string) => ({ text: s });

export const COA_LAB_HEADERS = ['Product', 'Order', 'COA', 'Name on the COA', 'Website or email', 'Logo (300 x 300 PNG)', 'Paid'];

/**
 * The lab's sheet: one row per order and product, with what goes on the
 * COAs for it and nothing about the member (no ship-to name or email). The
 * COA column says how many: "2 × COA - R30" is two prints for that order, and
 * two COA lines for one product are both named there. An order with no details is listed with blank cells, so
 * the lab knows that COA prints plain. Every name is written as a text cell
 * (csv.ts `CsvText`), so a spreadsheet shows it exactly as typed ("007",
 * "01:30 PM", "TRUE" stay as they are); the product too.
 */
export function coaLabCsv(rows: CoaDetailsRow[], logoUrl: (key: string) => string): string {
  return toCsv([
    COA_LAB_HEADERS,
    ...rows.map(r => [
      asTyped(coaProductName(r)),
      r.order_number,
      r.coa_lines ?? '',
      r.display_name == null ? '' : asTyped(dbText(r.display_name)),
      r.contact ?? '',
      r.logo_key ? logoUrl(r.logo_key) : '',
      r.paid ? 'yes' : 'no',
    ]),
  ]);
}
