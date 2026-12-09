// Money that landed in a buy's wallet with no hash pasted (1790110000):
// what the scan lists, what it hides as ours or already held, the order
// hints, and the two providers' wallet-history readers. Outside src/, so UI
// Bakery never compiles it. Run from the repo root:  bun test tests
import { afterEach, describe, expect, test } from 'bun:test';
import {
  arrivalOrderHints, arrivalSummary, canonicalHash, classifyArrival, scanWalletArrivals, senderQueries,
} from '../src/lib/walletArrivals';
import type { ArrivalDeps, InboundScan, KnownHash, OwingOrder, ReadOutcome, ScanWallet } from '../src/lib/walletArrivals';
import { listSolInbound } from '../src/lib/helius';
import { listEvmInbound } from '../src/lib/moralis';
import type { NetTransfer } from '../src/lib/txNet';

const SOL_WALLET = 'GJAkuBubqGYMuigr75g83Xf5iSZFWvsa5KpfrdY6egxL';
const SOL_OTHER_OURS = 'Ours1111111111111111111111111111111111111';
const MEMBER = 'fr6yQkDmWy6R6pecbUsxXaw6EvRJznZ2HsK5frQgud8';
const ROUTER = 'Rout1111111111111111111111111111111111111';
const EVM_WALLET = '0xb717842b46a9C1ff891Cc607Ac1FFD519D735a65';
const EVM_MEMBER = '0x7141850000000000000000000000000000000001';
const PYUSD_MINT = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const PYUSD_ETH = '0x6c3ea9036406852006290770bedfcaba0e23a0e8';

const sig = (c: string) => c.repeat(88).slice(0, 88);
const evmHash = (c: string) => '0x' + c.repeat(64).slice(0, 64);

const solWallet: ScanWallet = {
  network: 'sol', address: SOL_WALLET, since: '2026-12-06T19:41:35.000Z', ours: [SOL_WALLET, SOL_OTHER_OURS],
  walletName: 'EL2 Sol', tokens: 'PYUSD, USDC, USDT', otherCampaigns: null,
};
const t = (from: string | null, to: string, amount: number, token = 'PYUSD'): NetTransfer => ({ token, amount, to, from });
const known = (network: string, hash: string, over: Partial<KnownHash> = {}): KnownHash => ({
  network, tx_hash: hash, payment_order: null, claim_order: null, is_swap: false, rejected_on: null,
  handled_reason: null, handled_summary: null, handled_by: null, handled_at: null, ...over,
});

describe('classifyArrival: the same netting and our-own-money rules as every payment', () => {
  test("a member's PYUSD kept by the wallet is money, with its sender", () => {
    const r = classifyArrival([t(MEMBER, SOL_WALLET, 860)], 'sol', solWallet, [MEMBER]);
    expect(r).toEqual({ kind: 'money', gains: [{ token: 'PYUSD', amount: 860 }], stableUsd: 860, nativeAmount: null, nativeSymbol: null, senders: [MEMBER], sendersSure: true });
  });
  test('signed by our wallet (a swap or send we made) is ours, never listed', () => {
    expect(classifyArrival([t(ROUTER, SOL_WALLET, 200, 'USDC')], 'sol', solWallet, [SOL_WALLET]).kind).toBe('ours');
  });
  test('money from another wallet of ours is ours, whoever signed', () => {
    expect(classifyArrival([t(SOL_OTHER_OURS, SOL_WALLET, 500)], 'sol', solWallet, [ROUTER]).kind).toBe('ours');
  });
  test('money that came in and left again in the same transaction is not money here', () => {
    expect(classifyArrival([t(ROUTER, SOL_WALLET, 50, 'USDC'), t(SOL_WALLET, ROUTER, 50, 'USDC')], 'sol', solWallet, [ROUTER]).kind).toBe('ours');
  });
  test('a full read with nothing coming in is put to a person, never hidden', () => {
    expect(() => classifyArrival([t(MEMBER, ROUTER, 5)], 'sol', solWallet, [MEMBER])).toThrow(/nothing coming into the wallet/);
  });
  test('EVM addresses compare without case', () => {
    const w: ScanWallet = { ...solWallet, network: 'eth', address: EVM_WALLET, ours: [EVM_WALLET] };
    const r = classifyArrival([t(EVM_MEMBER, EVM_WALLET.toLowerCase(), 160)], 'eth', w, [EVM_MEMBER]);
    expect(r.kind).toBe('money');
  });
});

