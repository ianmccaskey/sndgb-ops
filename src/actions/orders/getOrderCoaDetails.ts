import { action } from '@uibakery/data';

/**
 * The COA details of one storefront order, for the order sheet (1790107200):
 * the storefront copy matched by number and campaign, as getOrder matches
 * it. No row for a base44, pasted or manual order. state is
 * storefront.order_coa_details_state ('open', 'locked', 'cancelled',
 * 'no_coa'). Kept out of getOrder on purpose: that row feeds the
 * assistant's facts, and these are member fields.
 */
function getOrderCoaDetails() {
  return action('getOrderCoaDetails', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT storefront.order_coa_details_state(so.id) AS state,
             '#' || d.display_name AS display_name, d.contact, d.contact_kind, d.logo_key, d.updated_at,
             l.locked_at
      FROM public.orders o
      JOIN storefront.orders so ON so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
      LEFT JOIN storefront.order_coa_details d ON d.order_id = so.id
      LEFT JOIN storefront.campaign_coa_details_locks l ON l.group_buy_id = so.group_buy_id
      WHERE o.id = NULLIF({{params.order_id}}::text, '')::bigint
        AND COALESCE(o.raw_import->>'source', '') = 'storefront'
    `,
  });
}

export default getOrderCoaDetails;
