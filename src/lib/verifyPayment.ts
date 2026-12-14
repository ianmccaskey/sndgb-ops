/**
 * On-chain lookup for one tx-hash payment — shared by the Reconciliation
 * page's Verify buttons, the order sheet's inline Verify, the
 * auto-reconcile pass (src/lib/autoRecon.ts) and the assistant's read tool.
 *
 * What counts is what the receiving wallet NETTED in the transaction, per
 * token (src/lib/txNet.ts, 2026-11-10): a swap that routes a stablecoin in
 * and straight back out counts nothing for that hop. Stablecoin gains
 * count at face value; a native ETH/SOL gain is returned with its token
 * amount only (USD value must then be entered via an order override).
 *
 * WHICH wallet receives is the order's (2026-11-29): the caller passes the
 * `wallets` JSON public.order_receiving_wallets (1790105800) returned for
 * the order — the wallet a storefront order was told to pay, else the
 * Settings wallet (src/lib/receivingWallet.ts) — and the result names the
 * one it netted against, so the write re-proves it
 * (recordChainVerification's expected_wallet). The API keys still come from
 * Settings.
 *
 * These shapes are never a buyer's payment and come back with `needsPerson`
 * set, for every caller to leave unrecorded: a transaction the receiving
 * wallet signed itself (a swap or transfer we made); one another wallet of
 * ours signed, or in which money came into the receiving wallet FROM
 * another wallet of ours whoever signed (a relayer, an approved spender) —
 * money moved between our own wallets, which with a buy's own wallet beside
 * the Settings one a member could otherwise claim; one in which the
 * wallet's own stablecoins left (a conversion of our money — it counts $0);
 * and the fill of a 1inch Fusion order the receiving wallet placed
 * (src/lib/relayedSwap.ts, 1790110100) — our own swap, though a resolver
 * signed it and the stablecoin came from a stranger.
 *
 * Throws with an operator-readable message on every failure mode (missing
 * key or wallet, tx not found, failed on-chain, nothing kept by the
 * wallet) — callers surface it verbatim.
 */

import { getEvmTx, listEvmInbound, listEvmSentTo, UNREADABLE_END } from '@/lib/moralis';
import type { EvmTx } from '@/lib/moralis';
import { getSolTx } from '@/lib/helius';
import { FUSION_FACTORY, fusionEthTaken, fusionFills, fusionOrdersPlaced } from '@/lib/relayedSwap';
import type { FusionOrder } from '@/lib/relayedSwap';
import { NATIVE_DUST, netForWallet, STABLES } from '@/lib/txNet';
import type { NetTransfer, TxGain, WalletNet } from '@/lib/txNet';
import { isWalletNetwork, missingWalletMessage, shortAddress, walletLabel, WALLETS_UNREAD } from '@/lib/receivingWallet';
import type { ReceivingWallet, ReceivingWallets, WalletNetwork } from '@/lib/receivingWallet';

export type { TxGain };

export type TxLookupResult = {
  /** stablecoin the wallet netted, at face value; 0 when its own stablecoins left */
  amountUsd: number;
  nativeAmount: number | null;
  nativeSymbol: string | null;
  note: string;
  /** every token the wallet kept (in − out), largest first */
  gains: TxGain[];
  /** the wallet's own stablecoins that left in this transaction */
  spent: TxGain[];
  /** the receiving wallet is among the transaction's signers */
  selfSigned: boolean;
  /** another wallet of ours signed it (money moved between our own wallets) */
  signedByOurOtherWallet: boolean;
  /** money came into the receiving wallet from another wallet of ours, whoever signed */
  fromOurOtherWallet: boolean;
  /**
   * The wallet the transaction was netted against, exactly as the order's
   * `wallets` named it — pass `address` as the write's expected_wallet and
   * `oursDigest` (the list of our wallets its signers were judged against)
   * as its expected_ours_digest.
   */
  wallet: { address: string; source: ReceivingWallet['source']; label: string; oursDigest: string };
  /**
   * Who paid (payersOf): `senders` are the addresses the money the
   * receiving wallet KEPT came from (transfers into it of a token behind the
   * reported amount, `countedTokens`), `signers` the transaction's signers; each once (EVM without
   * case), never the receiving wallet. A signer is not a sender: a relayer
   * or a second signer can sign without sending. The order sheet compares
   * them with the member's saved wallet (memberWallets.ts); evidence for a
   * person, never a gate, and the assistant's lookup_tx result does not
   * carry them.
   */
  payers: Payers;
  /**
   * Set when the result must not be recorded without a person's decision:
   * one or two sentences for the operator, saying what the chain shows and
   * what to do. Every caller leaves the payment pending when it is set.
   */
  needsPerson: string | null;
};

