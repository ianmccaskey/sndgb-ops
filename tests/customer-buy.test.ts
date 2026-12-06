import { describe, expect, test } from 'bun:test';
import { isLiveOrder, summarizeCustomerBuy } from '../src/lib/customerBuy';
import type { BuyLine, BuyOrder } from '../src/lib/customerBuy';

const line = (o: Partial<BuyLine> & { sku: string; qty: number | string }): BuyLine => ({
  product_id: o.sku, name: o.sku, shipped: 0, direct: false, direct_fulfilled: false, digital: false, ...o,
});
const order = (o: Partial<BuyOrder> & { order_number: string; lines: BuyLine[] }): BuyOrder => ({
  id: o.order_number, status: 'paid', placed_at: null, is_this: false, same_box: true, same_address: true,
  ships_to: '1 Main St, Medley, FL', hold_shipping: false, recon_status: 'matched',
  due_usd: 0, received_usd: 0, pending_payment_count: 0, ...o,
});

describe("one customer's whole buy", () => {
  test('adds each product up across the live orders and says which orders hold it', () => {
    const b = summarizeCustomerBuy([
      order({ order_number: 'E2-005', is_this: true, due_usd: '728.89', received_usd: '728.89', lines: [line({ sku: 'T30', qty: '6' })] }),
      order({ order_number: 'E2-008', due_usd: '335.00', received_usd: '335.00', lines: [line({ sku: 'T30', qty: 2 }), line({ sku: 'R10', qty: '4' })] }),
    ]);
    expect(b.live.map(o => o.order_number)).toEqual(['E2-005', 'E2-008']);
    expect(b.products.map(p => [p.sku, p.qty])).toEqual([['R10', 4], ['T30', 8]]);
    expect(b.products.find(p => p.sku === 'T30')!.byOrder).toEqual([{ orderNumber: 'E2-005', qty: 6 }, { orderNumber: 'E2-008', qty: 2 }]);
    expect(b.kits).toBe(12);
    expect(b.dueUsd).toBe(1063.89);
    expect(b.receivedUsd).toBe(1063.89);
  });

  test('a cancelled or refunded order is listed apart and adds nothing', () => {
    const b = summarizeCustomerBuy([
      order({ order_number: 'E2-005', lines: [line({ sku: 'T30', qty: 1 })], due_usd: 10 }),
      order({ order_number: 'E2-006', status: 'cancelled', lines: [line({ sku: 'T30', qty: 5 })], due_usd: 50 }),
      order({ order_number: 'E2-007', status: 'refunded', lines: [line({ sku: 'R10', qty: 5 })] }),
    ]);
    expect(b.cancelled.map(o => o.order_number)).toEqual(['E2-006', 'E2-007']);
    expect(b.products.map(p => [p.sku, p.qty])).toEqual([['T30', 1]]);
    expect(b.dueUsd).toBe(10);
    expect(isLiveOrder('Cancelled')).toBe(false);
    expect(isLiveOrder('payment_submitted')).toBe(true);
  });

  test('sent counts boxed units, and a vendor-direct line only once the vendor shipped it', () => {
    const b = summarizeCustomerBuy([
      order({ order_number: 'A', lines: [line({ sku: 'T30', qty: 6, shipped: 4 }), line({ sku: 'L5', qty: 2, direct: true, direct_fulfilled: true })] }),
      order({ order_number: 'B', lines: [line({ sku: 'T30', qty: 2, shipped: 9 }), line({ sku: 'L5', qty: 3, direct: true })] }),
    ]);
    const t30 = b.products.find(p => p.sku === 'T30')!;
    expect(t30.sent).toBe(6); // 4 + min(9, 2): a box never counts more than the line holds
    const l5 = b.products.find(p => p.sku === 'L5')!;
    expect([l5.qty, l5.sent, l5.directQty]).toEqual([5, 2, 5]);
    expect(b.sentKits).toBe(8);
  });

  test('COA reports are digital: ordered, never sent, listed after the kits and not counted as kits', () => {
    const b = summarizeCustomerBuy([
      order({ order_number: 'A', lines: [line({ sku: 'COA - T30', qty: 1, digital: true }), line({ sku: 'T30', qty: 1 })] }),
    ]);
    expect(b.products.map(p => p.sku)).toEqual(['T30', 'COA - T30']);
    expect(b.products[1].sent).toBe(0);
    expect(b.kits).toBe(1);
  });

  test('half kits and cents add up without float drift', () => {
    const b = summarizeCustomerBuy([
      order({ order_number: 'A', due_usd: '0.10', lines: [line({ sku: 'T30', qty: '0.5' })] }),
      order({ order_number: 'B', due_usd: '0.20', lines: [line({ sku: 'T30', qty: '1.5' }), line({ sku: 'X', qty: 0 })] }),
    ]);
    expect(b.dueUsd).toBe(0.3);
    expect(b.products.map(p => [p.sku, p.qty])).toEqual([['T30', 2]]);
  });
});
