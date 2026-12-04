import { action } from '@uibakery/data';

/**
 * A one-time ticket asking p2collective.app to place a group-buy order
 * (storefront.ops_order_ticket, 1790107300). The database resolves the
 * member from `email` (the email on their p2collective.app account);
 * `no_account` 'true' is the operator's confirmed override for a customer
 * with no account, refused when an account does use the email. `request`
 * is the order as JSON (lines, rail, payment option, ship-to, speed,
 * insurance, note, the dialog's client token). The page POSTs the ticket to
 * /api/ops/group-buy-orders; the storefront prices and places the order and
 * audits it under `actor`. Refusals are plain sentences (HINT 'no-account'
 * when no account uses the email).
 */
function createOpsOrderTicket() {
  return action('createOpsOrderTicket', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT storefront.ops_order_ticket(
               NULLIF({{params.group_buy_id}}::text, '')::bigint,
               {{params.email}}::text,
               COALESCE(NULLIF({{params.no_account}}::text, '')::boolean, false),
               {{params.request}}::jsonb,
               {{params.actor}}::text) AS ticket
    `,
  });
}

export default createOpsOrderTicket;
