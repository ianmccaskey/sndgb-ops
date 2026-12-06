/*
 * Where a storefront order's payments came FROM (1790107900,
 * getOrderPaymentSenders → storefront.order_payment_senders), as the order
 * sheet shows it under each payment: the sending address the storefront
 * recorded when it found the transaction on-chain, whether the member saved
 * it on their account, and how many other members paid from or saved it.
 * Evidence for the operator only: nothing here gates, records or rejects a
 * payment, and none of it goes to the assistant (member fields).
 */
import { dbText } from '@/lib/dbText';

export type PaymentSender = {
  network: string;
  chain: 'evm' | 'sol';
  address: string;
  saved: boolean;
  /** other members who paid from or saved the same address (an exchange's wallet reads as many) */
  otherMembers: number;
};

export type OrderPaymentSenders = {
  /** by Ops payment id; a claim not imported yet has none */
  byPayment: Map<string, PaymentSender[]>;
  /** how many addresses this member has paid from in all; null = no account behind the order */
  memberAddresses: number | null;
};

type Row = { ops_payment_id?: unknown; network?: unknown; chain?: unknown; address?: unknown; saved?: unknown; other_members?: unknown; member_addresses?: unknown };

const yes = (v: unknown) => v === true || v === 't' || v === 'true';

/** The action's rows → senders keyed by Ops payment. No row = no storefront claim with a sender. */
export function parsePaymentSenders(rows: Row[]): OrderPaymentSenders {
  const byPayment = new Map<string, PaymentSender[]>();
  let memberAddresses: number | null = null;
  for (const r of rows) {
    const address = dbText(r.address).trim();
    if (!address || (r.chain !== 'evm' && r.chain !== 'sol')) continue;
    if (r.member_addresses != null && r.member_addresses !== '') memberAddresses = Number(r.member_addresses) || 0;
    if (r.ops_payment_id == null || r.ops_payment_id === '') continue;
    const id = String(r.ops_payment_id);
    const list = byPayment.get(id) ?? [];
    list.push({ network: String(r.network ?? ''), chain: r.chain, address, saved: yes(r.saved), otherMembers: Number(r.other_members) || 0 });
    byPayment.set(id, list);
  }
  return { byPayment, memberAddresses };
}
