import { describe, expect, test } from 'bun:test';
import { csvCell, parseCsv, toCsv } from '../src/lib/csv';
import { COA_LAB_HEADERS, coaLabCsv, coaWebsiteHref, type CoaDetailsRow } from '../src/lib/coaDetails';

const row = (over: Partial<CoaDetailsRow>): CoaDetailsRow => ({
  storefront_order_id: 1, order_number: '2026-X-001', contact_name: 'Pat Member', paid: true, coa_lines: '1 × COA - R30',
  display_name: '#Acme Labs', contact: 'acme.com', contact_kind: 'website', logo_key: 'coa-logos/29/a.png', updated_at: null, ...over,
});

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
    // every name is a text cell, so a spreadsheet shows it as typed
    expect(rows[1]).toEqual(['2026-X-001', '1 × COA - R30', '="Acme Labs"', 'acme.com', 'https://cdn.example/coa-logos/29/a.png', 'yes']);
    expect(rows[2]).toEqual(['2026-X-002', '1 × COA - R30', '', '', '', 'no']);
    // a digit-only name keeps its leading zeros: the '#' guard is stripped, never the zeros
    expect(rows[3].slice(2, 5)).toEqual(['="007"', 'sales@acme.com', '']);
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

  test('only a website links, with a scheme added when none was typed', () => {
    expect(coaWebsiteHref('acme.com', 'website')).toBe('https://acme.com');
    expect(coaWebsiteHref('http://acme.com/x', 'website')).toBe('http://acme.com/x');
    expect(coaWebsiteHref('sales@acme.com', 'email')).toBeNull();
    expect(coaWebsiteHref(null, null)).toBeNull();
  });
});
