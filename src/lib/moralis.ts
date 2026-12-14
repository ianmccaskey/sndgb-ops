/**
 * Client-side Moralis integration for the EVM rails (Ethereum + Base).
 * The deep-index API serves `Access-Control-Allow-Origin: *` with the
 * x-api-key header allowed, so the browser can call it directly.
 *
 * Used for:
 *  - verifying a customer payment by transaction hash (stablecoin transfers
 *    in both directions decoded from the tx logs, the transaction's own ETH
 *    and the ETH its calls moved, plus the sender)
 *  - wallet balance snapshots
 */

import { fetchWithBackoff } from './http';
import { NATIVE_DUST } from './txNet';
import type { EvmLog } from './relayedSwap';
import type { InboundHint, InboundScan } from './walletArrivals';

const EVM_BASE = 'https://deep-index.moralis.io/api/v2.2';

export type EvmChain = 'eth' | 'base';

/** Canonical mainnet stablecoin contracts per chain (lowercase). */
const STABLES: Record<EvmChain, Record<string, { symbol: string; decimals: number }>> = {
  eth: {
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
    '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
    // PayPal USD (Paxos-issued) — Ethereum mainnet only, not on Base.
    '0x6c3ea9036406852006290770bedfcaba0e23a0e8': { symbol: 'PYUSD', decimals: 6 },
  },
  base: {
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { symbol: 'USDC', decimals: 6 },
    '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': { symbol: 'USDT', decimals: 6 },
  },
};

/** keccak256("Transfer(address,address,uint256)") */
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** A Moralis answer other than 2xx: the operator-readable message, and the HTTP status for callers that branch on it. */
class MoralisHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function get(apiKey: string, url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchWithBackoff(url, { headers: { 'X-API-Key': apiKey, accept: 'application/json' } });
  } catch {
    throw new Error('Could not reach Moralis — check your network connection.');
  }
  if (!res.ok) {
    if (res.status === 429) throw new MoralisHttpError('Moralis is rate-limiting (429) — wait a few seconds and retry.', 429);
    const body = await res.json().catch(() => null) as { message?: string } | null;
    // a bare 404 must still read as "not found" so the tx-lookup caller can
    // recognize it and explain indexing lag
    if (res.status === 404) throw new MoralisHttpError(body?.message || 'Not found (HTTP 404).', 404);
    throw new MoralisHttpError(body?.message || `Moralis request failed (HTTP ${res.status}).`, res.status);
  }
  return res.json();
}

export type ChainTransfer = {
  token: string;       // 'USDC' | 'USDT' | 'PYUSD' | 'ETH'
  amount: number;      // whole units
  to: string;          // recipient address (lowercase)
  from: string | null;
  at: string | null;   // ISO timestamp of the block
};

/**
 * One hash, parsed: listed transfers in BOTH directions, the account that
 * signed it, its block's time, and its raw event logs (src/lib/relayedSwap.ts
 * reads 1inch's orders from them). `internalUnread` is set when ETH moved
 * inside the transaction in calls this reader could not trust, and
 * `internalSkipped` names every call that moved ETH and was not counted
 * (see internalEthTransfers): none of that ETH is in `transfers`.
 */
export type EvmTx = {
  transfers: ChainTransfer[]; signers: string[]; at: string | null; logs: EvmLog[];
  internalUnread?: boolean; internalSkipped?: InternalCall[];
};

/**
 * An internal call that carried ETH, by its two ends (lowercase; `to` null
 * for a CREATE). An end Moralis gave in a shape not read here is
 * UNREADABLE_END: it may be any wallet, ours included.
 */
export type InternalCall = { from: string; to: string | null };
export const UNREADABLE_END = '?';

const WEI = /^\d+$/;
const asWei = (v: unknown): bigint | null =>
  typeof v === 'string' && WEI.test(v) ? BigInt(v)
    : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? BigInt(v)
      : null;
const asAddress = (v: unknown): string | null => (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null);

