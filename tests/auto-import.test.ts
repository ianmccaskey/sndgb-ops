// The auto-import pass (src/lib/autoImport.ts): what it hands the shared
// import, and what it leaves for a person.
import { describe, expect, test } from 'bun:test';
import { runAutoImport, screenFor, screenReason, selectAutoImport } from '../src/lib/autoImport';
import type { StorefrontOrderRow } from '../src/lib/mapStorefrontOrder';
import type { ImportHooks, ImportOutcome } from '../src/lib/orderImport';

const H1 = '0x' + 'a'.repeat(64);
const H2 = '0x' + 'b'.repeat(64);

function row(n: number, over: Partial<StorefrontOrderRow> = {}): StorefrontOrderRow {
  return {
    id: n, order_number: `2026-OH-${String(n).padStart(3, '0')}`, status: 'payment_submitted', payment_rail: 'eth',
    contact_name: 'Member', contact_email: 'm@example.com', contact_phone: null, telegram_username: null, discord_username: null,
    address_line1: '1 Main', address_line2: null, city: 'Town', state_code: 'TX', postal_code: '75001',
    subtotal_usd: '100', split_fees_usd: '0', admin_fee_usd: '0', shipping_fee_usd: '0', insurance_usd: '0', tip_usd: '0',
    processor_fee_usd: '0', total_usd: '100', placed_at: '2026-12-01T10:00:00Z', cancelled_at: null, cancel_reason: null,
    customer_note: null, updated_at: null,
    items: [{ sku: 'BPC-10', qty: '1', direct_ship: false, name: 'BPC', unit_price_usd: '100', split_fee_usd: '0' }],
    payments: [],
    source_digest: String(n).repeat(32).slice(0, 32).replace(/[^0-9a-f]/g, 'c'),
    import_due: true,
    ...over,
  };
}
const claim = (hash: string, rail = 'eth', status = 'pending') => ({ rail, method: rail, tx_hash: hash, receipt_ref: null, status, verified_usd: null });

