import { spreadsheetWouldConvert, toCsv } from './csv';
import { dbText } from './dbText';

/**
 * What members asked to be printed on the COAs they bought (1790107200), as
 * Ops shows and exports them. p2collective.app collects them and the
 * database holds every rule; this only shapes rows for the COA Reports list,
 * the order sheet and the lab's CSV.
 */

/** One row of listCoaDetails: a live storefront order of the campaign that holds a COA line. */
export type CoaDetailsRow = {
  storefront_order_id: number;
  order_number: string;
  /** the member's ship-to name, for chasing details; never exported to the lab */
  contact_name: string | null;
  paid: boolean | null;
  /** "1 × COA - R30, 2 × COA - T60" */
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

const asTyped = (s: string) => (spreadsheetWouldConvert(s) ? { text: s } : s);

export const COA_LAB_HEADERS = ['Order', 'COA', 'Name on the COA', 'Website or email', 'Logo (300 x 300 PNG)', 'Paid'];

/**
 * The lab's sheet: what goes on each COA and nothing about the member (no
 * ship-to name or email). An order with no details is listed with blank
 * cells, so the lab knows that COA prints plain. A name a spreadsheet would
 * turn into a number or a date ("007", "3/4") is written so it shows as
 * typed (csv.ts `CsvText`).
 */
export function coaLabCsv(rows: CoaDetailsRow[], logoUrl: (key: string) => string): string {
  return toCsv([
    COA_LAB_HEADERS,
    ...rows.map(r => [
      r.order_number,
      r.coa_lines ?? '',
      r.display_name == null ? '' : asTyped(dbText(r.display_name)),
      r.contact ?? '',
      r.logo_key ? logoUrl(r.logo_key) : '',
      r.paid ? 'yes' : 'no',
    ]),
  ]);
}
