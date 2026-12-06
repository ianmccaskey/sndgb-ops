/*
 * A storefront member's saved pay-from wallets (1790107500,
 * storefront.customer_wallets, read by getOrderMemberWallets) as the order
 * sheet shows them, and whether a hash Ops verifies came from one. Evidence
 * for the operator only: nothing here gates, records or rejects a payment,
 * and none of it goes to the assistant (member fields).
 */
import { shortHash } from '@/lib/explorer';
import type { Payers } from '@/lib/verifyPayment';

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

const short = (a: string) => shortHash(a, 6, 4);
const listOf = (as: string[]) => `${as.slice(0, 2).map(short).join(' and ')}${as.length > 2 ? ` and ${as.length - 2} more` : ''}`;

/**
 * One or two sentences on whether a verified hash's money came from the
 * member's saved wallet for its network, or null when there is nothing to
 * say (no account, no wallet saved for that network, or the saved one is
 * now ours). Only a SENDER of money the wallet kept counts as "sent from";
 * a signer is said to have signed, no named sender is "can't tell", never a
 * non-match, and when some of the money names no sender
 * (`sendersComplete` false) nothing is said about "all" of it either way.
 */
export function payerSentence(method: string, payers: Payers, member: MemberWallets): string | null {
  const chain = familyOf(method);
  if (!chain || !member) return null;
  const saved = member.wallets.find(w => w.chain === chain);
  if (!saved || saved.nowOurs) return null;
  const label = `the member's saved ${FAMILY_LABEL[chain]} wallet (${short(saved.address)})`;
  const mine = (a: string) => key(chain, a) === key(chain, saved.address);
  const shared = saved.alsoSavedBy > 0 ? ` ${saved.alsoSavedBy} other member${saved.alsoSavedBy === 1 ? '' : 's'} saved the same wallet.` : '';
  const otherSenders = payers.senders.filter(a => !mine(a));
  const signed = payers.signers.some(mine);
  if (payers.senders.some(mine)) {
    if (!payers.sendersComplete) {
      return `Some of the money came from ${label}${otherSenders.length ? `, some from ${listOf(otherSenders)}` : ''}; the lookup names no sender for the rest.${shared}`;
    }
    return otherSenders.length
      ? `Part of the money came from ${label}; the rest from ${listOf(otherSenders)}.${shared}`
      : `Sent from ${label}.${shared}`;
  }
  if (payers.senders.length === 0) {
    return `The lookup names no sender for the money, so it can't say whether it came from ${label}${signed ? ', though that wallet signed the transaction' : ''}.`;
  }
  if (!payers.sendersComplete) {
    return `The lookup names ${listOf(payers.senders)} for some of the money and no sender for the rest, so it can't say whether any came from ${label}${signed ? ', though that wallet signed the transaction' : ''}.`;
  }
  if (signed) {
    return `${label[0].toUpperCase()}${label.slice(1)} signed this transaction, but the money came from ${listOf(payers.senders)} (a smart wallet or a relayed payment looks like this).${shared}`;
  }
  return `Not from ${label}: the money came from ${listOf(payers.senders)}. A payment sent from an exchange comes from the exchange's own wallet, so this alone doesn't make it someone else's.`;
}
