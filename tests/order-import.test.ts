// The shared order import (src/lib/orderImport.ts): the Import button and the
// auto-import pass run this one function. Fake actions record every call, so
// these tests pin the ORDER of writes and what is never written.
import { describe, expect, test } from 'bun:test';
import { runOrderImport, type ImportEnv, type ImportHooks, type PreparedImport } from '../src/lib/orderImport';
import type { ParsedOrder } from '../src/lib/parseOrderImport';

const D1 = 'a'.repeat(32);
const D2 = 'b'.repeat(32);
const HASH = '0x' + '1'.repeat(64);

function order(n: string, over: Partial<ParsedOrder> = {}): ParsedOrder {
  return {
    orderNumber: n, externalId: null, customerName: 'Member', email: null, phone: null, discord: null,
    groupBuyName: null, status: 'paid', paymentRail: 'eth',
    addressLine1: null, addressLine2: null, city: null, stateCode: null, postalCode: null,
    subtotal: 100, tip: 0, adminFee: 0, shippingFee: 0, shippingInsurance: 0, processorFee: 0, total: 100,
    placedAt: null, items: [{ sku: 'SKU1', qty: 1 }], payments: [], customerNote: null, adminNote: null, receivedAmount: null,
    raw: { source: 'storefront', storefront_order_id: String(Number(n.slice(-3)) || 1) },
    ...over,
  };
}

type Call = { name: string; p: Record<string, unknown> };

function fakeEnv(over: Partial<Record<keyof ImportEnv, (p: Record<string, unknown>) => Promise<unknown>>> = {}) {
  const calls: Call[] = [];
  let id = 100;
  const act = (name: keyof ImportEnv, fn: (p: Record<string, unknown>) => Promise<unknown>) =>
    async (p: Record<string, unknown>) => { calls.push({ name, p }); return (over[name] ?? fn)(p); };
  const env: ImportEnv = {
    actor: 'Ian (auto-import)',
    claimLease: act('claimLease', async () => [{ token: 'tok-1', holder: 'Ian', trigger: 't' }]),
    renewLease: act('renewLease', async () => [{ group_buy_id: 14 }]),
    finishRun: act('finishRun', async () => [{ finished: true }]),
    recordDigests: act('recordDigests', async () => [{ recorded: 1 }]),
    upsertOrder: act('upsertOrder', async () => [{ id: ++id }]),
    upsertItem: act('upsertItem', async () => [{ id: 1 }]),
    pruneItems: act('pruneItems', async () => []),
    importPayments: act('importPayments', async () => [{ hashes_added: 1, skipped: '[]' }]),
    noteClaimConflict: act('noteClaimConflict', async () => []),
    syncMemberCredit: act('syncMemberCredit', async () => [{ order_id: id, credit_usd: '0.00', changed: false }]),
    syncRejectedClaims: act('syncRejectedClaims', async () => [{ id: 9 }]),
    releaseCancelled: act('releaseCancelled', async () => []),
    syncStatus: act('syncStatus', async () => [{ id: 7 }]),
    cancelUnlessMoney: act('cancelUnlessMoney', async () => [{ outcome: 'cancelled', payments: 0, statuses: null }]),
    recordFailure: act('recordFailure', async () => []),
    autoResolve: act('autoResolve', async () => []),
  };
  return { env: () => env, calls, names: () => calls.map(c => c.name) };
}

function hooks(prepared: PreparedImport, over: Partial<ImportHooks> = {}): ImportHooks {
  return { trigger: 'auto-import', prepare: async () => prepared, checked: true, audit: true, sleep: async () => {}, ...over };
}