const fmt = (n: number) => String(Math.round(n * 1e9) / 1e9);
const listGains = (gs: TxGain[]) => gs.map(g => `${fmt(g.amount)} ${g.token}`).join(' + ');
const NEXT_STEP = 'Reject it here (reason required). If it converts a customer\'s ETH or SOL payment, record it under that payment as our swap.';
/** ETH that moved inside a transaction is read only when none of its calls failed (moralis.ts internalEthTransfers). */
const INTERNAL_UNREAD = 'ETH also moved inside this transaction through a contract (as exchanges and smart wallets send it), but those calls could not be read safely (one of them failed, or Moralis listed them in a shape this app does not know), so which of it arrived can\'t be told here: check the transaction on the explorer and set an override for what the customer sent.';
const INTERNAL_UNREAD_NOTE = 'ETH that moved inside this transaction through a contract was not counted: its calls could not be read safely.';
const INTERNAL_SKIPPED = 'ETH also moved inside this transaction to this wallet, or from another wallet of ours, in a call this app can\'t count safely (a call in it failed, it was listed twice, or it was not a plain transfer), so what the wallet kept can\'t be told here: look at the transaction on the explorer, and set an override for what the customer sent.';
const INTERNAL_SKIPPED_SWAP = 'ETH also moved inside this swap to this wallet, or from another wallet of ours, in a call this app can\'t count safely (a call in it failed, it was listed twice, or it was not a plain transfer), so how much ETH the swap spent can\'t be told here and it is not recorded: look at it on the explorer, and set an override for what the order received, naming the swap.';

/** Pure: the netted transfers of one transaction → the lookup's result, or its refusal. */
export function fromTransfers(transfers: NetTransfer[], network: WalletNetwork, wallet: ReceivingWallet & { address: string }, signers: string[]): TxLookupResult {
  const native = network === 'sol' ? 'SOL' : 'ETH';
  const n = netForWallet(transfers, wallet.address, native, signers, wallet.ours);
  const label = walletLabel(network, wallet);
  if (n.gains.length === 0) {
    throw new Error(n.inbound > 0
      ? `No transfer to ${label} stays there — what came into it left again in the same transaction, so it paid nothing.`
      : `No transfer to ${label} found in this tx.`);
  }
  const nativeGain = n.gains.find(g => g.token === native)?.amount ?? 0;
  const needsPerson = n.spent.length
    ? `The receiving wallet's own stablecoins left in this transaction (${listGains(n.spent)} out of ${label}) — a swap of our money, not a buyer's payment, so it counts $0. ${NEXT_STEP}`
    : n.selfSigned
      ? `Signed by the receiving wallet itself (${label} kept ${listGains(n.gains)}) — a swap or transfer we made, not a buyer's payment. ${NEXT_STEP}`
      : n.ourOtherSigner
        ? `Signed by another of our own wallets (${shortAddress(n.ourOtherSigner)}; ${label} kept ${listGains(n.gains)}) — money moved between our wallets, not a buyer's payment. ${NEXT_STEP}`
        : n.ourOtherSender
          ? `Money came into ${label} from another of our own wallets (${shortAddress(n.ourOtherSender)}; it kept ${listGains(n.gains)}) — moved between our wallets, not a buyer's payment, whoever signed it. ${NEXT_STEP}`
          : null;
  return {
    amountUsd: n.stableUsd,
    nativeAmount: nativeGain > 0 ? nativeGain : null,
    nativeSymbol: nativeGain > 0 ? native : null,
    note: '',
    gains: n.gains,
    spent: n.spent,
    selfSigned: n.selfSigned,
    signedByOurOtherWallet: n.ourOtherSigner != null,
    fromOurOtherWallet: n.ourOtherSender != null,
    wallet: { address: wallet.address, source: wallet.source, label, oursDigest: wallet.oursDigest },
    payers: payersOf(transfers, network, wallet.address, signers, countedTokens(n.gains, native)),
    needsPerson,
  };
}

