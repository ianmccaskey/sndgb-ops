import { action } from '@uibakery/data';

/**
 * The direct-ship state of a p2collective.app order, as the storefront holds
 * it now, for the order sheet's "Direct ship" control (1790109800): the order
 * and every payment of it to its address (its group), whether it ships direct,
 * the campaign's sizes, each vendor's "Vendor ships direct" kits across the
 * group, and why switching it to direct (to_direct) or back to us (to_us) is
 * refused now (NULL = allowed), the sentences setStorefrontDirectShip raises.
 * No row for an order not placed on p2collective.app. Read-only.
 */
function getStorefrontDirectShip() {
  return action('getStorefrontDirectShip', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.orders, s.ships_direct, s.offered, s.more_direct, s.over_kits, s.line_over_kits, s.direct_kits, s.to_direct, s.to_us
      FROM (SELECT public.storefront_order_of(NULLIF({{params.order_id}}::text, '')::bigint) AS sf) x
      CROSS JOIN LATERAL storefront.order_direct_ship_state(x.sf, NULL) s
      WHERE x.sf IS NOT NULL
    `,
  });
}

export default getStorefrontDirectShip;
