/**
 * Client-side Moralis integration for the EVM rails (Ethereum + Base).
 * The deep-index API serves `Access-Control-Allow-Origin: *` with the
 * x-api-key header allowed, so the browser can call it directly.
 *
 * Used for:
 *  - verifying a customer payment by transaction hash (stablecoin transfers
 *    in both directions decoded from the tx logs, plus the sender)
 *  - wallet balance snapshots
 */

import { fetchWithBackoff } from './http';
import { NATIVE_DUST } from './txNet';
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

async function get(apiKey: string, url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchWithBackoff(url, { headers: { 'X-API-Key': apiKey, accept: 'application/json' } });
  } catch {
    throw new Error('Could not reach Moralis — check your network connection.');
  }
  if (!res.ok) {
    if (res.status === 429) throw new Error('Moralis is rate-limiting (429) — wait a few seconds and retry.');
    const body = await res.json().catch(() => null) as { message?: string } | null;
    // a bare 404 must still read as "not found" so the tx-lookup caller can
    // recognize it and explain indexing lag
    if (res.status === 404) throw new Error(body?.message || 'Not found (HTTP 404).');
    throw new Error(body?.message || `Moralis request failed (HTTP ${res.status}).`);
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

/** One hash, parsed: listed transfers in BOTH directions, and the account that signed it. */
export type EvmTx = { transfers: ChainTransfer[]; signers: string[] };

/**
 * All stablecoin (and native ETH) transfers inside one transaction, in
 * both directions — the caller nets what its wallet kept
 * (src/lib/txNet.ts) — and its signer, so a swap the receiving wallet made
 * itself is recognisable.
 */
export async function getEvmTx(apiKey: string, chain: EvmChain, txHash: string): Promise<EvmTx> {
  let d: {
    to_address?: string; from_address?: string; value?: string; block_timestamp?: string;
    receipt_status?: string;
    logs?: { address?: string; topic0?: string; topic1?: string; topic2?: string; data?: string }[];
  };
  try {
    d = await get(apiKey, `${EVM_BASE}/transaction/${txHash}?chain=${chain}`) as typeof d;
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
  return { transfers, signers: [signer] };
}

type PagedTransfers = {
  result?: { address?: string; token_address?: string; transaction_hash?: string; to_address?: string; from_address?: string; value?: string | number; block_timestamp?: string }[];
  cursor?: string | null;
};
type PagedNative = {
  result?: { hash?: string; to_address?: string; from_address?: string; value?: string | number; block_timestamp?: string; receipt_status?: string | number }[];
  cursor?: string | null;
};

/**
 * Money that came INTO `address` on `chain` since `sinceIso`: every listed
 * stablecoin transfer to it and every plain ETH transaction to it, newest
 * first, at most `maxPages` pages of 100 of each (1790110000, the no-hash
 * arrivals list, src/lib/walletArrivals.ts). Only hints: a hash found here
 * is read in full (getEvmTx) and netted before anything is shown.
 * `complete` is false when the page cap stopped the read; `reachedAt` is
 * then the oldest transfer it got to.
 */
export async function listEvmInbound(apiKey: string, chain: EvmChain, address: string, sinceIso: string, maxPages = 20): Promise<InboundScan> {
  const target = address.trim().toLowerCase();
  const hints: InboundHint[] = [];
  // the newest date below which a capped list may be missing transfers
  let missingBefore: string | null = null;

  // one list, newest first, page by page: `take` keeps what it wants from a row
  const pageThrough = async <T extends { block_timestamp?: string }>(path: string, extra: Record<string, string>, take: (row: T) => void) => {
    let cursor: string | null = null;
    let pages = 0;
    let oldest: string | null = null;
    do {
      const q = new URLSearchParams({ chain, from_date: sinceIso, order: 'DESC', limit: '100', ...extra });
      if (cursor) q.set('cursor', cursor);
      const d = await get(apiKey, `${EVM_BASE}/${path}?${q}`) as { result?: unknown; cursor?: unknown } | null;
      // an answer in another shape is refused, never read as an empty, complete history (Codex round 1)
      if (!d || typeof d !== 'object' || !Array.isArray(d.result)
          || !(d.cursor == null || typeof d.cursor === 'string')
          || d.result.some(row => !row || typeof row !== 'object')) {
        throw new Error('Moralis answered the wallet history in a shape this app does not know, so it was not read.');
      }
      for (const row of d.result as T[]) {
        if (row.block_timestamp && (oldest == null || row.block_timestamp < oldest)) oldest = row.block_timestamp;
        take(row);
      }
      cursor = (d.cursor as string | null | undefined) || null;
      pages++;
    } while (cursor && pages < maxPages);
    if (cursor && oldest && (missingBefore == null || oldest > missingBefore)) missingBefore = oldest;
  };

  const contracts: Record<string, string> = {};
  Object.keys(STABLES[chain]).forEach((c, i) => { contracts[`contract_addresses[${i}]`] = c; });
  await pageThrough<NonNullable<PagedTransfers['result']>[number]>(`${target}/erc20/transfers`, contracts, t => {
    const meta = STABLES[chain][String(t.address || t.token_address || '').toLowerCase()];
    if (!meta || String(t.to_address || '').toLowerCase() !== target) return;
    const amount = Number(t.value || 0) / Math.pow(10, meta.decimals);
    const hash = String(t.transaction_hash || '').toLowerCase();
    if (!(amount > 0) || !/^0x[0-9a-f]{64}$/.test(hash)) return;
    hints.push({ hash, token: meta.symbol, amount, from: t.from_address ? t.from_address.toLowerCase() : null, at: t.block_timestamp || null });
  });
  await pageThrough<NonNullable<PagedNative['result']>[number]>(target, {}, t => {
    if (String(t.to_address || '').toLowerCase() !== target) return;
    if (t.receipt_status !== undefined && t.receipt_status !== null && String(t.receipt_status) !== '1') return;
    const amount = Number(t.value || 0) / 1e18;
    const hash = String(t.hash || '').toLowerCase();
    if (!(amount >= NATIVE_DUST.ETH) || !/^0x[0-9a-f]{64}$/.test(hash)) return;
    hints.push({ hash, token: 'ETH', amount, from: t.from_address ? t.from_address.toLowerCase() : null, at: t.block_timestamp || null });
  });

  return { hints, complete: missingBefore == null, reachedAt: missingBefore };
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
