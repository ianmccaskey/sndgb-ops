import { describe, expect, test } from 'bun:test';
import { kitRemovalRequest, kitRemovalSummary } from '../src/lib/kitRemoval';

const lines = [
  { gbp: 138, label: 'NAD+ 1000', qty: 1 },
  { gbp: 132, label: 'KLOW 110', qty: 2 },
  { gbp: 140, label: 'T30', qty: 1.5 },
];

describe('taking kits off a p2collective.app order (1790110700)', () => {
  test('sends only the lines with kits to take off, as numbers', () => {
    expect(kitRemovalRequest(lines, { 138: '1', 132: '', 140: '0' })).toEqual({
      lines: [{ group_buy_product_id: 138, qty: 1 }],
      error: null,
    });
    expect(kitRemovalRequest(lines, { 132: '2', 140: '.5' }).lines).toEqual([
      { group_buy_product_id: 132, qty: 2 },
      { group_buy_product_id: 140, qty: 0.5 },
    ]);
    expect(kitRemovalRequest(lines, { 140: '1.5' }).lines).toEqual([{ group_buy_product_id: 140, qty: 1.5 }]);
  });

  test('refuses what the writer would refuse, before sending', () => {
    expect(kitRemovalRequest(lines, {}).error).toBe('Put how many kits come off next to a line.');
    expect(kitRemovalRequest(lines, { 132: '0.25' }).error).toBe('KLOW 110: take off a number of kits (a half kit as .5).');
    expect(kitRemovalRequest(lines, { 132: 'two' }).error).toBe('KLOW 110: take off a number of kits (a half kit as .5).');
    expect(kitRemovalRequest(lines, { 132: '-1' }).error).toBe('KLOW 110: take off a number of kits (a half kit as .5).');
    expect(kitRemovalRequest(lines, { 132: '3' }).error).toBe("KLOW 110: the order has 2, so 3 can't come off.");
    // a refused field sends nothing, even beside a good one
    expect(kitRemovalRequest(lines, { 138: '1', 132: '3' }).lines).toEqual([]);
  });

  test('says what came off in the order the database lists it', () => {
    expect(kitRemovalSummary([
      { group_buy_product_id: 138, name: 'NAD+ 1000', qty: 1 },
      { group_buy_product_id: 140, name: 'T30', qty: 0.5 },
    ])).toBe('1 × NAD+ 1000, 0.5 × T30');
    expect(kitRemovalSummary([{ group_buy_product_id: 9, name: null, qty: 2 }])).toBe('2 × line 9');
    expect(kitRemovalSummary([])).toBe('Kits');
  });
});
