import { STOREFRONT_ORIGIN } from '@/app/pages/storefront/steps/types';

/**
 * Sends a one-time order ticket (storefront.ops_order_ticket /
 * ops_order_cancel_ticket, 1790107300) to p2collective.app, which reads the
 * whole request from the ticket, never from this call. Shared by Orders →
 * Add order (MemberOrderDialog) and the order sheet's "Cancel on
 * p2collective.app". `lost` = no readable answer came back: the order may or
 * may not have been placed. A retry from the same form carries the same
 * client token, so the storefront hands back the order the first try made
 * instead of placing a second.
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
      cancelled?: boolean;
    }
  | { ok: false; error: string; lost?: boolean; openOrders?: OpenStorefrontOrder[]; lineId?: number };

export async function sendStorefrontOrderTicket(ticket: string): Promise<StorefrontOrderAnswer> {
  let answer: Response;
  try {
    answer = await fetch(`${STOREFRONT_ORIGIN}/api/ops/group-buy-orders`, { method: 'POST', headers: { 'x-order-ticket': ticket } });
  } catch {
    return { ok: false, lost: true, error: 'p2collective.app could not be reached, so whether it took the order is unknown. Check the connection and press the button again: the same form never places the order twice.' };
  }
  const body = await answer.json().catch(() => null) as StorefrontOrderAnswer | null;
  if (!body || typeof body !== 'object' || typeof (body as { ok?: unknown }).ok !== 'boolean') {
    return { ok: false, lost: answer.status >= 500, error: `p2collective.app answered ${answer.status} with nothing readable. Press the button again: the same form never places the order twice.` };
  }
  return body;
}

/** The ticket the create action returned, or null. */
export const ticketOf = (res: unknown): string | null => {
  const t = Array.isArray(res) ? (res[0] as { ticket?: unknown } | undefined)?.ticket : undefined;
  return typeof t === 'string' && t ? t : null;
};