function fakeDeps(over: Partial<ArrivalDeps> & { hints?: InboundScan; known?: KnownHash[]; reads?: Record<string, { transfers: NetTransfer[]; signers: string[] }> }): ArrivalDeps & { readCount: () => number } {
  let readCount = 0;
  return {
    listInbound: over.listInbound ?? (async () => over.hints ?? { hints: [], complete: true, reachedAt: null }),
    checkKnown: over.checkKnown ?? (async items => items.map(i => over.known?.find(k => k.tx_hash === i.hash) ?? known(i.network, i.hash))),
    readTx: over.readTx ?? (async (_n, hash) => {
      readCount++;
      const r = over.reads?.[hash];
      if (!r) throw new Error('Transaction not indexed yet');
      return r;
    }),
    readCount: () => readCount,
  };
}

describe('scanWalletArrivals', () => {
  const A = sig('A'); const B = sig('B'); const C = sig('C'); const D = sig('D'); const E = sig('E');
  const hints: InboundScan = {
    complete: true, reachedAt: null,
    hints: [
      { hash: A, token: 'PYUSD', amount: 860, from: MEMBER, at: '2026-12-09T03:37:00.000Z' },
      { hash: B, token: 'PYUSD', amount: 680, from: MEMBER, at: '2026-12-09T17:16:00.000Z' },
      { hash: C, token: 'USDC', amount: 70, from: MEMBER, at: '2026-12-08T23:20:00.000Z' },
      { hash: D, token: 'USDC', amount: 200, from: ROUTER, at: '2026-12-08T10:00:00.000Z' },
      { hash: E, token: 'USDC', amount: 40, from: MEMBER, at: '2026-12-07T10:00:00.000Z' },
    ],
  };
  const reads = {
    [A]: { transfers: [t(MEMBER, SOL_WALLET, 860)], signers: [MEMBER] },
    [D]: { transfers: [t(ROUTER, SOL_WALLET, 200, 'USDC')], signers: [SOL_WALLET] },
    [E]: { transfers: [t(MEMBER, SOL_WALLET, 40, 'USDC')], signers: [MEMBER] },
  };

  test('lists money no payment holds; hides what a payment, claim or swap holds and our own moves', async () => {
    const deps = fakeDeps({
      hints, reads,
      known: [
        known('sol', B, { payment_order: '2026-E2-144' }),
        known('sol', C, { claim_order: '2026-E2-120' }),
        known('sol', E, { handled_reason: 'tip', handled_by: 'Paige', handled_at: '2026-12-09T00:00:00Z', handled_summary: '40 USDC' }),
      ],
    });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals.map(a => [a.hash, a.stableUsd, a.handled?.reason ?? null])).toEqual([[A, 860, null], [E, 40, 'tip']]);
    expect(r.held).toBe(2);
    expect(r.ourMoves).toBe(1);
    expect(r.unread).toEqual([]);
    expect(deps.readCount()).toBe(3); // held hashes are never read in full
  });

  test('a hash rejected on an order is still listed, saying where', async () => {
    const deps = fakeDeps({ hints: { ...hints, hints: [hints.hints[0]] }, reads, known: [known('sol', A, { rejected_on: '2026-E2-100' })] });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals[0].rejectedOn).toBe('2026-E2-100');
  });

  test('a swap recorded on a payment is held, the flag read in either transport form', async () => {
    const deps = fakeDeps({ hints: { ...hints, hints: [hints.hints[0]] }, reads, known: [known('sol', A, { is_swap: 't' })] });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals).toEqual([]);
    expect(r.held).toBe(1);
  });

  test('reads at most maxReads hashes, newest first; a second scan goes on from the page cache', async () => {
    const cache = new Map<string, ReadOutcome>();
    const deps = fakeDeps({ hints, reads });
    const first = await scanWalletArrivals([solWallet], deps, cache, 2);
    expect(first.arrivals.map(a => a.hash)).toEqual([A]); // A money; B and C not indexed in this fake; cap hit before D, E
    expect(first.unread.map(u => [u.hash, u.error.startsWith('Not read yet') || u.error.includes('not indexed')])).toEqual([
      [B, true], [C, true], [D, true], [E, true],
    ]);
    const second = await scanWalletArrivals([solWallet], fakeDeps({ hints, reads }), cache, 2);
    // A from the cache; B and C fail again (2 reads); D and E still wait
    expect(second.arrivals.map(a => a.hash)).toEqual([A]);
    const third = await scanWalletArrivals([solWallet], fakeDeps({ hints: { ...hints, hints: hints.hints.filter(h => h.hash !== B && h.hash !== C) }, reads }), cache, 2);
    expect(third.arrivals.map(a => a.hash)).toEqual([A, E]);
    expect(third.ourMoves).toBe(1);
  });

  test('a wallet whose history fails is noted and the others are still scanned', async () => {
    const evm: ScanWallet = { ...solWallet, network: 'eth', address: EVM_WALLET, ours: [EVM_WALLET] };
    const deps = fakeDeps({
      reads,
      listInbound: async w => {
        if (w.network === 'eth') throw new Error('Moralis is rate-limiting (429)');
        return { hints: [hints.hints[0]], complete: false, reachedAt: '2026-12-07T00:00:00.000Z' };
      },
    });
    const r = await scanWalletArrivals([evm, solWallet], deps, new Map());
    expect(r.wallets.map(n => [n.wallet.network, n.complete, n.reachedAt, n.error])).toEqual([
      ['eth', false, null, 'Moralis is rate-limiting (429)'],
      ['sol', false, '2026-12-07T00:00:00.000Z', null],
    ]);
    expect(r.arrivals.map(a => a.hash)).toEqual([A]);
  });

  test('dust under a dollar and money from our own wallets are never read or listed', async () => {
    const P = sig('P'); const Q = sig('Q'); const S = sig('S');
    const deps = fakeDeps({
      hints: {
        complete: true, reachedAt: null,
        hints: [
          { hash: P, token: 'USDC', amount: 0.001, from: 'Look1111111111111111111111111111111111111', at: '2026-12-09T05:00:00.000Z' },
          { hash: Q, token: 'USDC', amount: 500, from: SOL_OTHER_OURS, at: '2026-12-09T04:00:00.000Z' },
          { hash: S, token: 'SOL', amount: 0.01, from: MEMBER, at: '2026-12-09T03:00:00.000Z' },
          hints.hints[0],
        ],
      },
      reads,
    });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals.map(a => a.hash)).toEqual([A]);
    expect(r.dust).toBe(2);
    expect(r.ourMoves).toBe(1);
    expect(deps.readCount()).toBe(1);
  });

  test('money read in full that nets under the floor is dust too', async () => {
    const deps = fakeDeps({
      hints: { complete: true, reachedAt: null, hints: [{ hash: A, token: 'USDC', amount: 5, from: MEMBER, at: null }] },
      reads: { [A]: { transfers: [t(MEMBER, SOL_WALLET, 5, 'USDC'), t(SOL_WALLET, MEMBER, 4.5, 'USDC')], signers: [MEMBER] } },
    });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals).toEqual([]);
    expect(r.dust).toBe(1);
  });

  test('reads run side by side and the list stays newest first', async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      hints,
      readTx: async (_n, hash) => {
        await new Promise(res => setTimeout(res, hash === B ? 30 : 1)); // the newest answers last
        order.push(hash);
        return { transfers: [t(MEMBER, SOL_WALLET, 50, 'USDC')], signers: [MEMBER] };
      },
    });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(order[order.length - 1]).toBe(B);
    expect(r.arrivals.map(a => a.hash)).toEqual([B, A, C, D, E]);
  });

  test('a hash the database did not answer for is put to a person, not dropped', async () => {
    const deps = fakeDeps({ hints: { ...hints, hints: [hints.hints[0]] }, reads, checkKnown: async () => [] });
    const r = await scanWalletArrivals([solWallet], deps, new Map());
    expect(r.arrivals).toEqual([]);
    expect(r.unread.map(u => u.hash)).toEqual([A]);
  });

  test('EVM hashes are compared lower-case', async () => {
    const evm: ScanWallet = { ...solWallet, network: 'eth', address: EVM_WALLET, ours: [EVM_WALLET] };
    const H = evmHash('Ab');
    const asked: string[] = [];
    const deps = fakeDeps({
      hints: { complete: true, reachedAt: null, hints: [{ hash: H, token: 'PYUSD', amount: 160, from: EVM_MEMBER, at: null }] },
      checkKnown: async items => { asked.push(...items.map(i => i.hash)); return [known('eth', H.toLowerCase(), { payment_order: '2026-E2-088' })]; },
    });
    const r = await scanWalletArrivals([evm], deps, new Map());
    expect(asked).toEqual([H.toLowerCase()]);
    expect(r.held).toBe(1);
    expect(canonicalHash('sol', ` ${A} `)).toBe(A);
  });
});

