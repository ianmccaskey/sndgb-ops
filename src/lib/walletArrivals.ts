/*
 * Money that landed in a buy's wallet with no hash pasted (1790110000).
 *
 * Ian 2026-12-09, after asking why PYUSD sends were "taking forever": every
 * PYUSD claim had verified in under a second, but 860 PYUSD for 2026-E2-134
 * had sat in the Solana wallet since two minutes after the order was placed,
 * because nobody pasted its hash. An order turns paid only through a hash on
 * one of its payments, so money that arrives without one matches nothing.
 *
 * The scan, for one storefront campaign (Reconciliation's "No hash" tab):
 *   1. every transfer INTO the wallets its payment options name since its
 *      first order (listArrivalScanPlan; listEvmInbound / listSolInbound);
 *   2. what the database already holds for each hash (checkWalletArrivals):
 *      a live Ops payment, a live storefront claim or a recorded swap hides
 *      it; a rejection or a "handled" mark is shown with it;
 *   3. every other hash read in full and netted by the SAME rule as every
 *      payment (verifyPayment.ts fromTransfers over txNet.ts): what the
 *      wallet KEPT, its senders, and whether it was a move of our own money
 *      (our wallet signed, another wallet of ours signed or sent, our own
 *      stablecoins left), which is counted and never listed.
 *
 * Evidence for a person, nothing more: the scan writes nothing, records no
 * payment, matches no order. The operator adds the hash to an order through
 * the order sheet's own addPaymentHash (pending, then verified on-chain as
 * usual) or marks it handled with a reason. The hints below only rank the
 * campaign's owing orders by how close their remaining amount is.
 */

import { fromTransfers } from './verifyPayment';
import type { NetTransfer, TxGain } from './txNet';
import type { ReceivingWallet, WalletNetwork } from './receivingWallet';

/** One transfer into the wallet, as a provider's history listed it: a hint to read the hash in full. */
export type InboundHint = { hash: string; token: string; amount: number; from: string | null; at: string | null };
/** A wallet's history read: its hints, and where a page cap stopped it (`complete` false). */
export type InboundScan = { hints: InboundHint[]; complete: boolean; reachedAt: string | null };

/** A wallet to scan on one network (listArrivalScanPlan). */
export type ScanWallet = {
  network: WalletNetwork;
  address: string;
  /** ISO start: an hour before the campaign's first order */
  since: string;
  /** every address known as one of our wallets in this network's family */
  ours: string[];
  walletName: string | null;
  /** the tokens the campaign's options ask for at this address */
  tokens: string | null;
  /** other campaigns whose options name the same address */
  otherCampaigns: string | null;
};

/** What the database holds for one hash (checkWalletArrivals). */
export type KnownHash = {
  network: string;
  tx_hash: string;
  payment_order: string | null;
  claim_order: string | null;
  is_swap: boolean | string | null;
  rejected_on: string | null;
  handled_reason: string | null;
  handled_summary: string | null;
  handled_by: string | null;
  handled_at: string | null;
};

export type ArrivalHandled = { reason: string; summary: string | null; by: string; at: string | null };

/** Money our wallet kept in one transaction no payment, claim or swap holds. */
export type Arrival = {
  network: WalletNetwork;
  wallet: ScanWallet;
  hash: string;
  at: string | null;
  /** every token the wallet kept, largest first */
  gains: TxGain[];
  /** stablecoins kept, at face value */
  stableUsd: number;
  nativeAmount: number | null;
  nativeSymbol: string | null;
  /** who sent the kept money (payersOf); empty names nobody */
  senders: string[];
  /** false when a paying transfer named no sender or a kept token also left */
  sendersSure: boolean;
  /** orders this hash was rejected on (no order holds this money) */
  rejectedOn: string | null;
  handled: ArrivalHandled | null;
};

export type WalletNote = { wallet: ScanWallet; complete: boolean; reachedAt: string | null; error: string | null };
export type UnreadArrival = { network: WalletNetwork; hash: string; at: string | null; hint: string; error: string };

export type ArrivalScan = {
  arrivals: Arrival[];
  /** hashes a payment, claim or swap already holds */
  held: number;
  /** our own moves (signed or sent by a wallet of ours, our stablecoins out) and transfers that left again */
  ourMoves: number;
  /** arrivals under LIST_FLOOR: dust, mostly address-poisoning spam */
  dust: number;
  /** hashes that could not be read in full this time */
  unread: UnreadArrival[];
  wallets: WalletNote[];
};

