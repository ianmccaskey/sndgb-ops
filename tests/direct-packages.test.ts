import { describe, expect, test } from 'bun:test';
import { groupDirectPackages, packageItemsText, packageKits } from '../src/lib/directPackages';
import type { DirectRow } from '../src/lib/directPackages';

const row = (order_number: string, box_key: string | null, lines: [string, number | string, string?][]): DirectRow => ({
  id: Number(order_number.split('-').pop()), order_number, box_key,
  direct_outstanding_json: lines.map(([sku, qty, vendor]) => ({ sku, qty, vendor: vendor ?? 'YUAN-TAI' })),
});

describe('the Direct ship tab: one row per package', () => {
  test("a member's order and its add-ons to one address are one row, led by the earliest number", () => {
    // 2026-E2-001 and five add-on payments: six rows before 1790110800
    const rows = [
      row('E2-380', 'k918', [['KLOW110', 1], ['T60', 5]]),
      row('E2-001', 'k918', [['T60', 2]]),
      row('E2-047', 'k918', [['T60', 5]]),
      row('E2-138', 'k918', [['T60', 3]]),
      row('E2-226', 'k918', [['T30', 10], ['T60', 10]]),
      row('E2-268', 'k918', [['R30', 10], ['T30', 10]]),
    ];
    const g = groupDirectPackages(rows);
    expect(g).toHaveLength(1);
    expect(g[0].lead.order_number).toBe('E2-001');
    expect(g[0].members.map(m => m.order_number)).toEqual(['E2-001', 'E2-047', 'E2-138', 'E2-226', 'E2-268', 'E2-380']);
    expect(packageItemsText(g[0].members)).toBe('KLOW110 (1); R30 (10); T30 (20); T60 (25)');
  });

  test('orders with no box key stay apart, even with the same customer', () => {
    // base44, manual and ships-alone orders have no box_key
    const g = groupDirectPackages([row('SUP-119', null, [['A', 50]]), row('SUP-198', null, [['A', 50]])]);
    expect(g.map(x => x.members.map(m => m.order_number))).toEqual([['SUP-119'], ['SUP-198']]);
  });

  test('each package keeps the place its first order had in the queue', () => {
    const g = groupDirectPackages([
      row('E2-009', null, [['A', 1]]),
      row('E2-020', 'k2', [['A', 1]]),
      row('E2-011', null, [['A', 1]]),
      row('E2-003', 'k2', [['A', 1]]),
    ]);
    expect(g.map(x => x.lead.order_number)).toEqual(['E2-009', 'E2-003', 'E2-011']);
    expect(g.map(x => x.key)).toEqual(['order:9', 'box:k2', 'order:11']);
  });

  test('split kits add up exactly, and quantities arrive as text', () => {
    const kits = packageKits([row('E2-1', 'k', [['T60', '0.5'], ['T60', '0.10']]), row('E2-2', 'k', [['T60', '1.20']])]);
    expect(kits).toEqual([{ vendor: 'YUAN-TAI', items: [{ sku: 'T60', qty: 1.8 }] }]);
  });

  test('each vendor is named when more than one ships the package', () => {
    const text = packageItemsText([
      row('E2-1', 'k', [['T60', 2, 'YUAN-TAI'], ['X1', 1, 'ACME']]),
      row('E2-2', 'k', [['T60', 1, 'YUAN-TAI'], ['Z', 1, '']]),
    ]);
    expect(text).toBe('No vendor set: Z (1) · ACME: X1 (1) · YUAN-TAI: T60 (3)');
  });

  test('nothing outstanding reads as nothing', () => {
    expect(packageItemsText([{ id: 1, order_number: 'E2-1', direct_outstanding_json: null }])).toBe('');
  });
});