/**
 * The tokens behind the amount the lookup reports, the only ones whose
 * senders count as having paid: the stablecoins it counted, else (a
 * native-only payment, recorded for a person to price) the network's native
 * coin alone. A little ETH or SOL from one wallet beside another's USDC never
 * makes the first wallet a payer of the verified dollars, and no other token
 * the wallet gained funds anything the lookup reports.
 */
export function countedTokens(gains: TxGain[], native: 'ETH' | 'SOL'): string[] {
  const stable = gains.filter(g => STABLES.has(g.token)).map(g => g.token);
  if (stable.length) return stable;
  return gains.some(g => g.token === native) ? [native] : [];
}

export type Payers = {
  /** the senders of transfers into the wallet of a counted token (`countedTokens`) */
  senders: string[];
  /** false when some transfer into the wallet of a kept token names no sender: `senders` is then only part of the story */
  sendersComplete: boolean;
  /**
   * false when a token the wallet kept also LEFT it in the same transaction:
   * which incoming money stayed can't be told, so no sender can be said to
   * have paid what was kept
   */
  keptAttributable: boolean;
  /** every signer of the transaction (may include a relayer or a co-signer that sent nothing) */
  signers: string[];
};

/**
 * Who paid `wallet` in one transaction: the senders of transfers INTO it of
 * a token behind the reported amount (`keptTokens`, from countedTokens), and apart from them the
 * signers; each list once per address (EVM without case, Solana exactly),
 * never `wallet` itself. A token that passed straight through (a swap's
 * hop) is not kept and names no sender. Two things make the senders less
 * than the answer: a paying transfer with no `from` (`sendersComplete`
 * false) and a kept token that also left the wallet (`keptAttributable`
 * false). An empty list names nobody, which is never a non-match.
 */
export function payersOf(transfers: NetTransfer[], network: WalletNetwork, wallet: string, signers: string[], keptTokens: string[]): Payers {
  const key = (a: string) => (network === 'sol' ? a.trim() : a.trim().toLowerCase());
  const target = key(wallet);
  const kept = new Set(keptTokens);
  const list = (addresses: (string | null | undefined)[]): string[] => {
    const seen = new Set<string>([target]);
    const out: string[] = [];
    for (const a of addresses) {
      if (!a || !a.trim()) continue;
      const k = key(a);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(a.trim());
    }
    return out;
  };
  // a transfer from the wallet to itself moves nothing: neither paying nor leaving. Nor does one of
  // zero value (address-poisoning scams send those from look-alike addresses): only money moved counts
  const moves = (t: NetTransfer) => Number.isFinite(t.amount) && t.amount > 0 && !(key(t.to ?? '') === target && key(t.from ?? '') === target);
  const paying = transfers.filter(t => kept.has(t.token) && moves(t) && key(t.to ?? '') === target);
  const leaving = transfers.some(t => kept.has(t.token) && moves(t) && key(t.from ?? '') === target);
  return {
    senders: list(paying.map(t => t.from)),
    sendersComplete: paying.every(t => !!t.from && !!t.from.trim()),
    keptAttributable: !leaving,
    signers: list(signers),
  };
}

/**
 * The wallet to net against on `network`, or the refusal. Without one there
 * is nothing to net against: every transfer in a swap would count (the
 * over-count this lookup exists to avoid). No wallets at all (the read
 * failed or predates 1790105800) is refused too — the Settings fallback is
 * the SQL rule's to make, never this side's.
 */
export function walletToCheck(network: WalletNetwork, wallets: ReceivingWallets | null): ReceivingWallet & { address: string } {
  if (!wallets) throw new Error(WALLETS_UNREAD);
  const w = wallets[network];
  if (!w || !w.address) throw new Error(missingWalletMessage(network));
  return { ...w, address: w.address };
}