describe('the import lease', () => {
  test('a lease held elsewhere refuses the run before anything is read or written', async () => {
    const f = fakeEnv({ claimLease: async () => [{ token: null, holder: 'Paige', trigger: 'Import button', claimed_at: '2026-12-01T10:00:00Z' }] });
    let prepared = false;
    const out = await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001')], cancellations: [] }, { prepare: async () => { prepared = true; return { orders: [], cancellations: [] }; } }));
    expect(out.refused).toContain('Import button by Paige');
    expect(prepared).toBe(false);
    expect(f.names()).toEqual(['claimLease']);
    expect(out.wrote).toBe(false);
  });

  test('the button waits for a held lease, then runs', async () => {
    let tries = 0;
    let clock = 0;
    const f = fakeEnv({ claimLease: async () => (++tries < 3 ? [{ token: null, holder: 'Ian (auto-import)', trigger: 'auto-import' }] : [{ token: 'tok-2' }]) });
    const waited: string[] = [];
    const out = await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001')], cancellations: [] }, {
      trigger: 'Import button', waitForLeaseMs: 60_000, now: () => clock, sleep: async ms => { clock += ms; },
      onWaiting: h => waited.push(h.holder),
    }));
    expect(out.refused).toBeNull();
    expect(waited).toEqual(['Ian (auto-import)', 'Ian (auto-import)']);
    expect(f.names().filter(n => n === 'upsertOrder')).toHaveLength(1);
    expect(f.calls.find(c => c.name === 'finishRun')?.p.token).toBe('tok-2');
  });

  test('a run that stalls mid-order past the takeover writes nothing more once it wakes', async () => {
    let clock = 0;
    let takenOver = false;
    const f = fakeEnv({
      // the first item write is where the tab falls asleep for 6 minutes,
      // and another tab takes the lease meanwhile
      upsertItem: async () => { clock += 6 * 60_000; takenOver = true; return [{ id: 1 }]; },
      renewLease: async () => (takenOver ? [] : [{ group_buy_id: 14 }]),
    });
    const out = await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { items: [{ sku: 'SKU1', qty: 1 }, { sku: 'SKU2', qty: 1 }], payments: [{ kind: 'receipt', value: 'zelle-123', method: 'zelle' }] }), order('2026-T-002')],
      cancellations: [],
    }, { now: () => clock }));
    const n = f.names();
    // after the stall: one renewal attempt, refused — no second item, no prune, no payment, no next order
    expect(n.slice(n.indexOf('upsertItem') + 1)).toEqual(['renewLease', 'finishRun']);
    expect(f.calls.find(c => c.name === 'finishRun')!.p.checked).toBe('false');
    expect(out.results.some(r => r.message.startsWith('Stopped: this run lost its turn'))).toBe(true);
    expect(out.results.find(r => r.orderNumber === '2026-T-001')?.ok).toBe(false);
  });

  test('a failure-recorder retry after a stall past the takeover never reaches the basin', async () => {
    let clock = 0;
    let takenOver = false;
    let recorded = 0;
    const f = fakeEnv({
      importPayments: async () => [{ hashes_added: 0, skipped: JSON.stringify([{ hash: HASH, order_number: '2026-T-007', status: 'verified', same_order: false }]) }],
      // the first attempt fails in transit and the tab sleeps 6 minutes before the retry
      recordFailure: async () => { recorded++; clock += 6 * 60_000; takenOver = true; throw new Error('network error'); },
      renewLease: async () => (takenOver ? [] : [{ group_buy_id: 14 }]),
    });
    await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { payments: [{ kind: 'tx_hash', value: HASH, method: 'eth' }] }), order('2026-T-002')],
      cancellations: [],
    }, { now: () => clock }));
    expect(recorded).toBe(1);
    // and the next order is never written
    expect(f.calls.filter(c => c.name === 'upsertOrder').map(c => c.p.order_number)).toEqual(['2026-T-001']);
    expect(f.calls.find(c => c.name === 'finishRun')!.p.checked).toBe('false');
  });

  test('a lease lost mid-run stops before the next order and leaves the look unrecorded', async () => {
    let clock = 0;
    const f = fakeEnv({
      renewLease: async () => [],
      // each order takes 40 s, so the second needs a renewal
      upsertOrder: async () => { clock += 40_000; return [{ id: 1 }]; },
    });
    const out = await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001'), order('2026-T-002')], cancellations: [] }, { now: () => clock }));
    expect(f.names().filter(n => n === 'upsertOrder')).toHaveLength(1);
    const fin = f.calls.find(c => c.name === 'finishRun')!.p;
    expect(fin.checked).toBe('false');
    expect(out.results.find(r => r.orderNumber === '2026-T-002')?.message).toContain('lost its turn');
    // a broadcast row is never recorded in the failure basin
    expect(f.calls.filter(c => c.name === 'recordFailure').map(c => c.p.order_number)).not.toContain('2026-T-002');
  });
});

