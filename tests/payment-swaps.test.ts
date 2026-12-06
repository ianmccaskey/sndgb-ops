// Our swap of a member's native-coin payment into a stablecoin (1790109400):
// what lookupSwap reads from one transaction, and what the order sheet shows.
// Outside src/, so UI Bakery never compiles it. Run from the repo root:  bun test tests
import { describe, expect, test } from 'bun:test';
import { swapFromTransfers } from '../src/lib/verifyPayment';
import { parsePaymentSwaps, swapSentence, swapShortfall } from '../src/lib/paymentSwaps';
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
      network: 'sol', txHash: '5bsBX5', wallet: SOL_W, nativeSymbol: 'SOL', nativeSpent: 3.291051994,
      received: [{ token: 'USDC', amount: 200.134196 }], receivedUsd: 200.134196, recordedBy: 'Ian McCaskey',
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