/** One transaction read from its network's provider, with the order's wallet there to net it against. */
async function readTx(method: string, txHash: string, settings: Record<string, string>, wallets: ReceivingWallets | null, what: string) {
  if (!isWalletNetwork(method)) throw new Error(`Cannot ${what} a ${method} payment.`);
  if (method === 'sol') {
    const key = settings.helius_api_key;
    if (!key) throw new Error('Set the Helius API key in Settings first.');
    const wallet = walletToCheck('sol', wallets);
    const tx = await getSolTx(key, txHash);
    return { network: method, wallet, transfers: tx.transfers as NetTransfer[], signers: tx.signers, at: tx.at };
  }
  const key = moralisKey(settings);
  const wallet = walletToCheck(method, wallets);
  const evm = await getEvmTx(key, method, txHash);
  return { network: method, wallet, transfers: evm.transfers as NetTransfer[], signers: evm.signers, at: evm.at, evm };
}

function moralisKey(settings: Record<string, string>): string {
  const key = settings.moralis_api_key;
  if (!key) throw new Error('Set the Moralis API key in Settings first.');
  return key;
}

/**
 * ETH that moved inside the transaction and was not counted (moralis.ts
 * internalEthTransfers), to or from `wallet` or from another wallet of ours,
 * an unreadable end counting as possibly ours: what the wallet kept or spent
 * can't be told without a person.
 */
function skippedTouches(evm: EvmTx | undefined, wallet: { address: string; ours: string[] }): boolean {
  const ours = new Set([wallet.address, ...wallet.ours].map(a => a.trim().toLowerCase()));
  const target = wallet.address.toLowerCase();
  return (evm?.internalSkipped ?? []).some(c =>
    c.to === target || ours.has(c.from) || c.from === UNREADABLE_END || c.to === UNREADABLE_END);
}

/** A swap whose ETH moves inside it can't all be counted is not valued (the share divides by what it spent). */
function refuseUncountedSwap(evm: EvmTx | undefined, wallet: { address: string; ours: string[] }): void {
  if (skippedTouches(evm, wallet)) throw new Error(INTERNAL_SKIPPED_SWAP);
}

/** How far apart our send and its fill may be: a Fusion order is filled within minutes or expires. */
const RELAY_WINDOW_MS = 24 * 3600_000;
/** How many of the wallet's own transactions one search reads in full before it gives up. */
const RELAY_MAX_READS = 25;
const shiftIso = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

type OurSend = { hash: string; maker: string; at: string | null; order: FusionOrder };

/**
 * The send of OURS that placed an order `fill` filled, or null when none of
 * `makers` (wallets of ours) placed one. Looked for among what each wallet
 * itself sent to 1inch's factory in the day before the fill, and proved by
 * the order hash in each one's own logs. A search that could not finish
 * throws: "we did not place it" is only ever said after looking at all of them.
 */
async function findOurSend(key: string, network: 'eth' | 'base', makers: string[], fill: EvmTx): Promise<OurSend | null> {
  const filled = new Set(fusionFills(fill.logs));
  if (filled.size === 0) return null;
  const unfinished = () => new Error('This is a 1inch swap, and whether one of our wallets placed it could not be checked. Try again in a minute.');
  if (!fill.at || !Number.isFinite(Date.parse(fill.at))) throw unfinished();
  // a minute past the fill: the send may share its block, so its very second
  const since = shiftIso(fill.at, -RELAY_WINDOW_MS);
  const until = shiftIso(fill.at, 60_000);
  let finished = true;
  for (const maker of new Set(makers.map(a => a.trim().toLowerCase()).filter(Boolean))) {
    const sent = await listEvmSentTo(key, network, maker, FUSION_FACTORY, since, until);
    for (const hash of sent.hashes.slice(0, RELAY_MAX_READS)) {
      const tx = await getEvmTx(key, network, hash);
      if (!tx.signers.includes(maker)) continue;
      const order = fusionOrdersPlaced(tx.logs, maker).find(o => filled.has(o.orderHash));
      if (order) return { hash, maker, at: tx.at, order };
    }
    if (!sent.complete || sent.hashes.length > RELAY_MAX_READS) finished = false;
  }
  if (!finished) throw unfinished();
  return null;
}

