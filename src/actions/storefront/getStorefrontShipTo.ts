import { action } from '@uibakery/data';

/**
 * The ship-to of a p2collective.app order as the STOREFRONT holds it now
 * (Ops' copy may lag it by one import), for the order sheet's "Correct
 * ship-to" form (1790109300): the recipient, phone and address, the
 * compare-and-set version correctStorefrontShipTo checks, and `blocked`, the
 * sentence the correction would refuse with now (in a box, a direct-ship
 * transfer, shipped direct, cancelled), NULL when it can be corrected, and
 * `orders`, every payment of the order that the correction moves together
 * (1790110500: an order paid in parts changes as one). Matched as the import proves it (raw_import's
 * storefront id, same campaign, same number); no row for any other order.
 * Phone, ZIP and street lines come '#'-guarded (lib/dbText.ts). Its own load, never in
 * getOrder, whose row feeds the assistant. Read-only.
 */
function getStorefrontShipTo() {
  return action('getStorefrontShipTo', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT so.id AS storefront_order_id, so.order_number, so.status::text AS storefront_status,
             so.contact_name,
             -- a phone, a ZIP or a street line can be digits only (lib/dbText.ts)
             '#' || COALESCE(so.contact_phone, '') AS contact_phone,
             '#' || so.address_line1 AS address_line1,
             '#' || COALESCE(so.address_line2, '') AS address_line2,
             so.city, so.state_code,
             '#' || so.postal_code AS postal_code,
             public.storefront_ship_to_version(so.contact_name, so.contact_phone, so.address_line1, so.address_line2,
                                               so.city, so.state_code, so.postal_code) AS version,
             public.storefront_ship_to_blocked(o.id) AS blocked,
             (SELECT st.orders FROM storefront.order_ship_to_state(so.id, NULL) st) AS orders,
             EXISTS (SELECT 1 FROM order_items oi
                     WHERE oi.order_id = o.id AND oi.removed_at IS NULL AND oi.direct_ship) AS has_direct_lines
      FROM orders o
      JOIN storefront.orders so
        ON so.id::text = o.raw_import->>'storefront_order_id'
       AND so.group_buy_id = o.group_buy_id AND so.order_number = o.order_number
      WHERE o.id = NULLIF({{params.order_id}}::text, '')::bigint
        AND o.raw_import->>'source' = 'storefront'
    `,
  });
}

export default getStorefrontShipTo;
