import { action } from '@uibakery/data';

function getOrder() {
  return action('getOrder', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o.*, c.display_name AS customer_name, c.email AS customer_email,
             r.recon_status, r.received_usd, r.override_usd, r.effective_received_usd, r.diff_usd,
             r.comp_usd, r.writeoff_usd, r.due_usd, r.pending_payment_count,
             r.credits_usd, r.refunds_usd,
             -- kits taken off a p2collective.app order whose money stayed as the member's credit (1790110700)
             r.kit_credit_usd,
             -- split-kit fee already inside total_usd (the ordering app adds
             -- it): the ORDER-TIME SNAPSHOT on each line is summed here, so a
             -- later campaign-config fee change never rewrites this order
             (SELECT COALESCE(SUM(oi2.split_fee_usd), 0)
              FROM order_items oi2
              WHERE oi2.order_id = o.id AND oi2.removed_at IS NULL
                AND oi2.split_fee_usd > 0) AS split_fee_usd,
             -- the label the member paid for (1790107100), live from the
             -- storefront order the registry matches by number and campaign;
             -- its fee is already inside shipping_fee_usd
             COALESCE(sp.ship_speed, 'standard') AS ship_speed,
             COALESCE(sp.expedite_fee_usd, 0) AS expedite_fee_usd,
             -- an order the organizers placed from Ops (1790107300): who
             -- placed it, whether it has no p2collective.app account (then
             -- only Ops can cancel it there), and its status there
             sp.id AS storefront_order_id, sp.placed_by AS storefront_placed_by,
             (sp.id IS NOT NULL AND sp.auth_user_id IS NULL) AS storefront_no_account,
             sp.status::text AS storefront_status,
             -- the payment option the member's order pays on: Add kits places the add-on on it (1790110700)
             sp.payment_option_id AS storefront_payment_option_id,
             -- a no-account order whose email an account uses NOW (the customer signed up after it was placed):
             -- the operator cancels it and places it again in their account
             (sp.id IS NOT NULL AND sp.auth_user_id IS NULL AND (
                EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.email = lower(sp.contact_email::text))
                OR EXISTS (SELECT 1 FROM storefront.customer_profiles cp WHERE lower(cp.email::text) = lower(sp.contact_email::text))
             )) AS storefront_account_now
      FROM orders o
      LEFT JOIN LATERAL (
        SELECT so.ship_speed, so.expedite_fee_usd, so.id, so.placed_by, so.auth_user_id, so.status, so.contact_email, so.payment_option_id
        FROM storefront.orders so
        WHERE COALESCE(o.raw_import->>'source', '') = 'storefront'
          AND so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
      ) sp ON true
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN v_order_reconciliation r ON r.order_id = o.id
      WHERE o.id = {{params.order_id}}::bigint
    `,
  });
}

export default getOrder;
