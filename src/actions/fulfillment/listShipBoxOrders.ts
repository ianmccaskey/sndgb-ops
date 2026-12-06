import { action } from '@uibakery/data';

/**
 * The OTHER orders that may go in this order's box now (1790109100): the
 * same member's paid storefront orders in the campaign, to the same name and
 * address (equal order_box_key), live, not held, paid (matched or over), with
 * lines still to pack in our box. Shaped like a Fulfillment queue row, so the
 * Ship dialog can show and pack them. Advisory: create_shipment_draft /
 * create_manual_shipment re-prove every one under its 42001 key, and the
 * purchase claim again before the money POST. Empty for an order that never
 * shares a box (base44, pasted, manual).
 */
function listShipBoxOrders() {
  return action('listShipBoxOrders', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH me AS (
        SELECT o.id, order_box_key(o) AS k
        FROM orders o
        WHERE o.id = {{params.order_id}}::bigint
          AND o.group_buy_id = {{params.group_buy_id}}::bigint
      ), peer AS (
        SELECT o.*
        FROM me
        JOIN orders o
          ON o.group_buy_id = {{params.group_buy_id}}::bigint
         AND o.id <> me.id
         AND order_box_key(o) = me.k
        WHERE o.status NOT IN ('cancelled', 'refunded')
          AND NOT o.hold_shipping
      )
      SELECT o.id, o.order_number, o.external_id, c.display_name AS customer_name,
             o.contact_name, o.contact_email::text AS contact_email, o.contact_phone,
             o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code,
             o.hold_shipping, o.customer_note,
             o.shipping_insurance_usd, o.shipping_insurance_override_usd,
             COALESCE(sp.ship_speed, 'standard') AS ship_speed,
             COALESCE(sp.expedite_fee_usd, 0) AS expedite_fee_usd,
             rem.remaining_summary, rem.remaining_qty
      FROM peer o
      JOIN customers c ON c.id = o.customer_id
      JOIN v_order_reconciliation r ON r.order_id = o.id AND r.recon_status IN ('matched', 'over')
      -- what is still to pack in OUR box: not vendor-direct, not digital,
      -- not removed, effective quantity above what boxes and drafts hold
      JOIN LATERAL (
        SELECT string_agg(p.sku_code || ' (' || (COALESCE(oi.qty_override, oi.qty) - COALESCE(att.attributed, 0)) || ')', '; '
                          ORDER BY p.sku_code) AS remaining_summary,
               sum(COALESCE(oi.qty_override, oi.qty) - COALESCE(att.attributed, 0)) AS remaining_qty
        FROM order_items oi
        JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
        JOIN products p ON p.id = gbp.product_id
        LEFT JOIN LATERAL (
          SELECT sum(si.qty) AS attributed
          FROM shipment_items si
          JOIN shipments sh ON sh.id = si.shipment_id
          WHERE si.order_item_id = oi.id
            AND COALESCE(sh.refund_status, '') <> 'SUCCESS'
        ) att ON true
        WHERE oi.order_id = o.id
          AND NOT oi.direct_ship
          AND oi.removed_at IS NULL
          AND NOT p.digital
          AND COALESCE(oi.qty_override, oi.qty) - COALESCE(att.attributed, 0) > 0
      ) rem ON rem.remaining_qty > 0
      -- the label the member paid for (1790107100), read live like the queue
      LEFT JOIN LATERAL (
        SELECT so.ship_speed, so.expedite_fee_usd
        FROM storefront.orders so
        WHERE so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
      ) sp ON true
      ORDER BY o.order_number
    `,
  });
}

export default listShipBoxOrders;