/** The transaction that filled one of `orders`, among the stablecoins that reached the wallet in the day after our send; null when none has yet. */
async function findFill(key: string, network: 'eth' | 'base', wallet: string, send: EvmTx, orders: FusionOrder[]): Promise<{ hash: string; tx: EvmTx; order: FusionOrder } | null> {
  if (!send.at || !Number.isFinite(Date.parse(send.at))) return null;
  const until = shiftIso(send.at, RELAY_WINDOW_MS);
  const inbound = await listEvmInbound(key, network, wallet, send.at);
  const hashes = [...new Set(inbound.hints
    .filter(h => STABLES.has(h.token) && h.at != null && Date.parse(h.at) <= Date.parse(until))
    .sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''))
    .map(h => h.hash))];
  for (const hash of hashes.slice(0, RELAY_MAX_READS)) {
    const tx = await getEvmTx(key, network, hash);
    const filled = fusionFills(tx.logs);
    const order = orders.find(o => filled.includes(o.orderHash));
    if (order) return { hash, tx, order };
  }
  return null;
}

export async function lookupTxPayment(
  method: string,
  txHash: string,
  settings: Record<string, string>,
  wallets: ReceivingWallets | null,
): Promise<TxLookupResult> {
  const tx = await readTx(method, txHash, settings, wallets, 'chain-verify');
  const skippedHere = skippedTouches(tx.evm, tx.wallet);
  let res: TxLookupResult;
  try {
    res = fromTransfers(tx.transfers, tx.network, tx.wallet, tx.signers);
  } catch (e) {
    if (!tx.evm?.internalUnread && !skippedHere) throw e;
    throw new Error(`${e instanceof Error ? e.message : String(e)} ${skippedHere ? INTERNAL_SKIPPED : INTERNAL_UNREAD}`);
  }
  if (skippedHere && !res.needsPerson) res = { ...res, needsPerson: INTERNAL_SKIPPED };
  else if (tx.evm?.internalUnread) res = { ...res, note: [res.note, INTERNAL_UNREAD_NOTE].filter(Boolean).join(' ') };
  // a 1inch fill that paid us may be our own swap (a resolver signs it): one the receiving wallet
  // ordered is never a buyer's payment. A customer's own 1inch swap into our wallet still counts.
  if (tx.evm && !res.needsPerson) {
    const ours = await findOurSend(moralisKey(settings), tx.network, [tx.wallet.address, ...tx.wallet.ours], tx.evm);
    if (ours) {
      // the hash proves our order was filled, not that this money is its: the wallet was paid twice, or the order
      // was another wallet of ours' and the same transaction filled someone else's too (Codex rounds 1 and 2)
      const shared = stableReceipts(tx.evm, tx.wallet.address) > 1
        || (ours.maker !== tx.wallet.address.toLowerCase() && fusionFills(tx.evm.logs).length > 1);
      return {
        ...res,
        needsPerson: shared
          ? `This 1inch transaction filled several orders at once, one of them a swap our own wallet ${shortAddress(ours.maker)} placed (in ${shortAddress(ours.hash)}) — some or all of the ${listGains(res.gains)} ${res.wallet.label} kept may be a customer's. Look at it on the explorer, and set an order override for what this customer sent.`
          : `A 1inch swap our own wallet ${shortAddress(ours.maker)} placed (in ${shortAddress(ours.hash)}; ${res.wallet.label} kept ${listGains(res.gains)}) — a swap we made, not a buyer's payment. ${NEXT_STEP}`,
      };
    }
  }
  return res;
}

/**
 * Our swap of a member's native-coin payment into a stablecoin (1790109400,
 * Ian 2026-12-06: "I want to be able to easily see the swap to confirm that
 * money is in our wallet"). Evidence on the payment row only: what the
 * order's receiving wallet spent and the stablecoins it KEPT, netted by the
 * same rule as every payment (txNet.ts). Nothing counts it; the order's
 * override still says what it received.
 *
 * Since 1790110300 the operator may confirm it as the payment's value: the
 * database works out the customer's share (payment_swap_share), this read
 * only says what the chain shows.
 */
