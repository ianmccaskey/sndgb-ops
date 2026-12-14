// Our swap of a member's native-coin payment into a stablecoin (1790109400):
// what lookupSwap reads from one transaction, and what the order sheet shows.
// Outside src/, so UI Bakery never compiles it. Run from the repo root:  bun test tests
import { afterEach, describe, expect, test } from 'bun:test';
import { lookupSwap, lookupTxPayment, swapFromTransfers } from '../src/lib/verifyPayment';
import { fusionEthTaken, fusionFills, fusionOrdersPlaced } from '../src/lib/relayedSwap';
import type { EvmLog } from '../src/lib/relayedSwap';
import { parsePaymentSwaps, parseSwapPreview, swapPreviewSentence, swapSentence, swapShortfall } from '../src/lib/paymentSwaps';
import type { ReceivingWallet } from '../src/lib/receivingWallet';
import type { NetTransfer } from '../src/lib/txNet';

const SOL_W = 'GJAkuBubqGYMuigr75g83Xf5iSZFWvsa5KpfrdY6egxL';
const OTHER_OURS_SOL = 'Other0urSo1Wa11etDDDDDDDDDDDDDDDDDDDDDDDDD';
const WSOL_ATA = 'TempWso1AccountEEEEEEEEEEEEEEEEEEEEEEEEEEE';
const POOL = 'Poo1AccountFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
const STRANGER = 'StrangerGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG';
const FEE_PAYER = 'sighWH8KaiT7QhtV4w29ReVF8kG6D5yG3EQP1KYyGVF';

const solWallet: ReceivingWallet & { address: string } = {
  address: SOL_W, source: 'order', optionRail: 'sol', token: 'USDC', ours: [SOL_W, OTHER_OURS_SOL], oursDigest: 'd-sol',
};
const EVM_W = '0xabcd00000000000000000000000000000000beef';
const ROUTER = '0x1111111111111111111111111111111111111111';
const evmWallet: ReceivingWallet & { address: string } = {
  address: '0xAbCd00000000000000000000000000000000BEEF', source: 'settings', optionRail: null, token: null, ours: [EVM_W], oursDigest: 'd-evm',
};

/** Order 2026-E2-036's swap as Helius parses a Jupiter SOL → USDC route: SOL wrapped through a temp account, its rent back, USDC in. */
const jupiterSolToUsdc: NetTransfer[] = [
  { token: 'SOL', amount: 3.291051994, from: SOL_W, to: WSOL_ATA },
  { token: 'SOL', amount: 0.00203928, from: WSOL_ATA, to: SOL_W },
  { token: 'USDC', amount: 200.134196, from: POOL, to: SOL_W },
];

