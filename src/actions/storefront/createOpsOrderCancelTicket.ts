import { action } from '@uibakery/data';

/**
 * A one-time ticket asking p2collective.app to cancel an unpaid order the
 * organizers placed from Ops with NO account (storefront.ops_order_cancel_ticket,
 * 1790107300): nobody can cancel it on the app. `order_id` is the
 * storefront order's id. A member's order is refused: they cancel it on
 * the app. The page POSTs the ticket to /api/ops/group-buy-orders; the
 * storefront cancels under the member cancel's locks and audits under `actor`.
 */
function createOpsOrderCancelTicket() {
  return action('createOpsOrderCancelTicket', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT storefront.ops_order_cancel_ticket(
               NULLIF({{params.order_id}}::text, '')::bigint,
               {{params.reason}}::text,
               {{params.actor}}::text) AS ticket
    `,
  });
}

export default createOpsOrderCancelTicket;
