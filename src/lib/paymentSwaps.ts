/*
 * Our swap of a member's native-coin payment into a stablecoin (1790109400,
 * Ian 2026-12-06: "I want to be able to easily see the swap to confirm that
 * money is in our wallet"), as the order sheet shows it under the payment:
 * listOrderPaymentSwaps' rows keyed by payment, and the sentences it prints.
 * A swap the operator confirmed counts as the payment's value (1790110300):
 * the database works out the share and writes it on the payment, and
 * everything that sums payments reads it there, never from a swap. The swap
 * itself is read on-chain by lookupSwap (src/lib/verifyPayment.ts).
 */
import { dbText } from '@/lib/dbText';
import { fmtUSD } from '@/lib/fmt';
import type { TxGain } from '@/lib/txNet';
import { NATIVE_DUST } from '@/lib/txNet';

export type PaymentSwap = {
  network: 'eth' | 'base' | 'sol';
  /** the transaction the stablecoin arrived in */
  txHash: string;
  /** a relayed swap's other half (1790110100): our own transaction that sent the ETH; null for a swap made in one */
  sentTxHash: string | null;
  /** the receiving wallet the swap was read against */
  wallet: string;
  nativeSymbol: 'ETH' | 'SOL' | null;
  /** the native coin the wallet spent in the swap; null when the chain showed none */
  nativeSpent: number | null;
  /** the stablecoins the wallet kept, largest first */
  received: TxGain[];
  receivedUsd: number;
  /** what it counts as on this payment (1790110300); null = shown only */
  countedUsd: number | null;
  recordedBy: string;
  recordedAt: string;
  /** other orders whose payments the same swap converted */
  alsoOrders: string[];
  /** what every standing payment the swap converts brought in, in the native coin */
  sharedNative: number | null;
  /**
   * "2026-E2-036 (pending)": an order where the swap's hash also stands as a
   * payment, added after the swap was recorded. Our swap is no customer's
   * money, so the operator rejects that payment.
   */
  standingPayment: string | null;
};

type Row = {
  payment_id?: unknown; network?: unknown; tx_hash?: unknown; sent_tx_hash?: unknown; wallet?: unknown; native_symbol?: unknown;
  native_spent?: unknown; received?: unknown; received_usd?: unknown; counted_usd?: unknown; recorded_by?: unknown; recorded_at?: unknown;
  also_orders?: unknown; shared_native?: unknown; standing_payment?: unknown;
};

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const json = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
};

/** The action's rows → each payment's swap. A row that is not the table's shape is left out, never guessed. */
export function parsePaymentSwaps(rows: Row[]): Map<string, PaymentSwap> {
  const out = new Map<string, PaymentSwap>();
  for (const r of rows) {
    const id = r.payment_id == null ? '' : String(r.payment_id);
    const network = r.network === 'eth' || r.network === 'base' || r.network === 'sol' ? r.network : null;
    const txHash = dbText(r.tx_hash).trim();
    const wallet = dbText(r.wallet).trim();
    const receivedUsd = num(r.received_usd);
    const rawReceived = json(r.received);
    if (!id || !network || !txHash || !wallet || receivedUsd == null || !Array.isArray(rawReceived)) continue;
    const received: TxGain[] = [];
    for (const g of rawReceived) {
      const token = g && typeof g === 'object' ? (g as { token?: unknown }).token : null;
      const amount = g && typeof g === 'object' ? num((g as { amount?: unknown }).amount) : null;
      if (typeof token === 'string' && amount != null && amount > 0) received.push({ token, amount });
    }
    if (received.length === 0) continue;
    const also = json(r.also_orders);
    out.set(id, {
      network, txHash, sentTxHash: dbText(r.sent_tx_hash).trim() || null, wallet,
      nativeSymbol: r.native_symbol === 'ETH' || r.native_symbol === 'SOL' ? r.native_symbol : null,
      nativeSpent: num(r.native_spent),
      received, receivedUsd, countedUsd: num(r.counted_usd),
      recordedBy: r.recorded_by == null ? '' : String(r.recorded_by),
      recordedAt: r.recorded_at == null ? '' : String(r.recorded_at),
      alsoOrders: Array.isArray(also) ? also.filter((o): o is string => typeof o === 'string') : [],
      sharedNative: num(r.shared_native),
      standingPayment: typeof r.standing_payment === 'string' && r.standing_payment.trim() ? r.standing_payment.trim() : null,
    });
  }
  return out;
}