/**
 * The ETH that moved INSIDE one transaction, from Moralis's
 * `internal_transactions` (Ian 2026-12-13, order 2026-E2-376: a
 * Coinbase withdrawal reaches the wallet through Coinbase's batch contract,
 * so the transaction's own value is 0 and its ETH arrives in a call the
 * contract makes; exchanges and smart wallets pay this way).
 *
 * Only a plain CALL that carried value and did not fail is counted. Any
 * other entry that carried value (a CALLCODE, CREATE, SELFDESTRUCT, a type
 * not known here; a DELEGATECALL or STATICCALL moves none of its own) is not
 * counted and is named in `skipped`, for the caller to put to a person when
 * it touches the wallet it nets. The transaction's own call, when Moralis
 * lists it again among the internal ones, is dropped once, so its value
 * (already counted from the transaction) is never counted twice.
 *
 * Moralis lists the calls flat, without which one contains which and
 * without an id per call, and a call that succeeded inside one that failed
 * afterwards moved nothing though it carries no error of its own. So when
 * any call failed, or two value calls are identical (a call listed twice
 * can't be told from two calls; the transaction's own call matched more
 * than once included), no internal ETH counts: every value call goes to
 * `skipped` and `unread` says so. An entry not of the shape read here counts
 * nothing internal either and sets `unread`; unless it plainly moved no ETH
 * it is named in `skipped` by the ends that read, UNREADABLE_END for the
 * others, so the caller treats it as possibly touching its wallet.
 */
export function internalEthTransfers(
  raw: unknown,
  root: { from: string; to: string; value: bigint },
  at: string | null,
): { transfers: ChainTransfer[]; unread: boolean; skipped: InternalCall[] } {
  const unknownCall: InternalCall = { from: UNREADABLE_END, to: UNREADABLE_END };
  if (raw == null) return { transfers: [], unread: false, skipped: [] };
  if (!Array.isArray(raw)) return { transfers: [], unread: true, skipped: [unknownCall] };
  const calls: { from: string; to: string; wei: bigint }[] = [];
  const skipped: InternalCall[] = [];
  let failed = false;
  let malformed = false;
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object') { malformed = true; skipped.push(unknownCall); continue; }
    const e = entry as Record<string, unknown>;
    const wei = asWei(e.value);
    const from = asAddress(e.from);
    const noTo = e.to == null || e.to === '';
    const to = noTo ? null : asAddress(e.to);
    if (typeof e.type !== 'string' || wei == null || from == null || (!noTo && to == null)
        || !(e.error == null || typeof e.error === 'string')) {
      malformed = true;
      // what it moved can't be read: named by the ends that read, unless it plainly moved nothing
      if (wei !== 0n) skipped.push({ from: from ?? UNREADABLE_END, to: noTo ? null : to ?? UNREADABLE_END });
      continue;
    }
    if (typeof e.error === 'string' && e.error.trim() !== '') failed = true;
    if (wei <= 0n) continue;
    const type = e.type.trim().toUpperCase();
    if (type === 'CALL' && to != null) calls.push({ from, to, wei });
    else if (type !== 'DELEGATECALL' && type !== 'STATICCALL') skipped.push({ from, to });
  }
  // the transaction's own call, listed again: dropped when it is there once; more than once can't be told apart
  const isRoot = (c: { from: string; to: string; wei: bigint }) => c.from === root.from && c.to === root.to && c.wei === root.value;
  const rootCopies = calls.filter(isRoot).length;
  if (rootCopies === 1) calls.splice(calls.findIndex(isRoot), 1);
  const keys = calls.map(c => `${c.from}>${c.to}:${c.wei}`);
  const twice = rootCopies > 1 || new Set(keys).size !== keys.length;
  if (malformed || failed || twice) {
    return { transfers: [], unread: malformed || calls.length > 0, skipped: [...skipped, ...calls.map(c => ({ from: c.from, to: c.to }))] };
  }
  return { transfers: calls.map(c => ({ token: 'ETH', amount: Number(c.wei) / 1e18, to: c.to, from: c.from, at })), unread: false, skipped };
}

/**
 * All stablecoin and native ETH transfers inside one transaction, in both
 * directions — the transaction's own value, and the ETH its calls moved
 * (internalEthTransfers) — for the caller to net what its wallet kept
 * (src/lib/txNet.ts), and its signer, so a swap the receiving wallet made
 * itself is recognisable.
 */
