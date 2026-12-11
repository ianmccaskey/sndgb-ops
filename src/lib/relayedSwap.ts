/*
 * Our swap of native ETH made through 1inch Fusion (1790110100, Ian
 * 2026-12-11, order 2026-E2-215: "Record our swap" refused a swap whose USDC
 * was in our wallet). Fusion is a RELAYED swap, two transactions instead of one:
 *
 *  1. OUR SEND: the receiving wallet signs it and sends its ETH to 1inch's
 *     native order factory, which logs NativeOrderCreated (maker, order hash,
 *     the order's own little contract, amount);
 *  2. THE FILL: a resolver signs it. 1inch's router logs OrderFilled with that
 *     same order hash, and the stablecoin lands in the wallet.
 *
 * Neither says the whole thing alone: the send keeps no stablecoin and the
 * fill is signed by a stranger, exactly like a customer's payment. The ORDER
 * HASH is the proof they are one swap: the factory logged it for a maker that
 * is our wallet, in a transaction our wallet signed, and the router logged it
 * filled. Nothing looser counts (a similar amount or a near time is never a
 * link): a customer's payment taken for our swap would be money hidden.
 *
 * Pure: reading the logs. The fetching is verifyPayment.ts's. Another
 * relayed service (CoW, UniswapX) is not read here and is refused there.
 */

/** One raw event log of a transaction. */
export type EvmLog = { address: string; topics: string[]; data: string };

/** 1inch Aggregation Router v6: the same address on Ethereum and Base. */
const ROUTER = '0x111111125421ca6dc452d289314280a0f8842a65';
/** 1inch Fusion's native order factory: the same address on Ethereum and Base. */
export const FUSION_FACTORY = '0xe12e0f117d23a5ccc57f8935cd8c4e80cd91ff01';
const WRAPPED_ETH: Record<'eth' | 'base', string> = {
  eth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  base: '0x4200000000000000000000000000000000000006',
};

/** OrderFilled(bytes32 orderHash, uint256 remainingAmount) */
const ORDER_FILLED = '0xfec331350fce78ba658e082a71da20ac9f8d798a99b3c79681c8440cbfe77e07';
/** NativeOrderCreated(address maker, bytes32 orderHash, address clone, uint256 amount), none indexed */
const NATIVE_ORDER_CREATED = '0x283d7294adf3707552a0898f20486ec8259aa76a7911d7e12229462afe5d3268';
/** Transfer(address,address,uint256) */
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export type FusionOrder = {
  orderHash: string;
  /** the order's own contract, which holds the ETH (wrapped) until a resolver takes it */
  clone: string;
};

/** A log's data as 32-byte words (lower-case hex, no 0x); null when it is not exactly `count` of them. */
function words(data: string, count: number): string[] | null {
  const hex = data.toLowerCase();
  if (!new RegExp(`^0x[0-9a-f]{${count * 64}}$`).test(hex)) return null;
  return Array.from({ length: count }, (_, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64));
}
/** A 32-byte word that is an address, or null when its high bytes are not empty. */
const asAddress = (word: string | undefined): string | null => {
  const m = /^(?:0x)?0{24}([0-9a-f]{40})$/.exec(String(word ?? '').toLowerCase());
  return m ? '0x' + m[1] : null;
};
const is = (l: EvmLog, address: string, topic0: string) =>
  l.address.toLowerCase() === address && (l.topics[0] ?? '').toLowerCase() === topic0;

/** The 1inch orders a transaction filled, by order hash. */
export function fusionFills(logs: EvmLog[]): string[] {
  const out = new Set<string>();
  for (const l of logs) {
    const w = is(l, ROUTER, ORDER_FILLED) ? words(l.data, 2) : null;
    if (w) out.add('0x' + w[0]);
  }
  return [...out];
}

/** The native orders a transaction placed for `wallet`. The caller has proved the wallet signed it. */
export function fusionOrdersPlaced(logs: EvmLog[], wallet: string): FusionOrder[] {
  const target = wallet.trim().toLowerCase();
  const out: FusionOrder[] = [];
  for (const l of logs) {
    const w = is(l, FUSION_FACTORY, NATIVE_ORDER_CREATED) ? words(l.data, 4) : null;
    const clone = w ? asAddress(w[2]) : null;
    if (w && clone && asAddress(w[0]) === target) out.push({ orderHash: '0x' + w[1], clone });
  }
  return out;
}

/**
 * The ETH a fill took from the order: the wrapped ETH that left the order's
 * own contract in it. An order filled in parts gives each fill only its
 * share, so a fill never claims ETH it did not take. Null when none shows.
 */
export function fusionEthTaken(logs: EvmLog[], network: 'eth' | 'base', order: FusionOrder): number | null {
  let wei = 0n;
  for (const l of logs) {
    if (!is(l, WRAPPED_ETH[network], TRANSFER) || asAddress(l.topics[1]) !== order.clone) continue;
    const w = words(l.data, 1);
    if (w) wei += BigInt('0x' + w[0]);
  }
  return wei > 0n ? Number(wei) / 1e18 : null;
}
