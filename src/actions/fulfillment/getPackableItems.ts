import { action } from '@uibakery/data';

/**
 * The shipping modal's per-line packing state for one order. remaining is
 * advisory for the UI — create_shipment_draft re-proves it row-locked, so
 * a stale modal can never over-attribute. Direct lines are included
 * (read-only in the modal) so the operator sees the whole order.
 *   effective  = COALESCE(qty_override, qty), 0 when removed
 *   attributed = SUM over non-voided shipments, drafts included
 *   shipped    = same over finalized rows only
 * order_ids (1790109100, optional CSV): the lines of several orders, for a
 * box that carries them all; unset = order_id alone. Each line says its
 * order. The Direct ship tab reads it the same way for a member's orders to
 * one address (1790110800), grouping their direct lines by vendor_code.
 */
function getPackableItems() {
  return action('getPackableItems', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT oi.id AS order_item_id, oi.order_id, o.order_number,
             p.id AS product_id, p.sku_code, p.name AS product_name,
             cpl.external_id AS product_external_id, p.unit_weight_oz, p.digital,
             oi.unit_price_usd,
             CASE WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty) ELSE 0 END AS effective_qty,
             COALESCE(att.attributed, 0) AS attributed_qty,
             COALESCE(att.shipped, 0) AS shipped_qty,
             GREATEST(CASE WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty) ELSE 0 END
                      - COALESCE(att.attributed, 0), 0) AS remaining_qty,
             oi.direct_ship, oi.direct_fulfilled_at, oi.removed_at,
             -- who ships a direct line: one vendor package each (1790110800),
             -- and where its order goes as the Vendor shipped dialog shows it;
             -- the package write refuses when the digest moved since
             COALESCE(v.code, '') AS vendor_code,
             'st' || md5(public.order_ship_to_key(o)) AS ship_to_digest,
             o.contact_name AS ship_to_name, o.address_line1 AS ship_to_line1, o.address_line2 AS ship_to_line2,
             o.city AS ship_to_city, o.state_code AS ship_to_state, '#' || COALESCE(o.postal_code, '') AS ship_to_zip
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
      JOIN products p ON p.id = gbp.product_id
      LEFT JOIN vendors v ON v.id = gbp.vendor_id
      -- the ordering-app product id IN THIS ORDER'S CAMPAIGN (1790101900):
      -- the shipment push stamps shipped_date on upstream items by it
      LEFT JOIN campaign_product_links cpl
        ON cpl.group_buy_id = gbp.group_buy_id AND cpl.product_id = p.id
      LEFT JOIN LATERAL (
        SELECT COALESCE(sum(si.qty), 0) AS attributed,
               COALESCE(sum(si.qty) FILTER (WHERE sh.finalized_at IS NOT NULL), 0) AS shipped
        FROM shipment_items si
        JOIN shipments sh ON sh.id = si.shipment_id
        WHERE si.order_item_id = oi.id
          AND COALESCE(sh.refund_status, '') <> 'SUCCESS'
      ) att ON true
      WHERE oi.order_id = ANY (COALESCE(string_to_array(NULLIF({{params.order_ids}}::text, ''), ',')::bigint[],
                                        ARRAY[{{params.order_id}}::bigint]))
        AND oi.removed_at IS NULL
      ORDER BY o.order_number, p.sku_code
    `,
  });
}

export default getPackableItems;