export async function getEvmTx(apiKey: string, chain: EvmChain, txHash: string): Promise<EvmTx> {
  let d: {
    to_address?: string; from_address?: string; value?: string; block_timestamp?: string;
    receipt_status?: string;
    logs?: { address?: string; topic0?: string | null; topic1?: string | null; topic2?: string | null; topic3?: string | null; data?: string }[];
    internal_transactions?: unknown;
  };
  const url = `${EVM_BASE}/transaction/${txHash}?chain=${chain}`;
  try {
    try {
      d = await get(apiKey, `${url}&include=internal_transactions`) as typeof d;
    } catch (e) {
      // an API that refuses the parameter must not stop every payment being verified: read the
      // transaction without it, as before (its internal calls then count only if Moralis lists them anyway)
      if (!(e instanceof MoralisHttpError && e.status === 400)) throw e;
      d = await get(apiKey, url) as typeof d;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Moralis indexes a few minutes behind the chain head, so a tx that is
    // already visible on the block explorer can still 404 here — say so
    // instead of the misleading "no transaction found"
    if (/not found|no transaction/i.test(msg)) {
      const explorer = chain === 'base' ? 'Basescan' : 'Etherscan';
      throw new Error(`Transaction not indexed yet — Moralis runs a few minutes behind the chain. If ${explorer} already shows it, wait a minute and click Verify again (the hash stays saved). If it is not on ${explorer} either, check the hash and the network.`);
    }
    throw e;
  }
  if (d.receipt_status !== undefined && String(d.receipt_status) !== '1') {
    throw new Error('Transaction failed on-chain (receipt status 0).');
  }
  const at = d.block_timestamp || null;
  const transfers: ChainTransfer[] = [];

  const native = Number(d.value || 0) / 1e18;
  if (native > 0) {
    transfers.push({ token: 'ETH', amount: native, to: String(d.to_address || '').toLowerCase(), from: d.from_address ? d.from_address.toLowerCase() : null, at });
  }

  for (const log of d.logs || []) {
    if ((log.topic0 || '').toLowerCase() !== TRANSFER_TOPIC) continue;
    const meta = STABLES[chain][String(log.address || '').toLowerCase()];
    if (!meta) continue; // an unrelated token must never be mistaken for a stablecoin payment
    const to = '0x' + String(log.topic2 || '').slice(-40).toLowerCase();
    const from = '0x' + String(log.topic1 || '').slice(-40).toLowerCase();
    const amount = parseInt(String(log.data || '0x0'), 16) / Math.pow(10, meta.decimals);
    if (amount > 0) transfers.push({ token: meta.symbol, amount, to, from, at });
  }
  // An EVM transaction has exactly one signer: its sender. Fail closed — an
  // answer without a readable sender must never read as "our wallet did
  // not sign" (Codex, 2026-11-10)
  const signer = String(d.from_address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(signer)) throw new Error('Could not read the transaction\'s sender from Moralis — click Verify again.');
  // the transaction's own value, as the internal list may repeat it: unreadable = nothing internal counts
  const rootWei = d.value == null || d.value === '' ? 0n : asWei(d.value);
  const internal = rootWei == null
    ? { transfers: [], unread: d.internal_transactions != null, skipped: d.internal_transactions != null ? [{ from: UNREADABLE_END, to: UNREADABLE_END }] : [] }
    : internalEthTransfers(d.internal_transactions, { from: signer, to: String(d.to_address || '').toLowerCase(), value: rootWei }, at);
  transfers.push(...internal.transfers);
  const logs: EvmLog[] = (d.logs || []).map(l => ({
    address: String(l.address || '').toLowerCase(),
    topics: [l.topic0, l.topic1, l.topic2, l.topic3].filter((t): t is string => typeof t === 'string' && t !== ''),
    data: String(l.data || '0x'),
  }));
  return { transfers, signers: [signer], at, logs, internalUnread: internal.unread, internalSkipped: internal.skipped };
}

const unreadableHistory = () => new Error('Moralis answered the wallet history in a shape this app does not know, so it was not read.');
const isHash = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v);
const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
const isUnits = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v)) || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const isDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * One wallet-history list of Moralis, newest first, page by page, at most
 * `maxPages` pages of 100: `take` checks and keeps each row. `capped` when
 * pages were left unread, with `oldest` the oldest date read (null when the
 * rows gave none).
 */
