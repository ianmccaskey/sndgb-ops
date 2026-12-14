// ETH that reaches a wallet inside a transaction, through a contract (2026-12-13, order 2026-E2-376:
// a Coinbase batch withdrawal). Outside src/, so UI Bakery never compiles it. Run from the repo root:  bun test ./tests/
import { afterEach, describe, expect, test } from 'bun:test';
import { internalEthTransfers } from '../src/lib/moralis';
import { lookupSwap, lookupTxPayment } from '../src/lib/verifyPayment';

const OUR_W = '0xb717842b46a9C1ff891Cc607Ac1FFD519D735a65';
const OURS_OTHER = '0xC390fcba9Dc111eA49F8147808304e4A8901b81c';
const CB_SIGNER = '0x7830c87c02e56aff27fa8ab1241711331fa86f43';
const CB_BATCHER = '0xa9d1e08c7793af67e9d92fe308d5697fb81d3e43';
const SOMEONE = '0x264bd8291fae1d75db2c5f573b07faa6715997b5';
const ROUTER = '0x66a9893cc07d91d95644aedd05d03f95e1dba8af';
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AT = '2026-12-14T00:03:11.000Z';
const PAID = '0x7679a49294beb8c5954f12955b367094312356219839cdaec707e74976165c7e';
const SWAP = '0x' + 'ab'.repeat(32);

const call = (from: string, to: string | null, value: string, over: Record<string, unknown> = {}) =>
  ({ type: 'CALL', from, to, value, gas: '0', gas_used: '0', input: '0x', output: '0x', error: null, ...over });
const root = (from: string, to: string, value: bigint) => ({ from: from.toLowerCase(), to: to.toLowerCase(), value });

describe('internalEthTransfers', () => {
  test('a Coinbase batch withdrawal: the call that paid the wallet is read, the zero-value ones are not', () => {
    const r = internalEthTransfers(
      [call(CB_SIGNER, CB_BATCHER, '0'), call(CB_BATCHER, SOMEONE, '10000000000000000'), call(CB_BATCHER, OUR_W, '469656130000000000')],
      root(CB_SIGNER, CB_BATCHER, 0n), AT,
    );
    expect(r.unread).toBe(false);
    expect(r.transfers).toEqual([
      { token: 'ETH', amount: 0.01, from: CB_BATCHER, to: SOMEONE.toLowerCase(), at: AT },
      { token: 'ETH', amount: 0.46965613, from: CB_BATCHER, to: OUR_W.toLowerCase(), at: AT },
    ]);
  });

  test("the transaction's own call, listed again, is dropped once; a second identical call is not", () => {
    const own = call(SOMEONE, OUR_W, '500000000000000000');
    expect(internalEthTransfers([own], root(SOMEONE, OUR_W, 500000000000000000n), AT).transfers).toEqual([]);
    expect(internalEthTransfers([own, { ...own }], root(SOMEONE, OUR_W, 500000000000000000n), AT).transfers.length).toBe(1);
    // the same addresses with another value are another call
    expect(internalEthTransfers([own], root(SOMEONE, OUR_W, 1n), AT).transfers.length).toBe(1);
  });

  test('only a plain CALL moves ETH: a delegatecall, staticcall or create does not', () => {
    const r = internalEthTransfers([
      call(ROUTER, OUR_W, '7', { type: 'DELEGATECALL' }),
      call(ROUTER, OUR_W, '7', { type: 'STATICCALL' }),
      call(ROUTER, OUR_W, '7', { type: 'CALLCODE' }),
      call(ROUTER, null, '7', { type: 'CREATE' }),
      call(ROUTER, OUR_W, '7', { type: 'call' }),
    ], root(SOMEONE, ROUTER, 0n), AT);
    expect(r).toEqual({ transfers: [{ token: 'ETH', amount: 7e-18, from: ROUTER, to: OUR_W.toLowerCase(), at: AT }], unread: false });
  });

  test('when any call failed, no internal ETH counts: a call that succeeded inside a failed one moved nothing', () => {
    const r = internalEthTransfers(
      [call(ROUTER, ROUTER, '0', { error: 'Reverted' }), call(ROUTER, OUR_W, '1000000000000000000')],
      root(SOMEONE, ROUTER, 0n), AT,
    );
    expect(r).toEqual({ transfers: [], unread: true });
    // a failed call where no ETH moved inside changes nothing and says nothing
    expect(internalEthTransfers([call(ROUTER, ROUTER, '0', { error: 'Reverted' })], root(SOMEONE, ROUTER, 0n), AT))
      .toEqual({ transfers: [], unread: false });
  });

  test('an answer not of the shape read here counts nothing and says so', () => {
    const r0 = root(SOMEONE, ROUTER, 0n);
    expect(internalEthTransfers(undefined, r0, AT)).toEqual({ transfers: [], unread: false });
    expect(internalEthTransfers('x', r0, AT)).toEqual({ transfers: [], unread: true });
    expect(internalEthTransfers([call(ROUTER, OUR_W, '1'), call(ROUTER, OUR_W, '-1')], r0, AT)).toEqual({ transfers: [], unread: true });
    expect(internalEthTransfers([call(ROUTER, OUR_W, '1'), call('nope', OUR_W, '1')], r0, AT)).toEqual({ transfers: [], unread: true });
    expect(internalEthTransfers([call(ROUTER, OUR_W, '1'), { ...call(ROUTER, OUR_W, '1'), error: 5 }], r0, AT)).toEqual({ transfers: [], unread: true });
    expect(internalEthTransfers([null], r0, AT)).toEqual({ transfers: [], unread: true });
  });
});

