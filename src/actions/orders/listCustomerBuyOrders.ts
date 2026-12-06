import { action } from '@uibakery/data';

/**
 * Everything one customer ordered in one campaign, across all their orders
 * (Ian 2026-12-06: "I would also like to be able to see everything someone
 * ordered all at once even if it was in separate payments/orders"). Given
 * one order, every order of the same customer (orders.customer_id) in its
 * campaign, cancelled ones included and marked, oldest first: its number,
 * status, money (v_order_reconciliation), where it ships, whether that is
 * this order's name and address (order_ship_to_key) and whether it may share
 * this order's box (order_box_key, 1790109100), and its lines with
 * the effective quantity and what finalized boxes shipped of each.
 * src/lib/customerBuy.ts adds them up. Its own load on the order sheet,
 * never part of getOrder (whose row feeds the assistant).
 */
function listCustomerBuyOrders() {
  return action('listCustomerBuyOrders', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH me AS (
        SELECT o.id, o.customer_id, o.group_buy_id, order_box_key(o) AS k, order_ship_to_key(o) AS addr
        FROM orders o
        WHERE o.id = {{params.order_id}}::bigint
      )
      SELECT o.id, o.order_number, o.status::text AS status, o.placed_at,
             (o.id = me.id) AS is_this,
             (me.k IS NOT NULL AND order_box_key(o) = me.k) AS same_box,
             (order_ship_to_key(o) = me.addr) AS same_address,
             concat_ws(', ', NULLIF(o.address_line1, ''), NULLIF(o.city, ''), NULLIF(o.state_code, '')) AS ships_to,
             o.hold_shipping,
             COALESCE(r.recon_status, 'awaiting') AS recon_status,
             COALESCE(r.due_usd, 0) AS due_usd,
             COALESCE(r.effective_received_usd, 0) AS received_usd,
             COALESCE(r.pending_payment_count, 0) AS pending_payment_count,
             COALESCE(l.lines, '[]'::jsonb) AS lines
      FROM me
      JOIN orders o ON o.customer_id = me.customer_id AND o.group_buy_id = me.group_buy_id
      LEFT JOIN v_order_reconciliation r ON r.order_id = o.id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
                 'product_id', p.id,
                 'sku', p.sku_code,
                 'name', p.name,
                 'qty', COALESCE(oi.qty_override, oi.qty),
                 'shipped', LEAST(COALESCE(sh.shipped, 0), COALESCE(oi.qty_override, oi.qty)),
                 'direct', oi.direct_ship,
                 'direct_fulfilled', oi.direct_fulfilled_at IS NOT NULL,
                 'digital', p.digital) ORDER BY p.sku_code) AS lines
        FROM order_items oi
        JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
        JOIN products p ON p.id = gbp.product_id
        LEFT JOIN LATERAL (
          SELECT sum(si.qty) AS shipped
          FROM shipment_items si
          JOIN shipments s ON s.id = si.shipment_id
          WHERE si.order_item_id = oi.id
            AND s.finalized_at IS NOT NULL
            AND s.cancelled_at IS NULL
            AND COALESCE(s.refund_status, '') <> 'SUCCESS'
        ) sh ON true
        WHERE oi.order_id = o.id AND oi.removed_at IS NULL
      ) l ON true
      ORDER BY o.placed_at NULLS LAST, o.order_number
    `,
  });
}

export default listCustomerBuyOrders;