describe('swapFromTransfers', () => {
  test('our SOL → USDC swap: what the wallet spent and the stablecoin it kept', () => {
    const r = swapFromTransfers(jupiterSolToUsdc, 'sol', solWallet, [SOL_W, FEE_PAYER]);
    expect(r.nativeSymbol).toBe('SOL');
    expect(r.nativeSpent).toBe(3.289012714);
    expect(r.received).toEqual([{ token: 'USDC', amount: 200.134196 }]);
    expect(r.receivedUsd).toBe(200.134196);
    expect(r.wallet.address).toBe(SOL_W);
    expect(r.wallet.label).toContain("this order's SOL wallet");
  });

  test('a stablecoin that only passed through the wallet counts nothing; the one it kept does', () => {
    const viaUsdc: NetTransfer[] = [
      { token: 'SOL', amount: 1, from: SOL_W, to: WSOL_ATA },
      { token: 'USDC', amount: 160, from: POOL, to: SOL_W },
      { token: 'USDC', amount: 160, from: SOL_W, to: POOL },
      { token: 'USDT', amount: 159.9, from: POOL, to: SOL_W },
    ];
    const r = swapFromTransfers(viaUsdc, 'sol', solWallet, [SOL_W]);
    expect(r.received).toEqual([{ token: 'USDT', amount: 159.9 }]);
    expect(r.receivedUsd).toBe(159.9);
  });

  test('a transaction the wallet did not sign is someone paying it, never our swap', () => {
    expect(() => swapFromTransfers(jupiterSolToUsdc, 'sol', solWallet, [STRANGER]))
      .toThrow(/Not signed by this order's SOL wallet.*add it as a payment instead/);
  });

  test('the wallet\'s own stablecoins leaving is not a swap of a native coin', () => {
    const usdcToUsdt: NetTransfer[] = [
      { token: 'USDC', amount: 100, from: SOL_W, to: POOL },
      { token: 'USDT', amount: 99.9, from: POOL, to: SOL_W },
    ];
    expect(() => swapFromTransfers(usdcToUsdt, 'sol', solWallet, [SOL_W])).toThrow(/own stablecoins left/);
  });

  test('no stablecoin kept is refused', () => {
    const solOut: NetTransfer[] = [{ token: 'SOL', amount: 3, from: SOL_W, to: STRANGER }];
    expect(() => swapFromTransfers(solOut, 'sol', solWallet, [SOL_W])).toThrow(/No stablecoin stayed/);
  });

  test('stablecoins sent in from another wallet of ours are a move between our wallets', () => {
    const move: NetTransfer[] = [{ token: 'USDC', amount: 200, from: OTHER_OURS_SOL, to: SOL_W }];
    expect(() => swapFromTransfers(move, 'sol', solWallet, [SOL_W])).toThrow(/another of our wallets/);
  });

  test('an ETH → USDC swap on an EVM network: addresses compare without case', () => {
    const ethSwap: NetTransfer[] = [
      { token: 'ETH', amount: 0.05, from: EVM_W, to: ROUTER },
      { token: 'USDC', amount: 150.25, from: ROUTER, to: EVM_W },
    ];
    const r = swapFromTransfers(ethSwap, 'base', evmWallet, [EVM_W]);
    expect(r.nativeSymbol).toBe('ETH');
    expect(r.nativeSpent).toBe(0.05);
    expect(r.receivedUsd).toBe(150.25);
    expect(r.wallet.address).toBe('0xAbCd00000000000000000000000000000000BEEF');
  });

  test('a swap whose native coin the chain does not show leaving still reads, with no native amount', () => {
    const wethSwap: NetTransfer[] = [{ token: 'USDC', amount: 150.25, from: ROUTER, to: EVM_W }];
    const r = swapFromTransfers(wethSwap, 'eth', evmWallet, [EVM_W]);
    expect(r.nativeSpent).toBeNull();
    expect(r.receivedUsd).toBe(150.25);
  });
});

describe('parsePaymentSwaps', () => {
  test('rows key by payment; guards come off; numbers and JSON read from text too', () => {
    const m = parsePaymentSwaps([{
      payment_id: '2196', network: 'sol', tx_hash: '#5bsBX5', wallet: `#${SOL_W}`, native_symbol: 'SOL', native_spent: '3.291051994',
      received: '[{"token":"USDC","amount":200.134196}]', received_usd: '200.134196', recorded_by: 'Ian McCaskey',
      recorded_at: '2026-12-07T00:10:00Z', also_orders: '[]', shared_native: '3.289041994', standing_payment: null,
    }]);
    expect(m.get('2196')).toEqual({
      network: 'sol', txHash: '5bsBX5', sentTxHash: null, wallet: SOL_W, nativeSymbol: 'SOL', nativeSpent: 3.291051994,
      received: [{ token: 'USDC', amount: 200.134196 }], receivedUsd: 200.134196, countedUsd: null, recordedBy: 'Ian McCaskey',
      recordedAt: '2026-12-07T00:10:00Z', alsoOrders: [], sharedNative: 3.289041994, standingPayment: null,
    });
  });

  test('a payment added later with the swap hash is named for the operator to reject', () => {
    const m = parsePaymentSwaps([{
      payment_id: 7, network: 'sol', tx_hash: '#5bsBX5', wallet: `#${SOL_W}`, received: [{ token: 'USDC', amount: 1 }], received_usd: 1,
      also_orders: ['2026-E2-040'], standing_payment: '2026-E2-041 (pending)',
    }]);
    expect(m.get('7')?.alsoOrders).toEqual(['2026-E2-040']);
    expect(m.get('7')?.standingPayment).toBe('2026-E2-041 (pending)');
  });

  test('a relayed swap names our own send beside the fill', () => {
    const m = parsePaymentSwaps([{
      payment_id: 9, network: 'eth', tx_hash: '#0xe0', sent_tx_hash: '#0xc1', wallet: '#0xb7', received: [{ token: 'USDC', amount: 1 }], received_usd: 1,
    }]);
    expect(m.get('9')?.txHash).toBe('0xe0');
    expect(m.get('9')?.sentTxHash).toBe('0xc1');
  });

  test('a row not of the table\'s shape is left out', () => {
    const m = parsePaymentSwaps([
      { payment_id: 1, network: 'btc', tx_hash: '#x', wallet: '#w', received: [{ token: 'USDC', amount: 1 }], received_usd: 1 },
      { payment_id: 2, network: 'sol', tx_hash: '#', wallet: '#w', received: [{ token: 'USDC', amount: 1 }], received_usd: 1 },
      { payment_id: 3, network: 'sol', tx_hash: '#x', wallet: '#w', received: [], received_usd: 1 },
      { payment_id: 4, network: 'sol', tx_hash: '#x', wallet: '#w', received: 'not json', received_usd: 1 },
    ]);
    expect(m.size).toBe(0);
  });
});

describe('what the order sheet says', () => {
  test('the swap in one line', () => {
    expect(swapSentence({ network: 'sol', nativeSpent: 3.291051994, nativeSymbol: 'SOL', received: [{ token: 'USDC', amount: 200.134196 }] }))
      .toBe('Swapped 3.291051994 SOL → 200.134196 USDC');
    expect(swapSentence({ network: 'eth', nativeSpent: null, nativeSymbol: null, received: [{ token: 'USDC', amount: 150.25 }] }))
      .toBe('Swap kept 150.25 USDC (no ETH leaving the wallet showed on-chain)');
  });

  test('a swap that spent less of the coin than its payments brought in is flagged; the network fee on top is not', () => {
    expect(swapShortfall({ nativeSpent: 3.291051994, nativeSymbol: 'SOL', sharedNative: 3.289041994 })).toBeNull();
    expect(swapShortfall({ nativeSpent: 3.288, nativeSymbol: 'SOL', sharedNative: 3.289041994 })).toBeNull(); // within dust
    expect(swapShortfall({ nativeSpent: 2, nativeSymbol: 'SOL', sharedNative: 3.289041994 })).toMatch(/spent 2 SOL, less than the 3.289041994 SOL/);
    expect(swapShortfall({ nativeSpent: null, nativeSymbol: null, sharedNative: 3 })).toBeNull();
  });
});

// Order 2026-E2-215's swap (2026-12-11), as the chain holds it: our wallet sends 0.306006 ETH into a 1inch
// Fusion order, and a resolver fills it in another transaction that sends the wallet 440.045021 USDC.
const OUR_W = '0xb717842b46a9C1ff891Cc607Ac1FFD519D735a65';
const SETTINGS_W = '0xC390fcba9Dc111eA49F8147808304e4A8901b81c';
const FACTORY = '0xe12e0f117d23a5ccc57f8935cd8c4e80cd91ff01';
const ONEINCH = '0x111111125421ca6dc452d289314280a0f8842a65';
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const CLONE = '0xd7752f07ce93b6c5220a8bd6e613ab3768539465';
const RESOLVER = '0xaa700e1ea7dadb5d426fab0b70f88013c2cd13bc';
const RESOLVER_EOA = '0x4b8e92d6ce22163c15dcd0574f058d2050f85295';
const PAYOUT = '0x399740157391a9f1bf4e9921a8834f9bc8f2678e';
const CUSTOMER = '0xe327c56f91d07dc44cb5cc32c39e69a8a88ed0ae';
const SEND = '0xc12f4135ba6bf8045cbec2daaf4bee3c4f4cf91fc54a4977e471fbb7a0718e5f';
const FILL = '0xe022747fa42029f558a867c8573ff5bb81ef793e56d2f976e4b74453b18212a1';
const ORDER = '2e9746febfddf4689eea6c086edc3662f66dd1f4df3f40e2f589ac95fbe612e8';
const OTHER_ORDER = '11'.repeat(32);
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const T_FILLED = '0xfec331350fce78ba658e082a71da20ac9f8d798a99b3c79681c8440cbfe77e07';
const T_CREATED = '0x283d7294adf3707552a0898f20486ec8259aa76a7911d7e12229462afe5d3268';
const AT = '2026-12-11T17:01:59.000Z';
/** the customer's own 0.30600606 ETH, an hour before the swap */
const PAID = '0x778bfa85d6d9e22d3bf3ff9ecf220af52c5ca763474fd0ffd861a229022ec939';

const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const num = (n: bigint) => n.toString(16).padStart(64, '0');
type RawLog = { address: string; topic0: string; topic1: string | null; topic2: string | null; topic3: string | null; data: string };
const log = (address: string, topics: string[], data: string): RawLog =>
  ({ address, topic0: topics[0], topic1: topics[1] ?? null, topic2: topics[2] ?? null, topic3: topics[3] ?? null, data: '0x' + data });
const transfer = (token: string, from: string, to: string, units: bigint) => log(token, [T_TRANSFER, '0x' + pad(from), '0x' + pad(to)], num(units));
const created = (maker: string, order = ORDER, at = FACTORY) => log(at, [T_CREATED], pad(maker) + order + pad(CLONE) + num(306006000000000000n));
const filled = (order = ORDER, at = ONEINCH) => log(at, [T_FILLED], order + num(0n));

const sendTx = (over: Record<string, unknown> = {}) => ({
  hash: SEND, from_address: OUR_W.toLowerCase(), to_address: FACTORY, value: '306006000000000000', receipt_status: '1', block_timestamp: AT,
  logs: [created(OUR_W)], ...over,
});
const fillTx = (over: Record<string, unknown> = {}) => ({
  hash: FILL, from_address: RESOLVER_EOA, to_address: RESOLVER, value: '47', receipt_status: '1', block_timestamp: AT,
  logs: [
    transfer(WETH, CLONE, RESOLVER, 306006000000000000n),
    transfer(USDC, RESOLVER, PAYOUT, 440925111n),
    transfer(USDC, PAYOUT, OUR_W, 440045021n),
    filled(),
  ], ...over,
});

const ethWallets = {
  eth: { address: OUR_W, source: 'order' as const, optionRail: 'eth', token: 'PYUSD', ours: [SETTINGS_W, OUR_W], oursDigest: 'd' },
};
const KEYS = { moralis_api_key: 'KEY' };

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
/** Moralis over these transactions: by hash, a wallet's own history, and its token transfers. */
function chain(sent: ReturnType<typeof sendTx>[], opts: { cursor?: string | null; paidAt?: string } = {}): string[] {
  const txs = [...sent, sendTx({ hash: PAID, from_address: CUSTOMER, to_address: OUR_W.toLowerCase(), value: '306006060000000000', logs: [], block_timestamp: opts.paidAt ?? '2026-12-11T16:06:59.000Z' })];
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const path = url.pathname.replace('/api/v2.2/', '');
    if (path.startsWith('transaction/')) {
      const tx = txs.find(x => x.hash === path.slice('transaction/'.length).toLowerCase());
      return tx ? ok(tx) : new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    }
    const wallet = path.split('/')[0].toLowerCase();
    if (path.endsWith('/erc20/transfers')) {
      const result = txs.flatMap(x => (x.logs as RawLog[]).filter(l => l.topic0 === T_TRANSFER && l.address === USDC && l.topic2 === '0x' + pad(wallet))
        .map(l => ({ address: USDC, transaction_hash: x.hash, to_address: wallet, from_address: '0x' + String(l.topic1).slice(-40), value: BigInt(l.data).toString(), block_timestamp: x.block_timestamp })));
      return ok({ result, cursor: null });
    }
    const result = txs.filter(x => x.from_address === wallet || x.to_address === wallet)
      .map(x => ({ hash: x.hash, from_address: x.from_address, to_address: x.to_address, value: x.value, receipt_status: x.receipt_status, block_timestamp: x.block_timestamp }));
    return ok({ result, cursor: opts.cursor ?? null });
  }) as typeof fetch;
  return calls;
}

