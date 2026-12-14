import { describe, expect, test } from 'bun:test';
import { groupOrderPackages, packageItemsText, packageKits, packageLinesText } from '../src/lib/orderPackages';
import type { LineSum, PackageRow } from '../src/lib/orderPackages';

const row = (order_number: string, box_key: string | null, lines: [string, number | string, string?][]): PackageRow => ({
  id: Number(order_number.split('-').pop()), order_number, box_key,
  direct_outstanding_json: lines.map(([sku, qty, vendor]) => ({ sku, qty, vendor: vendor ?? 'YUAN-TAI' })),
});

describe('Fulfillment: one row per package', () => {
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
    const g = groupOrderPackages(rows);
    expect(g).toHaveLength(1);
    expect(g[0].lead.order_number).toBe('E2-001');
    expect(g[0].members.map(m => m.order_number)).toEqual(['E2-001', 'E2-047', 'E2-138', 'E2-226', 'E2-268', 'E2-380']);
    expect(packageItemsText(g[0].members)).toBe('KLOW110 (1); R30 (10); T30 (20); T60 (25)');
  });

  test('orders with no box key stay apart, even with the same customer', () => {
    // base44, manual and ships-alone orders have no box_key
    const g = groupOrderPackages([row('SUP-119', null, [['A', 50]]), row('SUP-198', null, [['A', 50]])]);
    expect(g.map(x => x.members.map(m => m.order_number))).toEqual([['SUP-119'], ['SUP-198']]);
  });

  test('each package keeps the place its first order had in the queue', () => {
    const g = groupOrderPackages([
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

  test("the tabs we pack sum each product across a package's orders", () => {
    // E2-015's member: seven add-ons to one address, one row on Ready to pack
    type Ready = PackageRow & { packable_json: LineSum[] };
    const ready = (order_number: string, lines: [string, number | string][]): Ready => ({
      id: Number(order_number.split('-').pop()), order_number, box_key: 'k-reyes',
      packable_json: lines.map(([sku, qty]) => ({ sku, qty })),
    });
    const g = groupOrderPackages([
      ready('E2-019', [['T100', '5.00']]),
      ready('E2-015', [['T30', '5.00']]),
      ready('E2-024', [['T60', '5.00']]),
      ready('E2-026', [['R30', '5.00']]),
      ready('E2-028', [['Buffered NAD+ 1000', '2.00'], ['T30', '0.5']]),
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].lead.order_number).toBe('E2-015');
    expect(packageLinesText(g[0].members, m => m.packable_json))
      .toBe('Buffered NAD+ 1000 (2); R30 (5); T100 (5); T30 (5.5); T60 (5)');
  });

  test('an order with nothing left of a product adds nothing, and missing lines read as none', () => {
    expect(packageLinesText<{ l: LineSum[] | null }>(
      [{ l: [{ sku: 'T30', qty: '0' }] }, { l: null }, { l: [{ sku: 'R30', qty: 1 }] }], m => m.l,
    )).toBe('R30 (1)');
  });

  test('a narrower key keeps orders that can be packed now apart from those that cannot', () => {
    // the All tab: E2-001 shipped, its add-ons still to pack
    type AllRow = PackageRow & { packNow: boolean };
    const all = (order_number: string, packNow: boolean): AllRow => ({
      id: Number(order_number.split('-').pop()), order_number, box_key: 'k', packNow,
    });
    const g = groupOrderPackages([all('E2-001', false), all('E2-047', true), all('E2-138', true), all('E2-200', false)],
      r => `${r.box_key}:${r.packNow ? 'pack' : 'other'}`);
    expect(g.map(x => x.members.map(m => m.order_number))).toEqual([['E2-001', 'E2-200'], ['E2-047', 'E2-138']]);
    // a row with no box key stays alone whatever the key says
    expect(groupOrderPackages([{ id: 1, order_number: 'A', box_key: null }, { id: 2, order_number: 'B', box_key: null }], () => 'same'))
      .toHaveLength(2);
  });
});