describe('arrivalOrderHints: owing orders ranked by how close, a hint never a match', () => {
  const orders: OwingOrder[] = [
    { order_id: 1, order_number: '2026-E2-134', payment_rail: 'sol', remaining_usd: 860.8, placed_at: '2026-12-09T03:35:29.000Z' },
    { order_id: 2, order_number: '2026-E2-109', payment_rail: 'eth', remaining_usd: 860, placed_at: '2026-12-08T21:06:43.000Z' },
    { order_id: 3, order_number: '2026-E2-200', payment_rail: 'sol', remaining_usd: 860, placed_at: '2026-12-09T09:00:00.000Z' },
    { order_id: 4, order_number: '2026-E2-115', payment_rail: 'sol', remaining_usd: 880, placed_at: '2026-12-08T22:45:39.000Z' },
    { order_id: 5, order_number: '2026-E2-116', payment_rail: 'sol', remaining_usd: 220, placed_at: '2026-12-08T22:45:39.000Z' },
  ];
  const arrival = { network: 'sol' as const, stableUsd: 860, at: '2026-12-09T03:37:00.000Z' };

  test('E2-134: $0.80 short is within the tolerance; another family and a later order are left out', () => {
    const h = arrivalOrderHints(arrival, orders, 1);
    expect(h.map(x => [x.order.order_number, x.diff, x.exact])).toEqual([
      ['2026-E2-134', -0.8, true],
      ['2026-E2-115', -20, false],
    ]);
  });
  test('a native-coin arrival names no order (Ops never prices a coin)', () => {
    expect(arrivalOrderHints({ ...arrival, stableUsd: 0 }, orders, 1)).toEqual([]);
  });
  test('an EVM arrival on Base can pay an order whose rail is Ethereum', () => {
    expect(arrivalOrderHints({ network: 'base', stableUsd: 860, at: null }, orders, 1).map(x => x.order.order_number)).toEqual(['2026-E2-109']);
  });
});

