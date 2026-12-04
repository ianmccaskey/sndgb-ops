import { action } from '@uibakery/data';

/**
 * The campaign's live orders placed from Ops with NO account whose email a
 * p2collective.app account uses now (1790107300): the customer signed up
 * after the order was placed (Neon Auth's sign-up can't share a lock with the
 * placement, so a sign-up in the same instant gets past both checks). The
 * Orders page lists them for the operator, who cancels each (its order sheet,
 * while unpaid) and places it again in the customer's account. `order_id` is
 * the Ops copy once imported (null before). Read-only.
 */
function listNoAccountOrdersWithAccount() {
  return action('listNoAccountOrdersWithAccount', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT so.id AS storefront_order_id, so.order_number, so.status::text AS status, so.placed_by, so.placed_at,
             po.id AS order_id
      FROM storefront.orders so
      LEFT JOIN orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
      WHERE so.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
        AND so.auth_user_id IS NULL AND so.placed_by IS NOT NULL AND so.status <> 'cancelled'
        AND (EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.email = lower(so.contact_email::text))
             OR EXISTS (SELECT 1 FROM storefront.customer_profiles cp WHERE lower(cp.email::text) = lower(so.contact_email::text)))
      ORDER BY so.placed_at, so.id
    `,
  });
}

export default listNoAccountOrdersWithAccount;
