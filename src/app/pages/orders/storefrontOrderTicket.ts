import { STOREFRONT_ORIGIN } from '@/app/pages/storefront/steps/types';

/**
 * Sends a one-time order ticket (storefront.ops_order_ticket /
 * ops_order_cancel_ticket, 1790107300) to p2collective.app, which reads the
 * whole request from the ticket, never from this call. Shared by Orders →
 * Add order (MemberOrderDialog) and the order sheet's "Cancel on
 * p2collective.app". `settled` false = whether the order was placed is
 * unknown (no readable answer, a server error, an expired ticket, the rate
 * limit): the form must resend the SAME order, whose client token makes the
 * storefront hand back the order the first try made instead of placing a
 * second. A refusal (409 open orders, 422 a rule) settles a form's FIRST
 * try: p2collective.app looked for an earlier order of the form before any
 * rule, and there was no earlier try. It does not settle a resend, whose
 * earlier try may still be placing the order (MemberOrderDialog keeps the
 * form locked then).
 */

export type OpenStorefrontOrder = { orderNumber: string; kits: number; totalUsd: string };

export type StorefrontOrderAnswer =
  | {
      ok: true;
      orderNumber: string;
      orderId?: number;
      /** false: this form had already placed it (a retry after a lost answer) */
      created?: boolean;
      forAccount?: boolean;
      totalUsd?: string | null;
      adminFeeUsd?: string | null;
      shippingFeeUsd?: string | null;
      /** the member's order this one was added to as a separate payment, shipping charged once across them (1790109200); null / absent: an order of its own */
      addedTo?: string | null;
      cancelled?: boolean;
    }
  | { ok: false; error: string; settled: boolean; openOrders?: OpenStorefrontOrder[]; lineId?: number };

export async function sendStorefrontOrderTicket(ticket: string): Promise<StorefrontOrderAnswer> {
  let answer: Response;
  try {
    answer = await fetch(`${STOREFRONT_ORIGIN}/api/ops/group-buy-orders`, { method: 'POST', headers: { 'x-order-ticket': ticket } });
  } catch {
    return { ok: false, settled: false, error: 'p2collective.app could not be reached, so whether it took the order is unknown. Check the connection and send the same order again: it is never placed twice.' };
  }
  const body = await answer.json().catch(() => null) as ({ ok?: unknown; error?: unknown } & Record<string, unknown>) | null;
  if (!body || typeof body !== 'object' || typeof body.ok !== 'boolean') {
    return { ok: false, settled: false, error: `p2collective.app answered ${answer.status} with nothing readable, so whether it took the order is unknown. Send the same order again: it is never placed twice.` };
  }
  if (body.ok === true) return body as unknown as StorefrontOrderAnswer;
  return { ...(body as object), ok: false, error: String(body.error ?? `p2collective.app refused it (${answer.status}).`), settled: answer.status === 409 || answer.status === 422 } as StorefrontOrderAnswer;
}

/** The ticket the create action returned, or null. */
export const ticketOf = (res: unknown): string | null => {
  const t = Array.isArray(res) ? (res[0] as { ticket?: unknown } | undefined)?.ticket : undefined;
  return typeof t === 'string' && t ? t : null;
};