async function pageHistory(apiKey: string, path: string, params: Record<string, string>, maxPages: number, take: (row: Record<string, unknown>) => void): Promise<{ capped: boolean; oldest: string | null }> {
  let cursor: string | null = null;
  let pages = 0;
  let oldest: string | null = null;
  do {
    const q = new URLSearchParams({ ...params, order: 'DESC', limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const d = await get(apiKey, `${EVM_BASE}/${path}?${q}`) as { result?: unknown; cursor?: unknown } | null;
    if (!d || typeof d !== 'object' || !Array.isArray(d.result) || !(d.cursor == null || typeof d.cursor === 'string')) throw unreadableHistory();
    for (const row of d.result as unknown[]) {
      if (!row || typeof row !== 'object') throw unreadableHistory();
      const r = row as Record<string, unknown>;
      if (!isDate(r.block_timestamp)) throw unreadableHistory();
      if (oldest == null || r.block_timestamp < oldest) oldest = r.block_timestamp;
      take(r);
    }
    cursor = (d.cursor as string | null | undefined) || null;
    pages++;
  } while (cursor && pages < maxPages);
  return { capped: cursor != null, oldest };
}

/**
 * The transactions `address` itself sent to the contract `to` between two
 * dates, newest first: how our send into a relayed swap is found from its
 * fill (verifyPayment.ts). Failed ones are left out. `complete` is false
 * when the page cap stopped the read.
 */
export async function listEvmSentTo(apiKey: string, chain: EvmChain, address: string, to: string, sinceIso: string, untilIso: string, maxPages = 20): Promise<{ hashes: string[]; complete: boolean }> {
  const from = address.trim().toLowerCase();
  const target = to.toLowerCase();
  const hashes: string[] = [];
  const { capped } = await pageHistory(apiKey, from, { chain, from_date: sinceIso, to_date: untilIso }, maxPages, t => {
    if (!isHash(t.hash) || !(t.to_address == null || isAddress(t.to_address)) || !isAddress(t.from_address)) throw unreadableHistory();
    if (t.from_address.toLowerCase() !== from || !isAddress(t.to_address) || t.to_address.toLowerCase() !== target) return;
    if (t.receipt_status !== undefined && t.receipt_status !== null && String(t.receipt_status) !== '1') return;
    hashes.push(t.hash.toLowerCase());
  });
  return { hashes, complete: !capped };
}

/**
 * Money that came INTO `address` on `chain` since `sinceIso`: every listed
 * stablecoin transfer to it and every plain ETH transaction to it, newest
 * first, at most `maxPages` pages of 100 of each (1790110000, the no-hash
 * arrivals list, src/lib/walletArrivals.ts). Only hints: a hash found here
 * is read in full (getEvmTx) and netted before anything is shown.
 * Every row must read as what it is (hash, amount, addresses, date); one
 * that doesn't fails the read rather than being skipped, and a read the
 * page cap stopped is never complete (Codex rounds 1 and 2). `reachedAt`
 * is then the newest date below which transfers may be missing, when the
 * rows gave one.
 */
export async function listEvmInbound(apiKey: string, chain: EvmChain, address: string, sinceIso: string, maxPages = 20): Promise<InboundScan> {
  const target = address.trim().toLowerCase();
  const hints: InboundHint[] = [];
  let capped = false;
  // the newest date below which a capped list may be missing transfers
  let missingBefore: string | null = null;

  const pageThrough = async (path: string, extra: Record<string, string>, take: (row: Record<string, unknown>) => void) => {
    const { capped: cut, oldest } = await pageHistory(apiKey, path, { chain, from_date: sinceIso, ...extra }, maxPages, take);
    if (cut) {
      capped = true;
      if (oldest && (missingBefore == null || oldest > missingBefore)) missingBefore = oldest;
    }
  };

  const contracts: Record<string, string> = {};
  Object.keys(STABLES[chain]).forEach((c, i) => { contracts[`contract_addresses[${i}]`] = c; });
  await pageThrough(`${target}/erc20/transfers`, contracts, t => {
    const token = t.address ?? t.token_address;
    if (!isHash(t.transaction_hash) || !isAddress(token) || !isAddress(t.to_address) || !isUnits(t.value)
        || !(t.from_address == null || isAddress(t.from_address))) throw unreadableHistory();
    const meta = STABLES[chain][token.toLowerCase()];
    if (!meta || t.to_address.toLowerCase() !== target) return;
    const amount = Number(t.value) / Math.pow(10, meta.decimals);
    if (!(amount > 0)) return;
    hints.push({ hash: t.transaction_hash.toLowerCase(), token: meta.symbol, amount, from: isAddress(t.from_address) ? t.from_address.toLowerCase() : null, at: t.block_timestamp as string });
  });
  await pageThrough(target, {}, t => {
    // a contract creation has no to_address; anything else must name one
    if (!isHash(t.hash) || !isUnits(t.value) || !(t.to_address == null || isAddress(t.to_address))
        || !(t.from_address == null || isAddress(t.from_address))) throw unreadableHistory();
    if (!isAddress(t.to_address) || t.to_address.toLowerCase() !== target) return;
    if (t.receipt_status !== undefined && t.receipt_status !== null && String(t.receipt_status) !== '1') return;
    const amount = Number(t.value) / 1e18;
    if (!(amount >= NATIVE_DUST.ETH)) return;
    hints.push({ hash: t.hash.toLowerCase(), token: 'ETH', amount, from: isAddress(t.from_address) ? t.from_address.toLowerCase() : null, at: t.block_timestamp as string });
  });

  return { hints, complete: !capped, reachedAt: capped ? missingBefore : null };
}

export type WalletBalances = { usdc: number; usdt: number; pyusd: number; native: number };

function parseBalances(
  chain: EvmChain,
  nat: { balance?: string },
  tokens: Array<{ token_address?: string; balance?: string; decimals?: number }>,
): WalletBalances {
  const out: WalletBalances = { usdc: 0, usdt: 0, pyusd: 0, native: Number(nat.balance || 0) / 1e18 };
  for (const t of Array.isArray(tokens) ? tokens : []) {
    const meta = STABLES[chain][String(t.token_address || '').toLowerCase()];
    if (!meta) continue;
    const amt = Number(t.balance || 0) / Math.pow(10, Number(t.decimals ?? meta.decimals));
    if (meta.symbol === 'USDC') out.usdc += amt;
    if (meta.symbol === 'USDT') out.usdt += amt;
    if (meta.symbol === 'PYUSD') out.pyusd += amt;
  }
  return out;
}

/** Current stablecoin + native balances of an EVM wallet. */
export async function getEvmBalances(apiKey: string, chain: EvmChain, address: string): Promise<WalletBalances> {
  const nat = await get(apiKey, `${EVM_BASE}/${address}/balance?chain=${chain}`) as { balance?: string };
  const tokens = await get(apiKey, `${EVM_BASE}/${address}/erc20?chain=${chain}`) as
    Array<{ token_address?: string; balance?: string; decimals?: number }>;
  return parseBalances(chain, nat, tokens);
}

/**
 * Balances AS OF a historical moment (the chain remembers even where our
 * snapshots don't): Moralis resolves the date to a block, then both
 * balance endpoints accept to_block. Used for a campaign's opening
 * balance — anchored to its first order's placed_at, so no payment for
 * that buy can already be inside the number.
 */
export async function getEvmBalancesAt(
  apiKey: string, chain: EvmChain, address: string, isoDate: string,
): Promise<WalletBalances & { block: number; blockTime: string | null }> {
  const d = await get(apiKey, `${EVM_BASE}/dateToBlock?chain=${chain}&date=${encodeURIComponent(isoDate)}`) as
    { block?: number; block_timestamp?: string };
  const block = Number(d.block || 0);
  if (!(block > 0)) throw new Error('Moralis could not resolve a block for that date.');
  const nat = await get(apiKey, `${EVM_BASE}/${address}/balance?chain=${chain}&to_block=${block}`) as { balance?: string };
  const tokens = await get(apiKey, `${EVM_BASE}/${address}/erc20?chain=${chain}&to_block=${block}`) as
    Array<{ token_address?: string; balance?: string; decimals?: number }>;
  return { ...parseBalances(chain, nat, tokens), block, blockTime: d.block_timestamp || null };
}