describe('one run', () => {
  test('releases come first, then orders, then cancellations; clean storefront rows record their digest', async () => {
    const f = fakeEnv();
    const out = await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { sourceDigest: D1 })],
      cancellations: [{ orderNumber: '2026-T-002', status: 'cancelled', sourceStatus: 'cancelled', source: 'storefront', storefrontOrderId: '2', sourceDigest: D2 }],
      releases: [{ orderNumber: '2026-T-009', rejected: [{ kind: 'tx_hash', value: HASH, reason: 'nope' }] }],
    }));
    const n = f.names();
    expect(n.indexOf('syncRejectedClaims')).toBeLessThan(n.indexOf('upsertOrder'));
    expect(n.indexOf('upsertOrder')).toBeLessThan(n.indexOf('syncStatus'));
    expect(n.indexOf('recordDigests')).toBeLessThan(n.indexOf('finishRun'));
    const dig = JSON.parse(String(f.calls.find(c => c.name === 'recordDigests')!.p.rows));
    expect(dig).toEqual([{ id: '1', digest: D1 }, { id: '2', digest: D2 }]);
    const fin = f.calls.find(c => c.name === 'finishRun')!.p;
    expect(fin).toMatchObject({ imported: 'true', checked: 'true', audit: 'true', token: 'tok-1', actor: 'Ian (auto-import)' });
    expect(JSON.parse(String(fin.summary))).toMatchObject({ imported: 1, cancelled: 1, released: 1, held: 0, failed: 0 });
    expect(out.needsYou).toEqual([]);
    expect(out.wrote).toBe(true);
  });

  test('a held order is never written, never recorded as a failure, and records no digest', async () => {
    const f = fakeEnv();
    const out = await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { sourceDigest: D1 }), order('2026-T-002', { sourceDigest: D2 })],
      cancellations: [],
      held: [{ orderNumber: '2026-T-003', reason: 'claims on several rails' }],
    }, { screen: async n => (n === '2026-T-001' ? 'tx is pending on 2026-T-007 here' : null) }));
    expect(f.calls.filter(c => c.name === 'upsertOrder').map(c => c.p.order_number)).toEqual(['2026-T-002']);
    expect(f.names()).not.toContain('recordFailure');
    const dig = JSON.parse(String(f.calls.find(c => c.name === 'recordDigests')!.p.rows));
    expect(dig).toEqual([{ id: '2', digest: D2 }]);
    expect(out.needsYou.map(n => n.orderNumber)).toEqual(['2026-T-003', '2026-T-001']);
    const fin = f.calls.find(c => c.name === 'finishRun')!.p;
    expect(JSON.parse(String(fin.needs_you)).map((n: { orderNumber: string }) => n.orderNumber)).toEqual(['2026-T-003', '2026-T-001']);
    expect(JSON.parse(String(fin.summary))).toMatchObject({ imported: 1, held: 2 });
  });

  test('a release alone never closes a failure: only an order or cancellation that ran ok does', async () => {
    const f = fakeEnv({ autoResolve: async () => [] });
    await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { sourceDigest: D1 })],
      cancellations: [],
      releases: [
        { orderNumber: '2026-T-003', rejected: [{ kind: 'tx_hash', value: HASH, reason: 'nope' }] },
        { orderNumber: '2026-T-009', rejected: [{ kind: 'receipt', value: 'zelle-1', reason: 'nope' }] },
      ],
      // held before the run (shared hash) — its release still runs
      held: [{ orderNumber: '2026-T-003', reason: 'shared hash' }],
    }));
    expect(f.calls.filter(c => c.name === 'syncRejectedClaims').map(c => c.p.order_number)).toEqual(['2026-T-003', '2026-T-009']);
    expect(JSON.parse(String(f.calls.find(c => c.name === 'autoResolve')!.p.order_numbers))).toEqual(['2026-T-001']);
  });

  test('a screen that cannot answer holds the row (fail closed)', async () => {
    const f = fakeEnv();
    const out = await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001')], cancellations: [] }, { screen: async () => { throw new Error('boom'); } }));
    expect(f.names()).not.toContain('upsertOrder');
    expect(out.needsYou[0].reason).toContain("couldn't check it");
  });

  test('the pass cancels through the guarded call; a copy holding money is held, never cancelled', async () => {
    const f = fakeEnv({ cancelUnlessMoney: async p => (p.order_number === '2026-T-002' ? [{ outcome: 'held', payments: 1, statuses: 'verified' }]
      : p.order_number === '2026-T-004' ? [{ outcome: 'held_cancelled', payments: 1, statuses: 'pending' }] : [{ outcome: 'cancelled' }]) });
    const out = await runOrderImport(14, f.env, hooks({
      orders: [],
      cancellations: [
        { orderNumber: '2026-T-002', status: 'cancelled', sourceStatus: 'cancelled', source: 'storefront', storefrontOrderId: '2', sourceDigest: D2 },
        { orderNumber: '2026-T-003', status: 'cancelled', sourceStatus: 'cancelled', source: 'storefront', storefrontOrderId: '3', sourceDigest: D1 },
        { orderNumber: '2026-T-004', status: 'cancelled', sourceStatus: 'cancelled', source: 'storefront', storefrontOrderId: '4', sourceDigest: D2 },
      ],
    }, { cancelUnlessMoney: true }));
    expect(f.names()).not.toContain('syncStatus');
    expect(out.needsYou.map(n => n.orderNumber)).toEqual(['2026-T-002', '2026-T-004']);
    expect(out.needsYou[0].reason).toContain('1 payment(s) on it (verified)');
    // already cancelled here yet holding money: never settled as clean
    expect(out.needsYou[1].reason).toContain('outside reconciliation');
    // only the cancelled one is settled
    expect(JSON.parse(String(f.calls.find(c => c.name === 'recordDigests')!.p.rows))).toEqual([{ id: '3', digest: D1 }]);
    expect(out.counts).toMatchObject({ cancelled: 1, held: 2 });
  });

  test('the button keeps syncOrderStatus for cancellations', async () => {
    const f = fakeEnv();
    await runOrderImport(14, f.env, hooks({
      orders: [],
      cancellations: [{ orderNumber: '2026-T-002', status: 'cancelled', sourceStatus: 'cancelled', source: 'storefront', storefrontOrderId: '2', sourceDigest: D2 }],
    }, { checked: false, audit: false }));
    expect(f.names()).toContain('syncStatus');
    expect(f.names()).not.toContain('cancelUnlessMoney');
  });

  test('a renewal that answers late proves nothing: it is renewed again before the write', async () => {
    let clock = 0;
    let renewals = 0;
    const f = fakeEnv({
      // the first renewal's answer arrives 6 minutes after it was sent
      renewLease: async () => { renewals++; if (renewals === 1) clock += 6 * 60_000; return renewals === 1 ? [{ group_buy_id: 14 }] : []; },
      upsertOrder: async () => { clock += 40_000; return [{ id: 1 }]; },
    });
    await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001')], cancellations: [] }, { now: () => clock }));
    // the item write waited for a second renewal, which found the lease taken over
    expect(renewals).toBe(2);
    expect(f.names()).not.toContain('upsertItem');
  });

  test('a row the import turns red is in the failure basin and "needs you", with no digest', async () => {
    const f = fakeEnv({ importPayments: async () => [{ hashes_added: 0, skipped: JSON.stringify([{ hash: HASH, order_number: '2026-T-007', status: 'verified', same_order: false }]) }] });
    const out = await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { sourceDigest: D1, payments: [{ kind: 'tx_hash', value: HASH, method: 'eth' }] })], cancellations: [],
    }));
    expect(out.results.find(r => r.orderNumber === '2026-T-001')?.ok).toBe(false);
    expect(f.calls.filter(c => c.name === 'recordFailure').map(c => c.p.order_number)).toEqual(['2026-T-001']);
    expect(f.names()).not.toContain('recordDigests');
    expect(out.needsYou[0].reason).toContain('is verified on 2026-T-007');
  });

  test("a storefront order's member credit is synced once after its items; never a base44 order's; a failed sync leaves the row red", async () => {
    const f = fakeEnv();
    await runOrderImport(14, f.env, hooks({ orders: [order('2026-T-001', { sourceDigest: D1 })], cancellations: [] }));
    const n = f.names();
    expect(n.filter(x => x === 'syncMemberCredit')).toHaveLength(1);
    expect(n.indexOf('pruneItems')).toBeLessThan(n.indexOf('syncMemberCredit'));
    const upserted = f.calls.find(c => c.name === 'upsertItem')!.p.order_id;
    expect(f.calls.find(c => c.name === 'syncMemberCredit')!.p).toEqual({ order_id: upserted, actor: 'Ian (auto-import)' });

    const b = fakeEnv();
    await runOrderImport(14, b.env, hooks({ orders: [order('MB6-001', { raw: { source: 'base44' } })], cancellations: [] }, { checked: false, audit: false }));
    expect(b.names()).not.toContain('syncMemberCredit');

    const bad = fakeEnv({ syncMemberCredit: async () => { throw new Error("Order 2026-T-001's storefront order was not found in the same buy under the same number.") } });
    const out = await runOrderImport(14, bad.env, hooks({ orders: [order('2026-T-001', { sourceDigest: D1 })], cancellations: [] }));
    expect(out.results.find(r => r.orderNumber === '2026-T-001')?.ok).toBe(false);
    expect(bad.names()).not.toContain('recordDigests');
  });

  test('a failed release aborts before any order is written; the look still lists it', async () => {
    const f = fakeEnv({ syncRejectedClaims: async () => { throw new Error('db down'); } });
    const out = await runOrderImport(14, f.env, hooks({
      orders: [order('2026-T-001', { sourceDigest: D1 })], cancellations: [],
      releases: [{ orderNumber: '2026-T-009', rejected: [{ kind: 'tx_hash', value: HASH, reason: 'nope' }] }],
    }));
    expect(f.names()).not.toContain('upsertOrder');
    expect(f.names()).not.toContain('recordDigests');
    expect(out.needsYou.map(n => n.orderNumber)).toEqual(['2026-T-009']);
    expect(f.calls.find(c => c.name === 'finishRun')!.p).toMatchObject({ imported: 'false', checked: 'true' });
  });

  test('a read that fails writes nothing and keeps the last complete look', async () => {
    const f = fakeEnv();
    const out = await runOrderImport(14, f.env, hooks({ orders: [], cancellations: [] }, { prepare: async () => { throw new Error('gateway 502'); } }));
    expect(out.error).toBe('gateway 502');
    expect(f.names()).toEqual(['claimLease', 'finishRun']);
    expect(f.calls[1].p).toMatchObject({ imported: 'false', checked: 'false' });
  });

  test('a base44 or pasted order records no digest', async () => {
    const f = fakeEnv();
    await runOrderImport(14, f.env, hooks({ orders: [order('MB6-001', { raw: { source: 'base44' } })], cancellations: [] }, { checked: false, audit: false }));
    expect(f.names()).not.toContain('recordDigests');
    expect(f.calls.find(c => c.name === 'finishRun')!.p).toMatchObject({ imported: 'true', checked: 'false', audit: 'false' });
  });
});