export type SwapRead = {
  network: WalletNetwork;
  /** the native coin the wallet netted OUT; null when the chain shows none (a wrapped-coin swap) */
  nativeSpent: number | null;
  nativeSymbol: 'ETH' | 'SOL';
  /** the stablecoins the wallet kept, largest first */
  received: TxGain[];
  /** `received` at face value */
  receivedUsd: number;
  /** the wallet it was read against; pass `address` as the write's expected_wallet */
  wallet: { address: string; source: ReceivingWallet['source']; label: string };
};
export type SwapLookupResult = SwapRead & {
  /** the transaction the stablecoin arrived in: the one to record, whichever of the two was pasted */
  txHash: string;
  /** a relayed (1inch Fusion) swap's other half: our own transaction that sent the ETH; null for a swap made in one */
  sentTxHash: string | null;
  /** when our coin left for the swap (a relayed one's send, not its fill) */
  at: string | null;
};

/**
 * Pure: one transaction → the swap it shows, or why it is not our swap into a
 * stablecoin. Our swap is signed by the receiving wallet, keeps a stablecoin
 * there, takes none of the wallet's own stablecoins out, and brings nothing in
 * from another wallet of ours (that is a move between our wallets, the swap
 * having been made elsewhere). Anything else is refused with a sentence
 * saying what the chain shows.
 */
export function swapFromTransfers(transfers: NetTransfer[], network: WalletNetwork, wallet: ReceivingWallet & { address: string }, signers: string[]): SwapRead {
  const native = network === 'sol' ? 'SOL' : 'ETH';
  const n = netForWallet(transfers, wallet.address, native, signers, wallet.ours);
  const label = walletLabel(network, wallet);
  if (!n.selfSigned) {
    throw new Error(network === 'sol'
      ? `Not signed by ${label}: a swap we made from it is. If a customer sent this money, add it as a payment instead.`
      : `Not signed by ${label}, and it fills no 1inch order that wallet placed: a swap we made does one or the other. If a customer sent this money, add it as a payment instead. If it is our swap through another service that sends it for us, it can't be recorded here: name it in the override's reason.`);
  }
  return keptBySwap(n, network, wallet, label);
}

/**
 * Pure: the fill of a 1inch order OUR wallet placed → the swap it shows
 * (findOurSend / findFill proved the order hash in both transactions). The
 * same rules as a swap made in one transaction except who signed it; the ETH
 * spent is what this fill took from the order. The hash proves our order was
 * filled, not which money is its: a resolver can fill several orders at once,
 * a customer's payment to this wallet among them, so a fill that paid the
 * wallet more than once is refused (Codex round 1).
 */
export function relayedSwapFromFill(fill: EvmTx, network: 'eth' | 'base', wallet: ReceivingWallet & { address: string }, order: FusionOrder): SwapRead {
  const n = netForWallet(fill.transfers, wallet.address, 'ETH', fill.signers, wallet.ours);
  const label = walletLabel(network, wallet);
  if (stableReceipts(fill, wallet.address) > 1) {
    throw new Error(`This 1inch transaction paid ${label} more than once (${listGains(n.gains)} in all): our swap is one of them and the rest may be a customer's payment, so it can't be recorded as our swap. Name it in the override's reason.`);
  }
  return { ...keptBySwap(n, network, wallet, label), nativeSpent: fusionEthTaken(fill.logs, network, order) };
}

/** How many times a transaction sent the wallet a stablecoin. One filled order pays its receiver once. */
function stableReceipts(tx: EvmTx, wallet: string): number {
  const target = wallet.toLowerCase();
  return tx.transfers.filter(t => STABLES.has(t.token) && t.amount > 0 && t.to === target && t.from !== target).length;
}