/** A classified hash, kept between scans of one page (transactions don't change once final). */
export type ReadOutcome =
  | { kind: 'money'; gains: TxGain[]; stableUsd: number; nativeAmount: number | null; nativeSymbol: string | null; senders: string[]; sendersSure: boolean }
  | { kind: 'ours' };

export type ArrivalDeps = {
  listInbound(w: ScanWallet): Promise<InboundScan>;
  checkKnown(items: { network: WalletNetwork; hash: string }[]): Promise<KnownHash[]>;
  readTx(network: WalletNetwork, hash: string): Promise<{ transfers: NetTransfer[]; signers: string[] }>;
};

/** EVM hashes lower-case, Solana signatures as they are: the form every table stores. */
export function canonicalHash(network: string, hash: string): string {
  const h = hash.trim();
  return network !== 'sol' && /^0x[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : h;
}

const keyOf = (network: string, hash: string) => `${network}:${canonicalHash(network, hash)}`;
const truthy = (v: unknown) => v === true || v === 't' || v === 'true';
const fmtAmount = (n: number) => String(Math.round(n * 1e6) / 1e6);

/** "860 PYUSD" / "200 USDC + 0.4 SOL". */
export function gainsText(gains: TxGain[]): string {
  return gains.map(g => `${fmtAmount(g.amount)} ${g.token}`).join(' + ');
}

/** What a "handled" mark keeps of an arrival: what it was and who sent it, short. */
export function arrivalSummary(a: Pick<Arrival, 'gains' | 'senders' | 'network'>): string {
  const from = a.senders.length === 1 ? ` from ${a.senders[0].slice(0, 6)}…${a.senders[0].slice(-4)}` : '';
  return `${gainsText(a.gains)} on ${networkName(a.network)}${from}`.slice(0, 300);
}

export function networkName(n: string): string {
  return n === 'sol' ? 'Solana' : n === 'base' ? 'Base' : n === 'eth' ? 'Ethereum' : n.toUpperCase();
}

/**
 * Pure: one transaction read in full → the money our wallet kept, or "ours"
 * (a move of our own money, or nothing stayed). The netting and the
 * our-own-money rules are lookupTxPayment's (fromTransfers), never a copy.
 */
export function classifyArrival(transfers: NetTransfer[], network: WalletNetwork, wallet: ScanWallet, signers: string[]): ReadOutcome {
  const rw: ReceivingWallet & { address: string } = {
    address: wallet.address, source: 'order', optionRail: network, token: null, ours: wallet.ours, oursDigest: '',
  };
  const norm = (s: string | null | undefined) => (network === 'sol' ? String(s ?? '').trim() : String(s ?? '').trim().toLowerCase());
  if (!transfers.some(t => norm(t.to) === norm(wallet.address))) {
    // the history listed money coming in and the full read shows none: a person looks, nothing is hidden
    throw new Error('Read in full, this transaction shows nothing coming into the wallet, though its history listed a transfer. Open it on the explorer.');
  }
  let r;
  try {
    r = fromTransfers(transfers, network, rw, signers);
  } catch {
    // it came in and left again in the same transaction: nothing stayed
    return { kind: 'ours' };
  }
  if (r.needsPerson) return { kind: 'ours' };
  return {
    kind: 'money',
    gains: r.gains,
    stableUsd: r.amountUsd,
    nativeAmount: r.nativeAmount,
    nativeSymbol: r.nativeSymbol,
    senders: r.payers.senders,
    sendersSure: r.payers.sendersComplete && r.payers.keptAttributable,
  };
}

/**
 * The smallest arrival listed. A payment for a buy is never under a dollar;
 * below it is dust, mostly address-poisoning spam (fractions of a cent of
 * USDC from look-alikes of real senders, seen on the E2 wallet 2026-12-09).
 * A native coin can't be priced here, so its floor is a coin amount well
 * under any real payment.
 */
export const LIST_FLOOR: Record<'stable' | 'ETH' | 'SOL', number> = { stable: 1, ETH: 0.002, SOL: 0.02 };

const belowFloor = (amounts: Map<string, number>, native: 'ETH' | 'SOL') =>
  [...amounts].every(([token, amount]) => (token === native ? amount < LIST_FLOOR[native] : amount < LIST_FLOOR.stable));

/** Runs `work` over `items` with at most `limit` at a time; results in input order. */
async function pool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/**
 * The scan. Wallet histories are read one after another (provider rate
 * limits); a wallet whose history fails is noted and the rest still
 * scanned. Hashes a payment, claim or swap holds are never read; neither is
 * one whose every transfer in came from a wallet of ours, or whose money is
 * all below LIST_FLOOR. The rest are read in full, `concurrency` at a time,
 * at most `maxReads` per scan, newest first; `cache` (the page's, kept
 * between scans) holds what earlier scans read, so a second scan goes on
 * where a capped first one stopped.
 */
export async function scanWalletArrivals(
  wallets: ScanWallet[], deps: ArrivalDeps, cache: Map<string, ReadOutcome>, maxReads = 60, concurrency = 4,
): Promise<ArrivalScan> {
  type Found = { wallet: ScanWallet; hash: string; at: string | null; amounts: Map<string, number>; froms: (string | null)[] };
  const notes: WalletNote[] = [];
  const found = new Map<string, Found>();
  for (const w of wallets) {
    try {
      const scan = await deps.listInbound(w);
      notes.push({ wallet: w, complete: scan.complete, reachedAt: scan.reachedAt, error: null });
      for (const h of scan.hints) {
        const hash = canonicalHash(w.network, h.hash);
        const k = `${keyOf(w.network, hash)}@${w.address}`;
        const f = found.get(k) ?? { wallet: w, hash, at: null, amounts: new Map<string, number>(), froms: [] };
        if (h.at && (!f.at || h.at > f.at)) f.at = h.at;
        f.amounts.set(h.token, (f.amounts.get(h.token) ?? 0) + h.amount);
        f.froms.push(h.from);
        found.set(k, f);
      }
    } catch (e) {
      notes.push({ wallet: w, complete: false, reachedAt: null, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const candidates = [...found.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const known = new Map<string, KnownHash>();
  const items = [...new Map(candidates.map(c => [keyOf(c.wallet.network, c.hash), { network: c.wallet.network, hash: c.hash }])).values()];
  for (let i = 0; i < items.length; i += 200) {
    for (const k of await deps.checkKnown(items.slice(i, i + 200))) known.set(keyOf(k.network, k.tx_hash), k);
  }

  const out: ArrivalScan = { arrivals: [], held: 0, ourMoves: 0, dust: 0, unread: [], wallets: notes };
  const hintOf = (c: Found) => [...c.amounts].map(([token, amount]) => `${fmtAmount(amount)} ${token}`).join(' + ');
  const cacheKeyOf = (c: Found) => `${keyOf(c.wallet.network, c.hash)}@${c.wallet.address}`;

  // what each candidate needs, in order; reads are queued, newest first, up to the cap
  type Step = { c: Found; k: KnownHash } & ({ kind: 'cached'; outcome: ReadOutcome } | { kind: 'read' } | { kind: 'skip' });
  const steps: Step[] = [];
  const toRead: Found[] = [];
  for (const c of candidates) {
    const network = c.wallet.network;
    const native = network === 'sol' ? 'SOL' : 'ETH';
    const k = known.get(keyOf(network, c.hash));
    if (!k) {
      // the database answered for every hash it was asked; one missing is a read we can't trust
      out.unread.push({ network, hash: c.hash, at: c.at, hint: hintOf(c), error: 'The database did not answer for this hash — scan again.' });
      continue;
    }
    if (k.payment_order || k.claim_order || truthy(k.is_swap)) { out.held++; continue; }
    const norm = (a: string | null) => (network === 'sol' ? String(a ?? '').trim() : String(a ?? '').trim().toLowerCase());
    const ours = new Set(c.wallet.ours.map(norm));
    if (c.froms.length > 0 && c.froms.every(f => f != null && ours.has(norm(f)))) { out.ourMoves++; continue; }
    if (belowFloor(c.amounts, native)) { out.dust++; continue; }
    const cached = cache.get(cacheKeyOf(c));
    if (cached) { steps.push({ c, k, kind: 'cached', outcome: cached }); continue; }
    if (toRead.length >= maxReads) {
      out.unread.push({ network, hash: c.hash, at: c.at, hint: hintOf(c), error: 'Not read yet: too many to read at once — scan again to go on.' });
      continue;
    }
    toRead.push(c);
    steps.push({ c, k, kind: 'read' });
  }

  const reads = new Map<Found, ReadOutcome | Error>();
  const results = await pool(toRead, concurrency, async c => {
    try {
      const tx = await deps.readTx(c.wallet.network, c.hash);
      return classifyArrival(tx.transfers, c.wallet.network, c.wallet, tx.signers);
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e));
    }
  });
  toRead.forEach((c, i) => {
    reads.set(c, results[i]);
    if (!(results[i] instanceof Error)) cache.set(cacheKeyOf(c), results[i] as ReadOutcome);
  });

  for (const s of steps) {
    const { c, k } = s;
    const network = c.wallet.network;
    const got = s.kind === 'cached' ? s.outcome : reads.get(c);
    if (!got) continue;
    if (got instanceof Error) {
      out.unread.push({ network, hash: c.hash, at: c.at, hint: hintOf(c), error: got.message });
      continue;
    }
    if (got.kind === 'ours') { out.ourMoves++; continue; }
    const native = network === 'sol' ? 'SOL' : 'ETH';
    if (got.stableUsd < LIST_FLOOR.stable && (got.nativeAmount ?? 0) < LIST_FLOOR[native]) { out.dust++; continue; }
    out.arrivals.push({
      network, wallet: c.wallet, hash: c.hash, at: c.at,
      gains: got.gains, stableUsd: got.stableUsd,
      nativeAmount: got.nativeAmount, nativeSymbol: got.nativeSymbol,
      senders: got.senders, sendersSure: got.sendersSure,
      rejectedOn: k.rejected_on || null,
      handled: k.handled_reason && k.handled_by
        ? { reason: k.handled_reason, summary: k.handled_summary, by: k.handled_by, at: k.handled_at }
        : null,
    });
  }
  out.unread.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  return out;
}

/** An order of the campaign still owing (listArrivalOrderCandidates). */
export type OwingOrder = {
  order_id: number;
  order_number: string;
  payment_rail: string | null;
  remaining_usd: number;
  placed_at: string | null;
};
export type OrderHint = { order: OwingOrder; diff: number; exact: boolean };

const familyOf = (rail: string | null | undefined) =>
  rail === 'sol' ? 'sol' : rail === 'eth' || rail === 'base' ? 'evm' : null;

/**
 * The campaign's owing orders an arrival may pay, closest first: same
 * network family as the order's rail, placed no later than two hours after
 * the money landed, remaining amount within the reconcile tolerance
 * (`exact`) or within 5% of it. A native-coin arrival names none (Ops never
 * prices a coin). A hint, never a match: the operator picks.
 */
export function arrivalOrderHints(a: Pick<Arrival, 'network' | 'stableUsd' | 'at'>, orders: OwingOrder[], toleranceUsd: number, max = 3): OrderHint[] {
  if (!(a.stableUsd > 0)) return [];
  const tol = Number.isFinite(toleranceUsd) && toleranceUsd >= 0 ? toleranceUsd : 1;
  const fam = familyOf(a.network);
  const latest = a.at ? Date.parse(a.at) + 2 * 3600_000 : null;
  const hints: OrderHint[] = [];
  for (const o of orders) {
    const remaining = Number(o.remaining_usd);
    if (!(remaining > 0)) continue;
    if (familyOf(o.payment_rail) !== fam) continue;
    if (latest != null && o.placed_at && Date.parse(o.placed_at) > latest) continue;
    const diff = Math.round((a.stableUsd - remaining) * 100) / 100;
    const exact = Math.abs(diff) <= tol;
    if (!exact && Math.abs(diff) > Math.max(tol, remaining * 0.05)) continue;
    hints.push({ order: o, diff, exact });
  }
  const placed = (o: OwingOrder) => (o.placed_at ? Date.parse(o.placed_at) : 0);
  const when = a.at ? Date.parse(a.at) : null;
  hints.sort((x, y) => Math.abs(x.diff) - Math.abs(y.diff)
    || (when != null ? Math.abs(when - placed(x.order)) - Math.abs(when - placed(y.order)) : 0)
    || x.order.order_number.localeCompare(y.order.order_number));
  return hints.slice(0, max);
}

/** The senders the history lookup is asked about: one per chain family and address. */
export function senderQueries(arrivals: Arrival[]): { chain: 'evm' | 'sol'; address: string }[] {
  const seen = new Set<string>();
  const out: { chain: 'evm' | 'sol'; address: string }[] = [];
  for (const a of arrivals) {
    const chain = a.network === 'sol' ? 'sol' : 'evm';
    for (const s of a.senders) {
      const k = `${chain}:${chain === 'evm' ? s.toLowerCase() : s}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ chain, address: s });
    }
  }
  return out;
}