const fmt = (n: number) => String(Math.round(n * 1e9) / 1e9);

/** "Swapped 3.291051994 SOL → 200.134196 USDC", or "Swap kept 200.134196 USDC" when the chain showed no native coin leaving. */
export function swapSentence(s: Pick<PaymentSwap, 'network' | 'nativeSpent' | 'nativeSymbol' | 'received'>): string {
  const got = s.received.map(g => `${fmt(g.amount)} ${g.token}`).join(' + ');
  return s.nativeSpent != null && s.nativeSymbol
    ? `Swapped ${fmt(s.nativeSpent)} ${s.nativeSymbol} → ${got}`
    : `Swap kept ${got} (no ${s.network === 'sol' ? 'SOL' : 'ETH'} leaving the wallet showed on-chain)`;
}

/** previewPaymentSwap's row: what counting a swap would do to the order. */
export type SwapPreview = {
  countUsd: number | null;
  /** why it counts nothing; null when it counts */
  refusal: string | null;
  overrideUsd: number | null;
  dueUsd: number | null;
  receivedAfterUsd: number | null;
  statusAfter: 'matched' | 'short' | 'over' | null;
};

export function parseSwapPreview(r: Record<string, unknown> | null | undefined): SwapPreview | null {
  if (!r) return null;
  const countUsd = num(r.count_usd);
  const refusal = typeof r.refusal === 'string' && r.refusal.trim() ? r.refusal.trim() : null;
  // exactly one of the two: anything else is not the function's answer
  if ((countUsd == null) === (refusal == null)) return null;
  const s = r.status_after;
  return {
    countUsd, refusal, overrideUsd: num(r.override_usd), dueUsd: num(r.due_usd), receivedAfterUsd: num(r.received_after_usd),
    statusAfter: s === 'matched' || s === 'short' || s === 'over' ? s : null,
  };
}

/** What the operator reads before confirming: the figure, and what it makes of the order. */
export function swapPreviewSentence(v: SwapPreview): string {
  if (v.countUsd == null) return v.refusal ?? 'This swap can\'t be counted: set an override.';
  const counts = `This counts ${fmtUSD(v.countUsd)} as what the customer paid here.`;
  if (v.overrideUsd != null) return `${counts} The order has an override of ${fmtUSD(v.overrideUsd)}, which still decides what it received.`;
  if (v.dueUsd == null || v.receivedAfterUsd == null || v.statusAfter == null) return counts;
  const order = `The order is due ${fmtUSD(v.dueUsd)} and will have received ${fmtUSD(v.receivedAfterUsd)}`;
  const gap = fmtUSD(Math.abs(v.dueUsd - v.receivedAfterUsd));
  return `${counts} ${order}: ${v.statusAfter === 'matched' ? 'matched' : `${gap} ${v.statusAfter}`}.`;
}

/**
 * A warning when the swap spent clearly less of the coin than the payments it
 * converts brought in: some of it is still unswapped or went elsewhere. The
 * swap pays its own network fee, so spending a little MORE is normal. Null
 * when it covers them or either side is unknown.
 */
export function swapShortfall(s: Pick<PaymentSwap, 'nativeSpent' | 'nativeSymbol' | 'sharedNative'>): string | null {
  if (s.nativeSpent == null || s.nativeSymbol == null || s.sharedNative == null) return null;
  if (s.nativeSpent >= s.sharedNative - NATIVE_DUST[s.nativeSymbol]) return null;
  return `This swap spent ${fmt(s.nativeSpent)} ${s.nativeSymbol}, less than the ${fmt(s.sharedNative)} ${s.nativeSymbol} its payments brought in: the rest is still unswapped or went elsewhere.`;
}
