/*
 * A storefront member's saved pay-from wallets (1790107500,
 * storefront.customer_wallets, read by getOrderMemberWallets) as the order
 * sheet shows them, and whether a hash Ops verifies came from one. Evidence
 * for the operator only: nothing here gates, records or rejects a payment,
 * and none of it goes to the assistant (member fields).
 */
import { shortHash } from '@/lib/explorer';

export type MemberWalletChain = 'evm' | 'sol';
export type MemberWallet = {
  chain: MemberWalletChain;
  address: string;
  /** the address became one of OUR wallets after the member saved it: not evidence of anything */
  nowOurs: boolean;
  /** how many other members saved the same address */
  alsoSavedBy: number;
};
/** null = no storefront account behind the order (base44, pasted, manual, no-account); else the member's wallets, maybe none */
export type MemberWallets = { wallets: MemberWallet[] } | null;

type Row = { has_account?: unknown; chain?: unknown; address?: unknown; now_ours?: unknown; also_saved_by?: unknown };

/** The action's rows → the member's wallets. One row with chain NULL = an account that saved none; no row = no account. */
export function parseMemberWallets(rows: Row[]): MemberWallets {
  if (rows.length === 0) return null;
  const wallets: MemberWallet[] = [];
  for (const r of rows) {
    if ((r.chain === 'evm' || r.chain === 'sol') && typeof r.address === 'string' && r.address) {
      wallets.push({ chain: r.chain, address: r.address, nowOurs: r.now_ours === true || r.now_ours === 't', alsoSavedBy: Number(r.also_saved_by) || 0 });
    }
  }
  return { wallets };
}

/** The wallet family a payment network belongs to: one EVM address is the same account on Ethereum and Base. */
export function familyOf(method: string): MemberWalletChain | null {
  return method === 'eth' || method === 'base' ? 'evm' : method === 'sol' ? 'sol' : null;
}

const key = (chain: MemberWalletChain, a: string) => (chain === 'evm' ? a.trim().toLowerCase() : a.trim());

export const FAMILY_LABEL: Record<MemberWalletChain, string> = { evm: 'Ethereum / Base', sol: 'Solana' };

/**
 * One sentence on whether a verified hash came from the member's saved
 * wallet for its network, or null when there is nothing to say (no account,
 * no wallet saved for that network, or the saved one is now ours).
 */
export function payerSentence(method: string, payers: string[], member: MemberWallets): string | null {
  const chain = familyOf(method);
  if (!chain || !member) return null;
  const saved = member.wallets.find(w => w.chain === chain);
  if (!saved || saved.nowOurs) return null;
  const others = saved.alsoSavedBy > 0 ? ` ${saved.alsoSavedBy} other member${saved.alsoSavedBy === 1 ? '' : 's'} saved the same wallet.` : '';
  if (payers.some(p => key(chain, p) === key(chain, saved.address))) {
    return `Sent from the member's saved ${FAMILY_LABEL[chain]} wallet (${shortHash(saved.address, 6, 4)}).${others}`;
  }
  const from = payers.length ? ` It came from ${payers.slice(0, 2).map(p => shortHash(p, 6, 4)).join(' / ')}${payers.length > 2 ? ' and others' : ''}.` : '';
  return `Not from the member's saved ${FAMILY_LABEL[chain]} wallet (${shortHash(saved.address, 6, 4)}).${from} A payment sent from an exchange comes from the exchange's own wallet, so this alone doesn't make it someone else's.`;
}