const ethWallets = {
  eth: { address: OUR_W, source: 'order' as const, optionRail: 'eth', token: null, ours: [OURS_OTHER, OUR_W], oursDigest: 'd' },
};
const KEYS = { moralis_api_key: 'KEY' };
const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const usdcIn = (from: string, units: bigint) =>
  ({ address: USDC, topic0: T_TRANSFER, topic1: '0x' + pad(from), topic2: '0x' + pad(OUR_W), topic3: null, data: '0x' + units.toString(16).padStart(64, '0') });

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
/** Moralis answering transactions by hash; every URL asked for is kept. */
function moralis(txs: Record<string, unknown>[]): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url.toString());
    const hash = url.pathname.replace('/api/v2.2/transaction/', '').toLowerCase();
    const tx = txs.find(x => x.hash === hash);
    return tx
      ? new Response(JSON.stringify(tx), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
  }) as typeof fetch;
  return urls;
}
const coinbaseWithdrawal = (internal: unknown[]) => ({
  hash: PAID, from_address: CB_SIGNER, to_address: CB_BATCHER, value: '0', receipt_status: '1', block_timestamp: AT, logs: [],
  internal_transactions: internal,
});

describe('Verify reads ETH a contract sent the wallet', () => {
  test("2026-E2-376: a Coinbase batch withdrawal's ETH is read as the customer's, to be priced by a person", async () => {
    const urls = moralis([coinbaseWithdrawal([call(CB_BATCHER, SOMEONE, '1000'), call(CB_BATCHER, OUR_W, '469656130000000000')])]);
    const r = await lookupTxPayment('eth', PAID, KEYS, ethWallets);
    expect(r.amountUsd).toBe(0);
    expect(r.nativeAmount).toBe(0.46965613);
    expect(r.nativeSymbol).toBe('ETH');
    expect(r.needsPerson).toBeNull();
    expect(r.note).toBe('');
    expect(r.payers.senders).toEqual([CB_BATCHER]);
    expect(urls[0]).toContain('include=internal_transactions');
  });

  test('a plain transfer whose own call Moralis lists again is counted once', async () => {
    moralis([{
      hash: PAID, from_address: SOMEONE, to_address: OUR_W.toLowerCase(), value: '300000000000000000', receipt_status: '1', block_timestamp: AT, logs: [],
      internal_transactions: [call(SOMEONE, OUR_W, '300000000000000000')],
    }]);
    expect((await lookupTxPayment('eth', PAID, KEYS, ethWallets)).nativeAmount).toBe(0.3);
  });

  test('a withdrawal with a failed call is not read, and Verify says why', async () => {
    moralis([coinbaseWithdrawal([call(CB_BATCHER, SOMEONE, '1000', { error: 'out of gas' }), call(CB_BATCHER, OUR_W, '469656130000000000')])]);
    await expect(lookupTxPayment('eth', PAID, KEYS, ethWallets)).rejects.toThrow(/No transfer to .* found in this tx\. ETH also moved inside this transaction .* could not be read safely .* set an override/);
  });

  test('a stablecoin payment still counts beside internal ETH that could not be read, with a note saying so', async () => {
    moralis([{
      ...coinbaseWithdrawal([call(ROUTER, ROUTER, '0', { error: 'Reverted' }), call(ROUTER, OUR_W, '1000000000000000')]),
      from_address: SOMEONE, to_address: ROUTER, logs: [usdcIn(ROUTER, 250000000n)],
    }]);
    const r = await lookupTxPayment('eth', PAID, KEYS, ethWallets);
    expect(r.amountUsd).toBe(250);
    expect(r.nativeAmount).toBeNull();
    expect(r.note).toMatch(/not counted: its calls could not be read safely/);
  });

  test('a transaction with no internal calls reads as before', async () => {
    moralis([{ hash: PAID, from_address: SOMEONE, to_address: OUR_W.toLowerCase(), value: '300000000000000000', receipt_status: '1', block_timestamp: AT, logs: [] }]);
    const r = await lookupTxPayment('eth', PAID, KEYS, ethWallets);
    expect(r.nativeAmount).toBe(0.3);
    expect(r.note).toBe('');
  });
});

describe('our own swap with ETH handed back inside it', () => {
  test('the ETH the router returned is not counted as spent', async () => {
    moralis([
      coinbaseWithdrawal([call(CB_BATCHER, OUR_W, '469656130000000000')]),
      {
        hash: SWAP, from_address: OUR_W.toLowerCase(), to_address: ROUTER, value: '500000000000000000', receipt_status: '1',
        block_timestamp: '2026-12-14T00:21:23.000Z', logs: [usdcIn(ROUTER, 693479488n)],
        internal_transactions: [call(ROUTER, WETH, '469656000000000000'), call(ROUTER, OUR_W, '30344000000000000')],
      },
    ]);
    const r = await lookupSwap('eth', SWAP, KEYS, ethWallets, PAID);
    expect(r.nativeSpent).toBe(0.469656);
    expect(r.receivedUsd).toBe(693.479488);
    expect(r.sentTxHash).toBeNull();
  });
});
