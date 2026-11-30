/**
 * Our wallets as rows of public.wallets (1790106000): the default wallet per
 * network (what base44, pasted and manual orders verify against) and the buy
 * wallets a campaign's payment options point at. An EVM wallet is one
 * address with a row on ETH and a row on Base (each holds its own balance);
 * Settings shows the pair as one wallet.
 */

export type WalletRowLike = {
  id: number;
  name: string;
  chain: string;
  address: string | null;
  active: boolean;
  is_default?: boolean | null;
  option_count?: string | number | null;
  active_option_count?: string | number | null;
};

export type WalletFamily = 'evm' | 'sol';

export const familyOf = (chain: string): WalletFamily | null =>
  chain === 'eth' || chain === 'base' ? 'evm' : chain === 'sol' ? 'sol' : null;

const norm = (chain: string, address: string) => (familyOf(chain) === 'evm' ? address.toLowerCase() : address);

/** The network to read a wallet's balance on: its own chain, never ETH for a Base row. */
export const balanceNetwork = (chain: string): 'eth' | 'base' | 'sol' | null =>
  chain === 'eth' || chain === 'base' || chain === 'sol' ? chain : null;

/**
 * The wallets whose stablecoins are the group-buy pool (Financials' wallet
 * coverage, the Planner): every ACTIVE ETH, Base and Solana wallet with an
 * address, default or buy. One EVM address holds separate balances on ETH
 * and on Base, so both rows count, each read on its own network.
 */
export function poolWallets<T extends WalletRowLike>(ws: T[]): T[] {
  return ws.filter(w => w.active && balanceNetwork(w.chain) != null && !!w.address);
}

export type WalletGroup<T extends WalletRowLike> = {
  key: string;
  /** the name typed when it was added (the rows carry " · ETH" / " · Base" / " · SOL") */
  name: string;
  family: WalletFamily;
  address: string;
  rows: T[];
  active: boolean;
  /** payment options (any campaign, live or retired) that point at one of its rows */
  optionCount: number;
  activeOptionCount: number;
};

const SUFFIX = / · (ETH|Base|SOL)$/;

/**
 * Settings → Receiving wallets: the default rows one by one (each address
 * is edited in place), and every other ETH / Base / Solana wallet grouped by
 * address, so an EVM wallet's two rows read and act as one.
 */
export function groupWallets<T extends WalletRowLike>(ws: T[]): { defaults: T[]; buys: WalletGroup<T>[] } {
  const order = (c: string) => (c === 'eth' ? 0 : c === 'base' ? 1 : c === 'sol' ? 2 : 3);
  const defaults = ws.filter(w => w.is_default).sort((a, b) => order(a.chain) - order(b.chain) || a.id - b.id);
  const byKey = new Map<string, WalletGroup<T>>();
  for (const w of [...ws].sort((a, b) => a.id - b.id)) {
    const fam = familyOf(w.chain);
    if (w.is_default || !fam || !w.address) continue;
    const key = `${fam}:${norm(w.chain, w.address)}`;
    const g = byKey.get(key);
    const n = Number(w.option_count || 0);
    const na = Number(w.active_option_count || 0);
    if (g) {
      g.rows.push(w);
      g.active = g.active || w.active;
      g.optionCount += n;
      g.activeOptionCount += na;
    } else {
      byKey.set(key, {
        key, name: w.name.replace(SUFFIX, ''), family: fam, address: w.address, rows: [w],
        active: w.active, optionCount: n, activeOptionCount: na,
      });
    }
  }
  for (const g of byKey.values()) g.rows.sort((a, b) => order(a.chain) - order(b.chain));
  const buys = [...byKey.values()].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return { defaults, buys };
}

export const NETWORK_LABEL: Record<WalletFamily, string> = { evm: 'ETH + Base', sol: 'Solana' };

/** Same shapes the database checks (wallet_address_ok); the database stays the judge. */
export function isWalletAddress(family: WalletFamily, address: string): boolean {
  const a = address.trim();
  return family === 'evm' ? /^0x[0-9a-fA-F]{40}$/.test(a) : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
}
