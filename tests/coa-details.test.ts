import { describe, expect, test } from 'bun:test';
import { csvCell, parseCsv, toCsv } from '../src/lib/csv';
import {
  ALL_COA_PRODUCTS, COA_LAB_HEADERS, coaDetailsByProduct, coaLabCsv, coaOrderCounts, coaProductName, coaRowsFor, coaWebsiteHref, type CoaDetailsRow,
} from '../src/lib/coaDetails';

const row = (over: Partial<CoaDetailsRow>): CoaDetailsRow => ({
  storefront_order_id: 1, order_number: '2026-X-001', contact_name: 'Pat Member', paid: true,
  product_key: 'line:144', product_label: '#R30', product_sku: 'R30', product_unpicked: false, coa_lines: '1 × COA - R30',
  display_name: '#Acme Labs', contact: 'acme.com', contact_kind: 'website', logo_key: 'coa-logos/29/a.png', updated_at: null, ...over,
});

// listCoaDetails as live campaign 30 returns it (2026-12-07): products by SKU, one row per order and product,
// 2026-E2-052 under R30 and T30, an unpicked COA line last
const live: CoaDetailsRow[] = [
  row({ storefront_order_id: 11, order_number: '2026-E2-011' }),
  row({ storefront_order_id: 52, order_number: '2026-E2-052' }),
  row({ storefront_order_id: 4, order_number: '2026-E2-004', product_key: 'line:140', product_label: '#T30', product_sku: 'T30', coa_lines: '1 × COA - T30', display_name: null }),
  row({ storefront_order_id: 52, order_number: '2026-E2-052', product_key: 'line:140', product_label: '#T30', product_sku: 'T30', coa_lines: '1 × COA - T30' }),
  row({ storefront_order_id: 47, order_number: '2026-ZZT-001', product_key: 'coa:119', product_label: '#COA - Elora 10', product_sku: 'COA - Elora 10', product_unpicked: true, coa_lines: '1 × COA - Elora 10', display_name: null }),
];

describe('COA details for the lab (1790107200)', () => {
  test('a cell a spreadsheet would run as a formula is kept as text', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Acme, Inc.')).toBe('"Acme, Inc."');
    expect(csvCell(null)).toBe('');
    expect(csvCell('plain')).toBe('plain');
  });

  test('the sheet carries what goes on each COA and nothing about the member', () => {
    const text = coaLabCsv([
      row({}),
      row({ order_number: '2026-X-002', display_name: null, contact: null, contact_kind: null, logo_key: null, paid: null }),
      row({ order_number: '2026-X-003', display_name: '#007', contact: 'sales@acme.com', contact_kind: 'email', logo_key: null, paid: false }),
    ], k => `https://cdn.example/${k}`);
    expect(text).not.toContain('Pat Member');
    const { rows, error } = parseCsv(text);
    expect(error).toBeNull();
    expect(rows[0]).toEqual(COA_LAB_HEADERS);
    // every name (and the product) is a text cell, so a spreadsheet shows it as typed
    expect(rows[1]).toEqual(['="R30"', '2026-X-001', '1 × COA - R30', '="Acme Labs"', 'acme.com', 'https://cdn.example/coa-logos/29/a.png', 'yes']);
    expect(rows[2]).toEqual(['="R30"', '2026-X-002', '1 × COA - R30', '', '', '', 'no']);
    // a digit-only name keeps its leading zeros: the '#' guard is stripped, never the zeros
    expect(rows[3].slice(3, 6)).toEqual(['="007"', 'sales@acme.com', '']);
    expect(toCsv([['a']]).endsWith('\r\n')).toBe(true);
  });

  test('a text cell is a constant string a spreadsheet shows as typed, quotes and all', () => {
    for (const v of ['007', '01:30 PM', 'TRUE', '3/4', '1E5', 'Jan 2026', 'Acme Labs']) {
      expect(parseCsv(csvCell({ text: v })).rows[0][0]).toBe(`="${v}"`);
    }
    // ="a""b" once the CSV quoting is undone: the formula string holds a"b and cannot end early
    expect(parseCsv(csvCell({ text: 'a"b' })).rows[0][0]).toBe('="a""b"');
    expect(parseCsv(csvCell({ text: '7" & HYPERLINK("x") & "' })).rows[0][0]).toBe('="7"" & HYPERLINK(""x"") & """');
  });

  test('grouped by the product each COA is for, in the order the list read them; an order with two shows under each', () => {
    const groups = coaDetailsByProduct(live);
    expect(groups.map(g => [g.key, g.name, g.rows.map(r => r.order_number), g.given])).toEqual([
      ['line:144', 'R30', ['2026-E2-011', '2026-E2-052'], 2],
      ['line:140', 'T30', ['2026-E2-004', '2026-E2-052'], 1],
      ['coa:119', 'COA - Elora 10 (no product picked)', ['2026-ZZT-001'], 0],
    ]);
    expect(groups[2].unpicked).toBe(true);
    expect(coaProductName({ product_label: null, product_unpicked: false })).toBe('Unnamed product');
  });

  test('two of a COA, or two COA lines for one product, stay one row that names them all', () => {
    const t = parseCsv(coaLabCsv([row({ coa_lines: '2 × COA - R30, 1 × COA - R30 endotoxin' })], k => k)).rows;
    expect(t).toHaveLength(2);
    expect(t[1][2]).toBe('2 × COA - R30, 1 × COA - R30 endotoxin');
  });

  test('the filter narrows rows to one product; counts are orders, not rows', () => {
    expect(coaRowsFor(live, ALL_COA_PRODUCTS)).toHaveLength(5);
    expect(coaRowsFor(live, 'line:140').map(r => r.order_number)).toEqual(['2026-E2-004', '2026-E2-052']);
    expect(coaRowsFor(live, 'line:999')).toEqual([]);
    // 2026-E2-052 holds two COAs but is one order
    expect(coaOrderCounts(live)).toEqual({ orders: 4, given: 2 });
    expect(coaOrderCounts(coaRowsFor(live, 'line:140'))).toEqual({ orders: 2, given: 1 });
    // the sheet for one product is that product's rows only
    const t30 = parseCsv(coaLabCsv(coaRowsFor(live, 'line:140'), k => k)).rows;
    expect(t30.slice(1).map(r => [r[0], r[1]])).toEqual([['="T30"', '2026-E2-004'], ['="T30"', '2026-E2-052']]);
  });

  test('only a website links, with a scheme added when none was typed', () => {
    expect(coaWebsiteHref('acme.com', 'website')).toBe('https://acme.com');
    expect(coaWebsiteHref('http://acme.com/x', 'website')).toBe('http://acme.com/x');
    expect(coaWebsiteHref('sales@acme.com', 'email')).toBeNull();
    expect(coaWebsiteHref(null, null)).toBeNull();
  });
});
