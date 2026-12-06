import { action } from '@uibakery/data';

/**
 * The pay-from wallets the member saved on their p2collective.app account
 * (storefront.customer_wallets, 1790107500), for one storefront order's
 * sheet: the storefront copy matched by number and campaign, as getOrder
 * matches it. One row per saved wallet; one row with chain NULL when the
 * member saved none; no row for a base44, pasted, manual or no-account
 * order. now_ours: the address became one of our receiving wallets after it
 * was saved; also_saved_by: how many other members saved it too. Kept out
 * of getOrder on purpose: that row feeds the assistant's facts, and these
 * are member fields.
 */
function getOrderMemberWallets() {
  return action('getOrderMemberWallets', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT TRUE AS has_account, cw.chain, cw.address, cw.updated_at,
             CASE WHEN cw.address IS NULL THEN FALSE
                  ELSE storefront.customer_wallet_is_ours(so.auth_user_id, cw.chain, cw.address) END AS now_ours,
             (SELECT COUNT(*) FROM storefront.customer_wallets o2
               WHERE o2.auth_user_id <> so.auth_user_id
                 AND o2.chain = cw.chain
                 AND storefront.customer_wallet_key(o2.chain, o2.address) = storefront.customer_wallet_key(cw.chain, cw.address)) AS also_saved_by
      FROM public.orders o
      JOIN storefront.orders so ON so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
      LEFT JOIN storefront.customer_wallets cw ON cw.auth_user_id = so.auth_user_id
      WHERE o.id = NULLIF({{params.order_id}}::text, '')::bigint
        AND COALESCE(o.raw_import->>'source', '') = 'storefront'
        AND so.auth_user_id IS NOT NULL
      ORDER BY cw.chain
    `,
  });
}

export default getOrderMemberWallets;
