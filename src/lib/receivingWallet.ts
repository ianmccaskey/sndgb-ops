/*
 * The wallet an on-chain check nets a transaction against, per network
 * (2026-11-29, Ian: "I need to be able to change the wallet address per
 * buy"). The rule is SQL's, not this file's: public.order_receiving_wallets
 * (migrations 1790105800, 1790110200) names, for eth / base / sol, the wallet
 * the ORDER was told to pay (a storefront order's payment option; an EVM
 * option covers both EVM networks), else its BUY's own wallet there (an ETH
 * order paid on Solana), else the Settings wallet. The reads that feed a
 * lookup return its JSON as `wallets`, and recordChainVerification re-proves
 * the address the lookup used before it writes.
 *
 * Pure: parsing the JSON and wording what was checked. lookupTxPayment
 * (src/lib/verifyPayment.ts) and the auto-reconcile pass use it.
 */

export const WALLET_NETWORKS = ['eth', 'base', 'sol'] as const;
export type WalletNetwork = typeof WALLET_NETWORKS[number];

export type ReceivingWallet = {
  /** NULL only for a Settings wallet that is not filled in */
  address: string | null;
  /** 'order' = the wallet this order was told to pay, or its buy's own on a network the order did not pick; 'settings' = the fallback */
  source: 'order' | 'settings';
  /** for source 'order': the rail of that option (eth / base / sol) */
  optionRail: string | null;
  /** for source 'order': the token the order was told to pay (USDC / USDT); null on a network it did not pick */
  token: string | null;
  /**
   * Every address known as one of OUR wallets in this network's family
   * (Settings, the wallets table, every campaign's payment options). A
   * transaction any of them signed is ours, never a buyer's payment.
   */
  ours: string[];
  /** the SQL's digest of `ours`; a write re-proves the list it was judged against */
  oursDigest: string;
};
export type ReceivingWallets = Partial<Record<WalletNetwork, ReceivingWallet>>;

export function isWalletNetwork(m: string): m is WalletNetwork {
  return (WALLET_NETWORKS as readonly string[]).includes(m);
}

/**
 * The `wallets` column as the transport hands it over (an object, or its
 * JSON text). NULL when it is absent or not the function's shape: a caller
 * must then refuse to look anything up, never fall back to Settings on its
 * own — the fallback is the SQL rule's to make.
 */
export function parseReceivingWallets(v: unknown): ReceivingWallets | null {
  let obj: unknown = v;
  if (typeof v === 'string') {
    try { obj = JSON.parse(v); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out: ReceivingWallets = {};
  for (const net of WALLET_NETWORKS) {
    const raw = (obj as Record<string, unknown>)[net];
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const source = r.source === 'order' ? 'order' : r.source === 'settings' ? 'settings' : null;
    if (!source) return null;
    const address = typeof r.address === 'string' && r.address.trim() ? r.address.trim() : null;
    // an order wallet always has an address (the SQL only names one that does)
    if (source === 'order' && !address) return null;
    if (!Array.isArray(r.ours) || r.ours.some(a => typeof a !== 'string')) return null;
    if (typeof r.ours_digest !== 'string' || !r.ours_digest) return null;
    out[net] = {
      address, source,
      optionRail: source === 'order' && typeof r.option_rail === 'string' ? r.option_rail : null,
      token: source === 'order' && typeof r.token === 'string' ? r.token : null,
      ours: (r.ours as string[]).map(a => a.trim()).filter(Boolean),
      oursDigest: r.ours_digest,
    };
  }
  return out;
}

export function shortAddress(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/**
 * What was checked, for the operator: "this order's ETH wallet 0x12ab…cdef"
 * or "the ETH wallet in Settings (0x12ab…cdef)". Never "wallet address in
 * Settings" — that phrase is reserved for the missing-wallet refusal, which
 * classifyLookupError (src/lib/autoRecon.ts) reads as a setup problem.
 */
export function walletLabel(network: WalletNetwork, w: ReceivingWallet): string {
  const net = network.toUpperCase();
  const at = w.address ? shortAddress(w.address) : '(none set)';
  if (w.source === 'order') {
    const via = w.optionRail && w.optionRail !== network ? ` — the buy's ${w.optionRail.toUpperCase()} address` : '';
    return `this order's ${net} wallet ${at}${via}`;
  }
  return `the ${net} wallet in Settings (${at})`;
}

/** The refusal when the network has no wallet to net against. */
export function missingWalletMessage(network: WalletNetwork): string {
  return `Set the ${network.toUpperCase()} receiving wallet address in Settings first — without it the lookup cannot tell what our wallet kept.`;
}

/** The refusal when the caller has no wallets for this order at all. */
export const WALLETS_UNREAD = 'Could not read which wallet this order was told to pay, so nothing was looked up — reload and try again.';