/** What a swap of ours kept in the wallet, or why it is not a swap into a stablecoin. */
function keptBySwap(n: WalletNet, network: WalletNetwork, wallet: ReceivingWallet & { address: string }, label: string): SwapRead {
  const native = network === 'sol' ? 'SOL' : 'ETH';
  if (n.spent.length) {
    throw new Error(`${label}'s own stablecoins left in this transaction (${listGains(n.spent)}): not a swap of a native coin into a stablecoin.`);
  }
  if (n.ourOtherSender) {
    throw new Error(`Money came into ${label} from another of our wallets (${shortAddress(n.ourOtherSender)}): a move between our wallets. Paste the swap transaction itself.`);
  }
  const received = n.gains.filter(g => STABLES.has(g.token));
  if (received.length === 0) {
    throw new Error(`No stablecoin stayed in ${label} in this transaction: not a swap into USDC, USDT or PYUSD.`);
  }
  const nativeNet = n.net[native] ?? 0;
  return {
    network,
    nativeSpent: nativeNet < -NATIVE_DUST[native] ? -nativeNet : null,
    nativeSymbol: native,
    received,
    receivedUsd: Math.round(received.reduce((s, g) => s + g.amount, 0) * 1e6) / 1e6,
    wallet: { address: wallet.address, source: wallet.source, label },
  };
}

/**
 * Our swap read from the hash the operator pasted, for the payment
 * `paidTxHash` brought in. Only a swap made after that payment arrived can
 * have converted it: an earlier one pasted by mistake is refused, since a
 * recorded swap may count as the payment's value (1790110300).
 */
export async function lookupSwap(
  method: string,
  txHash: string,
  settings: Record<string, string>,
  wallets: ReceivingWallets | null,
  paidTxHash: string,
): Promise<SwapLookupResult> {
  const swap = await readSwap(method, txHash, settings, wallets);
  const paid = await readTx(method, paidTxHash, settings, wallets, 'read a swap for');
  const left = Date.parse(swap.at ?? '');
  const arrived = Date.parse(paid.at ?? '');
  if (!Number.isFinite(left) || !Number.isFinite(arrived)) {
    throw new Error('Could not read when this swap was made and when the customer paid, so it was not taken. Try again in a minute.');
  }
  if (left < arrived) {
    throw new Error('This swap was made before this payment arrived, so it did not convert it: paste the swap made after it.');
  }
  return swap;
}

async function readSwap(
  method: string,
  txHash: string,
  settings: Record<string, string>,
  wallets: ReceivingWallets | null,
): Promise<SwapLookupResult> {
  const tx = await readTx(method, txHash, settings, wallets, 'read a swap for');
  const pasted = tx.evm ? txHash.trim().toLowerCase() : txHash.trim();
  if (tx.evm) {
    const key = moralisKey(settings);
    const address = tx.wallet.address;
    if (tx.signers.includes(address.toLowerCase())) {
      // our own send into a 1inch order was pasted: the swap is the fill that paid us
      const placed = fusionOrdersPlaced(tx.evm.logs, address);
      if (placed.length) {
        const fill = await findFill(key, tx.network, address, tx.evm, placed);
        if (!fill) throw new Error('This is our own ETH going into a 1inch swap, and no stablecoin has arrived from that order yet. Wait a minute and try again; if 1inch says it expired, the ETH comes back and there is no swap to record.');
        // a relayed swap is valued from its fill alone (what reached the wallet; the ETH from 1inch's logs)
        refuseUncountedSwap(fill.tx, tx.wallet);
        return { ...relayedSwapFromFill(fill.tx, tx.network, tx.wallet, fill.order), txHash: fill.hash, sentTxHash: pasted, at: tx.at };
      }
    } else {
      const ours = await findOurSend(key, tx.network, [address], tx.evm);
      if (ours) {
        refuseUncountedSwap(tx.evm, tx.wallet);
        return { ...relayedSwapFromFill(tx.evm, tx.network, tx.wallet, ours.order), txHash: pasted, sentTxHash: ours.hash, at: ours.at };
      }
    }
  }
  refuseUncountedSwap(tx.evm, tx.wallet);
  return { ...swapFromTransfers(tx.transfers, tx.network, tx.wallet, tx.signers), txHash: pasted, sentTxHash: null, at: tx.at };
}