describe('a relayed (1inch Fusion) swap', () => {
  const asLogs = (ls: RawLog[]): EvmLog[] => ls.map(l => ({ address: l.address, data: l.data, topics: [l.topic0, l.topic1, l.topic2, l.topic3].filter((t): t is string => !!t) }));

  test('the order hash is read only from 1inch itself, and only for our wallet', () => {
    expect(fusionFills(asLogs([filled()]))).toEqual(['0x' + ORDER]);
    expect(fusionFills(asLogs([filled(ORDER, RESOLVER)]))).toEqual([]);
    expect(fusionFills(asLogs([log(ONEINCH, [T_FILLED], ORDER)]))).toEqual([]);
    expect(fusionOrdersPlaced(asLogs([created(OUR_W)]), OUR_W)).toEqual([{ orderHash: '0x' + ORDER, clone: CLONE }]);
    expect(fusionOrdersPlaced(asLogs([created(CUSTOMER)]), OUR_W)).toEqual([]);
    expect(fusionOrdersPlaced(asLogs([created(OUR_W, ORDER, RESOLVER)]), OUR_W)).toEqual([]);
  });

  test('a fill counts only the ETH it took from the order', () => {
    const order = { orderHash: '0x' + ORDER, clone: CLONE };
    expect(fusionEthTaken(asLogs([transfer(WETH, CLONE, RESOLVER, 100000000000000000n), transfer(WETH, RESOLVER, CLONE, 5n), transfer(USDC, CLONE, RESOLVER, 7n)]), 'eth', order)).toBe(0.1);
    expect(fusionEthTaken([], 'eth', order)).toBeNull();
  });

  for (const [what, pasted] of [['the fill', FILL], ['our own send', SEND]] as const) {
    test(`pasting ${what} reads the whole swap, recorded under the fill`, async () => {
      chain([sendTx(), fillTx()]);
      const r = await lookupSwap('eth', pasted.toUpperCase().replace('0X', '0x'), KEYS, ethWallets, PAID);
      expect(r).toEqual({
        network: 'eth', nativeSymbol: 'ETH', nativeSpent: 0.306006, received: [{ token: 'USDC', amount: 440.045021 }], receivedUsd: 440.045021,
        wallet: { address: OUR_W, source: 'order', label: expect.stringContaining("this order's ETH wallet") },
        txHash: FILL, sentTxHash: SEND, at: AT,
      });
    });
  }

  test('a fill whose ETH to our wallet could not all be counted is not valued, whichever hash was pasted', async () => {
    const internal = [
      { type: 'CALL', from: RESOLVER, to: RESOLVER, value: '0', error: 'Reverted' },
      { type: 'CALL', from: RESOLVER, to: OUR_W, value: '1000000000000000', error: null },
    ];
    for (const pasted of [FILL, SEND]) {
      chain([sendTx(), fillTx({ internal_transactions: internal })]);
      await expect(lookupSwap('eth', pasted, KEYS, ethWallets, PAID)).rejects.toThrow(/inside this swap .* it is not recorded/);
    }
  });

  test("a customer's payment is never taken for our swap: not a plain transfer, not their own 1inch swap, not beside an order of ours", async () => {
    const plain = { ...fillTx({ from_address: CUSTOMER, logs: [transfer(USDC, CUSTOMER, OUR_W, 440045021n)] }), hash: '0x' + 'a1'.repeat(32) };
    const theirs = { ...fillTx({ logs: [transfer(USDC, PAYOUT, OUR_W, 440045021n), filled(OTHER_ORDER)] }), hash: '0x' + 'a2'.repeat(32) };
    chain([sendTx(), plain, theirs]);
    await expect(lookupSwap('eth', plain.hash, KEYS, ethWallets, PAID)).rejects.toThrow(/fills no 1inch order that wallet placed.*add it as a payment instead/);
    await expect(lookupSwap('eth', theirs.hash, KEYS, ethWallets, PAID)).rejects.toThrow(/fills no 1inch order that wallet placed/);
    // our send pasted while only customers' money arrived: never matched to it by time or amount
    await expect(lookupSwap('eth', SEND, KEYS, ethWallets, PAID)).rejects.toThrow(/no stablecoin has arrived from that order yet/);
  });

  test('a send our wallet did not sign proves nothing, though it names our wallet as maker', async () => {
    chain([sendTx({ from_address: CUSTOMER }), fillTx()]);
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/fills no 1inch order/);
  });

  test('a search that could not finish is never read as "not ours"', async () => {
    chain([fillTx()], { cursor: 'more' });
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/could not be checked/);
    await expect(lookupTxPayment('eth', FILL, KEYS, ethWallets)).rejects.toThrow(/could not be checked/);
  });

  test('pasted as a payment, the fill of our own order is put to a person, never recorded', async () => {
    chain([sendTx(), fillTx()]);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.needsPerson).toMatch(/1inch swap our own wallet .* placed .*not a buyer's payment/);
  });

  test("a transaction that filled our order and paid the wallet again beside it is neither our swap nor a payment", async () => {
    const both = fillTx();
    both.logs = [...both.logs, transfer(USDC, RESOLVER, OUR_W, 200000000n), filled(OTHER_ORDER)];
    chain([sendTx(), both]);
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/paid this order's ETH wallet .* more than once.*may be a customer's payment/);
    await expect(lookupSwap('eth', SEND, KEYS, ethWallets, PAID)).rejects.toThrow(/more than once/);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.needsPerson).toMatch(/some or all of the 640.045021 USDC .* may be a customer's/);
  });

  test("a customer's order filled beside one of our OTHER wallet's is not called our swap: the one receipt may be theirs", async () => {
    const both = fillTx();
    both.logs = [...both.logs, filled(OTHER_ORDER)];
    chain([sendTx({ from_address: SETTINGS_W.toLowerCase(), logs: [created(SETTINGS_W)] }), both]);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.needsPerson).toMatch(/some or all of the 440.045021 USDC .* may be a customer's/);
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/fills no 1inch order that wallet placed/);
  });

  test("a customer's order filled beside ours, paying someone else, leaves our swap readable", async () => {
    const both = fillTx();
    both.logs = [...both.logs, transfer(USDC, RESOLVER, CUSTOMER, 200000000n), filled(OTHER_ORDER)];
    chain([sendTx(), both]);
    expect((await lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).receivedUsd).toBe(440.045021);
  });

  test('so is one another wallet of ours placed', async () => {
    chain([sendTx({ from_address: SETTINGS_W.toLowerCase(), logs: [created(SETTINGS_W)] }), fillTx()]);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.needsPerson).toMatch(/not a buyer's payment/);
  });

  test("a customer's own 1inch swap into our wallet still counts as their payment", async () => {
    chain([sendTx({ logs: [created(OUR_W, OTHER_ORDER)] }), fillTx()]);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.needsPerson).toBeNull();
    expect(r.amountUsd).toBe(440.045021);
  });

  test('a payment that is no 1inch fill asks for nothing more than its own transaction', async () => {
    const calls = chain([fillTx({ from_address: CUSTOMER, logs: [transfer(USDC, CUSTOMER, OUR_W, 359300348n)] })]);
    const r = await lookupTxPayment('eth', FILL, KEYS, ethWallets);
    expect(r.amountUsd).toBe(359.300348);
    expect(calls.length).toBe(1);
  });

  test('a swap made in one transaction still reads as before, with no send beside it', async () => {
    chain([fillTx({ from_address: OUR_W.toLowerCase(), value: '306006000000000000', logs: [transfer(USDC, RESOLVER, OUR_W, 440045021n)] })]);
    const r = await lookupSwap('eth', FILL, KEYS, ethWallets, PAID);
    expect(r.nativeSpent).toBe(0.306006);
    expect(r.txHash).toBe(FILL);
    expect(r.sentTxHash).toBeNull();
  });
});

