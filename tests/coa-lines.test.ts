import { describe, expect, test } from 'bun:test';
import { coaPlacement, coaPlacements, coaProductFromSku } from '../src/lib/coaLines';

type Row = { id: number | string; for: number | string | null; sku: string; coa?: boolean };
const place = (rows: Row[]) => coaPlacements(rows, r => r.id, r => r.for);

describe('coaPlacements', () => {
  test('a COA right after its product, and its siblings after it, are drawn under it', () => {
    const rows: Row[] = [
      { id: 1, for: null, sku: 'Elora 10' },
      { id: 5, for: 1, sku: 'COA Endo Elora' },
      { id: 6, for: 1, sku: 'COA M&P ELORA' },
      { id: 2, for: null, sku: 'R30' },
      { id: 7, for: '2', sku: 'COA - R30' },
    ];
    expect(place(rows)).toEqual(['product', 'under', 'under', 'product', 'under']);
  });

  test('an order with the COA but not its product: the COA stands alone', () => {
    const rows: Row[] = [
      { id: 3, for: null, sku: 'R40' },
      { id: 9, for: 3, sku: 'COA - R40' },
      { id: 10, for: 4, sku: 'COA - T40' },
    ];
    expect(place(rows)).toEqual(['product', 'under', 'alone']);
  });

  test('a COA at the top, or after another product, is never drawn under that product', () => {
    expect(place([{ id: 10, for: 4, sku: 'COA - T40' }])).toEqual(['alone']);
    expect(place([{ id: 2, for: null, sku: 'R30' }, { id: 10, for: 4, sku: 'COA - T40' }])).toEqual(['product', 'alone']);
  });

  test('a COA line with no product named (older than 1790109000) is drawn as a row of its own', () => {
    expect(coaPlacement([{ id: 8, for: null, sku: 'COA - Elora 10' }], 0, r => r.id, r => r.for)).toBe('product');
    expect(coaPlacement([{ id: 8, for: '', sku: 'COA - Elora 10' }], 0, r => r.id, r => r.for)).toBe('product');
  });
});

describe('coaProductFromSku', () => {
  const lines: Row[] = [
    { id: 1, for: null, sku: 'Elora 10' },
    { id: 2, for: null, sku: 'R30' },
    { id: 3, for: 2, sku: 'COA - R30', coa: true },
    { id: 4, for: null, sku: 'GHK50/KPV20' },
  ];
  const pick = (sku: string) => coaProductFromSku(sku, lines, l => l.sku, l => l.coa === true)?.id ?? null;

  test('the line its SKU names, as the database fills it in', () => {
    expect(pick('COA - R30')).toBe(2);
    expect(pick('coa-elora 10')).toBe(1);
    expect(pick('COA  -  r30 ')).toBe(2);
  });

  test('nothing when the SKU names no line: the operator picks', () => {
    expect(pick('COA GHK/KPV')).toBeNull();
    expect(pick('COA M&P ELORA')).toBeNull();
    expect(pick('COA')).toBeNull();
  });

  test('never a COA line', () => {
    expect(coaProductFromSku('COA - COA - R30', lines, l => l.sku, l => l.coa === true)).toBeNull();
  });
});