describe('what a handled mark and the sender lookup are given', () => {
  test('the summary names the money, the network and the one sender, short', () => {
    expect(arrivalSummary({ gains: [{ token: 'PYUSD', amount: 860 }], senders: [MEMBER], network: 'sol' })).toBe('860 PYUSD on Solana from fr6yQk…gud8');
  });
  test('each sender once per chain family, EVM without case', () => {
    const base = { wallet: solWallet, hash: 'h', at: null, gains: [], stableUsd: 0, nativeAmount: null, nativeSymbol: null, sendersSure: true, rejectedOn: null, handled: null };
    expect(senderQueries([
      { ...base, network: 'eth', senders: [EVM_MEMBER] },
      { ...base, network: 'base', senders: [EVM_MEMBER.toUpperCase().replace('0X', '0x')] },
      { ...base, network: 'sol', senders: [MEMBER] },
    ])).toEqual([{ chain: 'evm', address: EVM_MEMBER }, { chain: 'sol', address: MEMBER }]);
  });
});

// --- the providers' wallet-history readers, over a faked fetch ---

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
function fakeFetch(handler: (url: string) => { status?: number; body: unknown }) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = handler(url);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

describe('listSolInbound (Helius wallet history with token accounts)', () => {
  const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  test("keeps listed stablecoins and SOL above dust INTO the owner; skips failed, other mints, dust and outbound", async () => {
    const calls = fakeFetch(url => (url.includes('before-signature') ? { body: [] } : {
      body: [
        { signature: sig('A'), timestamp: ts('2026-12-09T03:37:00Z'), tokenTransfers: [{ fromUserAccount: MEMBER, toUserAccount: SOL_WALLET, mint: PYUSD_MINT, tokenAmount: 860 }] },
        { signature: sig('B'), timestamp: ts('2026-12-09T02:00:00Z'), transactionError: { x: 1 }, tokenTransfers: [{ toUserAccount: SOL_WALLET, mint: PYUSD_MINT, tokenAmount: 5 }] },
        { signature: sig('C'), timestamp: ts('2026-12-09T01:00:00Z'), tokenTransfers: [{ toUserAccount: SOL_WALLET, mint: 'Spam1111', tokenAmount: 9999 }], nativeTransfers: [{ toUserAccount: SOL_WALLET, amount: 1000 }] },
        { signature: sig('D'), timestamp: ts('2026-12-08T01:00:00Z'), nativeTransfers: [{ fromUserAccount: MEMBER, toUserAccount: SOL_WALLET, amount: 3_289_041_994 }] },
        { signature: sig('E'), timestamp: ts('2026-12-08T00:00:00Z'), tokenTransfers: [{ fromUserAccount: SOL_WALLET, toUserAccount: MEMBER, mint: PYUSD_MINT, tokenAmount: 100 }] },
      ],
    }));
    const r = await listSolInbound('KEY', SOL_WALLET, '2026-12-06T19:41:35.000Z');
    expect(r.complete).toBe(true);
    expect(r.hints.map(h => [h.hash, h.token, h.amount])).toEqual([[sig('A'), 'PYUSD', 860], [sig('D'), 'SOL', 3.289041994]]);
    expect(calls[0]).toContain('token-accounts=balanceChanged');
    expect(calls[0]).toContain(`gte-time=${ts('2026-12-06T19:41:35Z')}`);
    expect(calls[1]).toContain(`before-signature=${sig('E')}`);
  });
  test('the page cap stops the read and says where', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ signature: sig(String.fromCharCode(65 + (i % 26))) + i, timestamp: ts('2026-12-09T00:00:00Z') - i }));
    fakeFetch(() => ({ body: page }));
    const r = await listSolInbound('KEY', SOL_WALLET, '2026-12-01T00:00:00.000Z', 2);
    expect(r.complete).toBe(false);
    expect(r.reachedAt).toBe(new Date((ts('2026-12-09T00:00:00Z') - 99) * 1000).toISOString());
  });
  test("an empty stretch goes on from the signature Helius names", async () => {
    let n = 0;
    const calls = fakeFetch(() => (n++ === 0
      ? { status: 404, body: { error: `Failed to find events within the search period. To continue search, query the API again with the \`before-signature\` parameter set to ${sig('Z')}.` } }
      : { body: [] }));
    const r = await listSolInbound('KEY', SOL_WALLET, '2026-12-01T00:00:00.000Z');
    expect(r.complete).toBe(true);
    expect(calls[1]).toContain(`before-signature=${sig('Z')}`);
  });
  test('an answer in another shape is refused, never read as no money', async () => {
    fakeFetch(() => ({ body: { result: 'odd' } }));
    await expect(listSolInbound('KEY', SOL_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
    fakeFetch(() => ({ body: [{ timestamp: 1, tokenTransfers: [] }] }));
    await expect(listSolInbound('KEY', SOL_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
  });
});

describe('listEvmInbound (Moralis transfers and native transactions)', () => {
  test('stablecoin transfers and ETH into the wallet; other tokens, outbound and failed ones skipped', async () => {
    const calls = fakeFetch(url => (url.includes('/erc20/transfers') ? {
      body: {
        cursor: null,
        result: [
          { address: PYUSD_ETH, transaction_hash: evmHash('A'), to_address: EVM_WALLET.toLowerCase(), from_address: EVM_MEMBER, value: '160000000', block_timestamp: '2026-12-08T03:06:00.000Z' },
          { address: '0x0000000000000000000000000000000000000bad', transaction_hash: evmHash('B'), to_address: EVM_WALLET.toLowerCase(), value: '1', block_timestamp: '2026-12-08T03:00:00.000Z' },
          { address: PYUSD_ETH, transaction_hash: evmHash('C'), to_address: EVM_MEMBER, from_address: EVM_WALLET, value: '5000000', block_timestamp: '2026-12-08T02:00:00.000Z' },
        ],
      },
    } : {
      body: {
        cursor: null,
        result: [
          { hash: evmHash('D'), to_address: EVM_WALLET.toLowerCase(), from_address: EVM_MEMBER, value: '500000000000000000', receipt_status: '1', block_timestamp: '2026-12-07T00:00:00.000Z' },
          { hash: evmHash('E'), to_address: EVM_WALLET.toLowerCase(), value: '500000000000000000', receipt_status: '0', block_timestamp: '2026-12-07T00:00:00.000Z' },
          { hash: evmHash('F'), to_address: EVM_WALLET.toLowerCase(), value: '1000', receipt_status: 1, block_timestamp: '2026-12-07T00:00:00.000Z' },
        ],
      },
    }));
    const r = await listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-06T19:41:35.000Z');
    expect(r).toEqual({
      complete: true, reachedAt: null,
      hints: [
        { hash: evmHash('a'), token: 'PYUSD', amount: 160, from: EVM_MEMBER.toLowerCase(), at: '2026-12-08T03:06:00.000Z' },
        { hash: evmHash('d'), token: 'ETH', amount: 0.5, from: EVM_MEMBER.toLowerCase(), at: '2026-12-07T00:00:00.000Z' },
      ],
    });
    expect(decodeURIComponent(calls[0])).toContain(`contract_addresses[2]=${PYUSD_ETH}`);
    expect(calls[0]).toContain('from_date=2026-12-06T19%3A41%3A35.000Z');
  });
  test('an answer in another shape is refused, never read as an empty, complete history', async () => {
    fakeFetch(() => ({ body: { cursor: null } }));
    await expect(listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
    fakeFetch(() => ({ body: { result: [], cursor: 42 } }));
    await expect(listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
  });
  test('a capped list says the newest date below which transfers may be missing', async () => {
    const out = { address: PYUSD_ETH, transaction_hash: evmHash('C'), to_address: EVM_MEMBER, from_address: EVM_WALLET, value: '1' };
    fakeFetch(url => (url.includes('/erc20/transfers')
      ? { body: { cursor: 'more', result: [{ ...out, block_timestamp: '2026-12-08T00:00:00.000Z' }] } }
      : { body: { cursor: 'more', result: [{ hash: evmHash('D'), to_address: EVM_MEMBER, value: '1', block_timestamp: '2026-12-07T00:00:00.000Z' }] } }));
    const r = await listEvmInbound('KEY', 'base', EVM_WALLET, '2026-12-01T00:00:00.000Z', 1);
    expect(r.complete).toBe(false);
    expect(r.reachedAt).toBe('2026-12-08T00:00:00.000Z');
  });
  test('a capped list with no rows to date it is still incomplete', async () => {
    fakeFetch(() => ({ body: { cursor: 'more', result: [] } }));
    const r = await listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-01T00:00:00.000Z', 2);
    expect(r).toEqual({ hints: [], complete: false, reachedAt: null });
  });
  test('a row that cannot be read fails the read rather than being skipped', async () => {
    fakeFetch(url => (url.includes('/erc20/transfers')
      ? { body: { cursor: null, result: [{ address: PYUSD_ETH, to_address: EVM_WALLET, value: '160000000', block_timestamp: '2026-12-08T03:06:00.000Z' }] } }
      : { body: { cursor: null, result: [] } }));
    await expect(listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
    fakeFetch(url => (url.includes('/erc20/transfers')
      ? { body: { cursor: null, result: [] } }
      : { body: { cursor: null, result: [{ hash: evmHash('D'), to_address: EVM_WALLET, value: '5e17', block_timestamp: '2026-12-07T00:00:00.000Z' }] } }));
    await expect(listEvmInbound('KEY', 'eth', EVM_WALLET, '2026-12-01T00:00:00.000Z')).rejects.toThrow(/shape/);
  });
});