describe('a swap counts as the payment it converted (1790110300)', () => {
  test('one made before the payment arrived did not convert it', async () => {
    chain([sendTx(), fillTx()], { paidAt: '2026-12-11T17:02:11.000Z' });
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/made before this payment arrived/);
  });

  test("a relayed swap is as old as our send, not its fill", async () => {
    chain([sendTx({ block_timestamp: '2026-12-11T16:00:00.000Z' }), fillTx()]);
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/made before this payment arrived/);
    await expect(lookupSwap('eth', SEND, KEYS, ethWallets, PAID)).rejects.toThrow(/made before this payment arrived/);
  });

  test('one in the very block the payment landed in is taken', async () => {
    chain([sendTx(), fillTx()], { paidAt: AT });
    expect((await lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).receivedUsd).toBe(440.045021);
  });

  test('a time the chain does not give is a retry, never a pass', async () => {
    chain([fillTx({ from_address: OUR_W.toLowerCase(), value: '306006000000000000', logs: [transfer(USDC, RESOLVER, OUR_W, 440045021n)] })], { paidAt: '' });
    await expect(lookupSwap('eth', FILL, KEYS, ethWallets, PAID)).rejects.toThrow(/Could not read when/);
  });

  const row = { count_usd: '440.05', native_counted: '0.306006', refusal: null, override_usd: null, due_usd: '440.00', received_after_usd: '440.05', status_after: 'matched' };
  test('the operator reads the figure and what it makes of the order before confirming', () => {
    const say = (over: Record<string, unknown> = {}) => swapPreviewSentence(parseSwapPreview({ ...row, ...over })!);
    expect(say()).toBe('This counts $440.05 as what the customer paid here. The order is due $440.00 and will have received $440.05: matched.');
    expect(say({ count_usd: '430', received_after_usd: '430', status_after: 'short' })).toContain(': $10.00 short.');
    expect(say({ count_usd: '452.5', received_after_usd: '452.5', status_after: 'over' })).toContain(': $12.50 over.');
    expect(say({ override_usd: '440' })).toContain('an override of $440.00, which still decides');
    expect(say({ due_usd: null, received_after_usd: null, status_after: null })).toBe('This counts $440.05 as what the customer paid here.');
    expect(say({ count_usd: null, refusal: 'All the ETH this swap spent is already recorded on 2026-E2-036.', status_after: null })).toBe('All the ETH this swap spent is already recorded on 2026-E2-036.');
  });

  test('an answer that is neither a figure nor a reason is not one', () => {
    expect(parseSwapPreview(null)).toBeNull();
    expect(parseSwapPreview({})).toBeNull();
    expect(parseSwapPreview({ ...row, refusal: 'both' })).toBeNull();
  });

  test('the sheet knows a counted swap from one shown only', () => {
    const base = { payment_id: 1, network: 'eth', tx_hash: '#0xe0', wallet: '#0xb7', received: [{ token: 'USDC', amount: 440.045021 }], received_usd: '440.045021' };
    expect(parsePaymentSwaps([{ ...base, counted_usd: '440.05' }]).get('1')?.countedUsd).toBe(440.05);
    expect(parsePaymentSwaps([{ ...base, counted_usd: null }]).get('1')?.countedUsd).toBeNull();
  });
});