describe('selectAutoImport', () => {
  test('only due rows are imported, and they carry their digest', () => {
    const sel = selectAutoImport([row(1), row(2, { import_due: false }), row(3, { import_due: 't' })]);
    expect(sel.orders.map(o => o.orderNumber)).toEqual(['2026-OH-001', '2026-OH-003']);
    expect(sel.orders[0].sourceDigest).toMatch(/^[0-9a-f]{32}$/);
    expect(sel.dueCount).toBe(2);
    expect(sel.held).toEqual([]);
  });

  test('every due claimant of a shared hash waits; a claimant that already imported clean is not touched', () => {
    const sel = selectAutoImport([
      row(1, { import_due: false, payments: [claim(H1)] }),
      row(2, { payments: [claim(H1)] }),
      row(3, { payments: [claim(H2)] }),
    ]);
    expect(sel.orders.map(o => o.orderNumber)).toEqual(['2026-OH-003']);
    expect(sel.held.map(h => h.orderNumber)).toEqual(['2026-OH-002']);
    expect(sel.held[0].reason).toContain('also claimed by 2026-OH-001');
  });

  test('a due cancelled order sharing a hash with a live one holds both: nothing moves a hash between orders', () => {
    const sel = selectAutoImport([
      row(1, { status: 'cancelled', payments: [claim(H1)] }),
      row(2, { payments: [claim(H1)] }),
    ]);
    expect(sel.orders).toEqual([]);
    expect(sel.cancellations).toEqual([]);
    expect(sel.held.map(h => h.orderNumber).sort()).toEqual(['2026-OH-001', '2026-OH-002']);
  });

  test('claims on several rails wait for a person', () => {
    const sel = selectAutoImport([row(1, { payments: [claim(H1, 'eth', 'verified'), claim(H2, 'base', 'verified')] })]);
    expect(sel.orders).toEqual([]);
    expect(sel.held[0].reason).toContain('several rails (eth, base)');
  });

  test('a row the mapper refuses is listed, never imported', () => {
    const sel = selectAutoImport([row(1, { items: [{ sku: null, qty: '1', direct_ship: false, name: 'Mystery' }] })]);
    expect(sel.orders).toEqual([]);
    expect(sel.held[0]).toMatchObject({ orderNumber: '2026-OH-001' });
    expect(sel.held[0].reason).toContain('no catalog SKU');
  });

  test('rejected claims are released for every pulled row: due, held, or unchanged', () => {
    const sel = selectAutoImport([
      row(1, { payments: [claim(H1, 'eth', 'rejected'), claim(H2, 'eth'), claim(H2, 'base')] }),
      row(2, { import_due: false, payments: [claim(H1, 'eth', 'rejected')] }),
    ]);
    // row 1 is held (claims on two rails), row 2 imported clean earlier —
    // a stale copy of the rejected hash on either must still be released
    expect(sel.releases?.map(r => r.orderNumber)).toEqual(['2026-OH-001', '2026-OH-002']);
    expect(sel.orders).toEqual([]);
  });

  test('a due cancellation carries its storefront id and digest', () => {
    const sel = selectAutoImport([row(5, { status: 'cancelled' })]);
    expect(sel.cancellations[0]).toMatchObject({ orderNumber: '2026-OH-005', storefrontOrderId: '5' });
    expect(sel.cancellations[0].sourceDigest).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('screenReason', () => {
  test('no finding means safe to write', () => {
    expect(screenReason([])).toBeNull();
  });
  test('each finding names the order and the fix', () => {
    const r = screenReason([
      { problem: 'hash_held', hash: H1, holder: '2026-OH-009', holder_status: 'verified' },
      { problem: 'unknown_sku', sku: 'TB-500' },
    ])!;
    expect(r).toContain('is verified on 2026-OH-009');
    expect(r).toContain('TB-500 is not a product of this campaign');
  });
});

describe('screenFor', () => {
  const o = selectAutoImport([row(1, { payments: [claim(H1)] })]).orders[0];
  test('only an answer that ends with the checked row reads as safe', async () => {
    expect(await screenFor(14, async () => [{ problem: 'checked' }])(o.orderNumber, o)).toBeNull();
    expect(await screenFor(14, async () => [{ problem: 'unknown_sku', sku: 'TB-500' }, { problem: 'checked' }])(o.orderNumber, o)).toContain('TB-500');
  });
  test('an empty, missing or malformed answer is no answer: it throws, and the engine holds the order', async () => {
    for (const res of [[], null, undefined, {}, [{ problem: 'unknown_sku', sku: 'X' }]]) {
      await expect(screenFor(14, async () => res)(o.orderNumber, o)).rejects.toThrow('without an answer');
    }
  });
  test('it sends the order hashes and SKUs', async () => {
    let sent: Record<string, unknown> = {};
    await screenFor(14, async p => { sent = p; return [{ problem: 'checked' }]; })(o.orderNumber, o);
    expect(JSON.parse(String(sent.hashes))).toEqual([H1]);
    expect(JSON.parse(String(sent.skus))).toEqual(['BPC-10']);
  });
});

describe('runAutoImport', () => {
  const outcome: ImportOutcome = { refused: null, results: [], needsYou: [], wrote: false, counts: { imported: 0, failed: 0, held: 0, cancelled: 0, released: 0 }, error: null };

  test('imports only campaigns with something due, through the shared import, and reads rows inside it', async () => {
    const ran: number[] = [];
    const read: number[] = [];
    const out = await runAutoImport({
      listDue: async () => [{ group_buy_id: 14, orders: 3, due: 1 }, { group_buy_id: 15, orders: 2, due: 0 }],
      listRows: async gb => { read.push(gb); return [row(1)]; },
      screen: async () => [],
      runImport: async (gb, hooks: ImportHooks) => {
        ran.push(gb);
        const prepared = await hooks.prepare();
        expect(prepared.orders).toHaveLength(1);
        expect(hooks).toMatchObject({ checked: true, audit: true, cancelUnlessMoney: true, trigger: 'every 3 minutes' });
        return outcome;
      },
    }, { trigger: 'every 3 minutes' });
    expect(ran).toEqual([14]);
    expect(read).toEqual([14]);
    expect(out).toHaveLength(1);
  });

  test('Check now looks at one campaign; a tab already importing skips it', async () => {
    const out = await runAutoImport({
      listDue: async () => [{ group_buy_id: 14, orders: 3, due: 1 }, { group_buy_id: 15, orders: 2, due: 2 }],
      listRows: async () => [],
      screen: async () => [],
      runImport: async () => null,
    }, { trigger: 'Check now', only: 15 });
    expect(out.map(c => c.groupBuyId)).toEqual([15]);
    expect(out[0].skipped).toContain('already importing');
  });
});
