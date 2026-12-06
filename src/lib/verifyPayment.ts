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
 * the Settings one a member could otherwise claim; and one in which the
 * wallet's own stablecoins left (a conversion of our money — it counts $0).
 *
 * Throws with an operator-readable message on every failure mode (missing
 * key or wallet, tx not found, failed on-chain, nothing kept by the
 * wallet) — callers surface it verbatim.
 */

import { getEvmTx } from '@/lib/moralis';
import { getSolTx } from '@/lib/helius';
import { NATIVE_DUST, netForWallet, STABLES } from '@/lib/txNet';
import type { NetTransfer, TxGain } from '@/lib/txNet';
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
const NEXT_STEP = 'If it converts this order\'s payment, set an order override for the total received; otherwise reject it (reason required).';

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
    return { network: method, wallet, transfers: tx.transfers as NetTransfer[], signers: tx.signers };
  }
  const key = settings.moralis_api_key;
  if (!key) throw new Error('Set the Moralis API key in Settings first.');
  const wallet = walletToCheck(method, wallets);
  const tx = await getEvmTx(key, method, txHash);
  return { network: method, wallet, transfers: tx.transfers as NetTransfer[], signers: tx.signers };
}

export async function lookupTxPayment(
  method: string,
  txHash: string,
  settings: Record<string, string>,
  wallets: ReceivingWallets | null,
): Promise<TxLookupResult> {
  const tx = await readTx(method, txHash, settings, wallets, 'chain-verify');
  return fromTransfers(tx.transfers, tx.network, tx.wallet, tx.signers);
}

/**
 * Our swap of a member's native-coin payment into a stablecoin (1790109400,
 * Ian 2026-12-06: "I want to be able to easily see the swap to confirm that
 * money is in our wallet"). Evidence on the payment row only: what the
 * order's receiving wallet spent and the stablecoins it KEPT, netted by the
 * same rule as every payment (txNet.ts). Nothing counts it; the order's
 * override still says what it received.
 */
export type SwapLookupResult = {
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

/**
 * Pure: one transaction → the swap it shows, or why it is not our swap into a
 * stablecoin. Our swap is signed by the receiving wallet, keeps a stablecoin
 * there, takes none of the wallet's own stablecoins out, and brings nothing in
 * from another wallet of ours (that is a move between our wallets, the swap
 * having been made elsewhere). Anything else is refused with a sentence
 * saying what the chain shows.
 */
export function swapFromTransfers(transfers: NetTransfer[], network: WalletNetwork, wallet: ReceivingWallet & { address: string }, signers: string[]): SwapLookupResult {
  const native = network === 'sol' ? 'SOL' : 'ETH';
  const n = netForWallet(transfers, wallet.address, native, signers, wallet.ours);
  const label = walletLabel(network, wallet);
  if (!n.selfSigned) {
    throw new Error(`Not signed by ${label}: a swap we made from it is. If someone else sent this money, add it as a payment instead.`);
  }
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

export async function lookupSwap(
  method: string,
  txHash: string,
  settings: Record<string, string>,
  wallets: ReceivingWallets | null,
): Promise<SwapLookupResult> {
  const tx = await readTx(method, txHash, settings, wallets, 'read a swap for');
  return swapFromTransfers(tx.transfers, tx.network, tx.wallet, tx.signers);
}
