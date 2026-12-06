import { action } from '@uibakery/data';

function getOrderItems() {
  return action('getOrderItems', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT oi.id, oi.qty, oi.unit_price_usd, (oi.qty * oi.unit_price_usd) AS line_total_usd,
             oi.comp_qty, oi.comp_reason,
             (LEAST(oi.comp_qty, CASE WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty) ELSE 0 END) * oi.unit_price_usd) AS comp_value_usd,
             oi.direct_ship, oi.direct_ship_source, oi.direct_fulfilled_at, oi.item_source,
             oi.qty_override, oi.removed_at, oi.split_fee_usd,
             -- '#' guard on both tracking columns: a 22-digit USPS number
             -- is rounded by the JS transport unless it travels with a
             -- non-digit char; stripped at the row boundary (dbText)
             oi.direct_vendor_carrier, '#' || oi.direct_vendor_tracking AS direct_vendor_tracking,
             p.sku_code, p.name AS product_name, p.mass_label, cpl.external_id AS product_external_id,
             dt.carrier AS direct_carrier, '#' || dt.tracking_number AS direct_tracking_number,
             -- a COA line and the line it is for (1790109000): each COA
             -- comes right after its product, drawn under it when the order
             -- holds that product too (lib/coaLines.ts)
             oi.group_buy_product_id, gbp.coa_for_line_id, pp.sku_code AS coa_for_sku
      FROM order_items oi
      JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
      JOIN products p ON p.id = gbp.product_id
      LEFT JOIN group_buy_products par ON par.id = gbp.coa_for_line_id
      LEFT JOIN products pp ON pp.id = par.product_id
      -- the ordering-app product id IN THIS ORDER'S CAMPAIGN (1790101900):
      -- "Push changes" matches and adds upstream items by it
      LEFT JOIN campaign_product_links cpl
        ON cpl.group_buy_id = gbp.group_buy_id AND cpl.product_id = p.id
      -- the label that OWNS this line's current fulfillment — joined
      -- through order_items.direct_fulfilled_transfer_id, which only the
      -- successful stamp sets and the manual undo/mark clears. A
      -- stamp-refused finalize, a stamped-then-undone transfer, and a
      -- manual re-fulfill all leave the pointer NULL, so none of their
      -- labels can masquerade as the line's shipment. Refund-SUCCESS
      -- (label provably never used) hides the tracking too.
      LEFT JOIN transfers dt
        ON dt.id = oi.direct_fulfilled_transfer_id
       -- only a line that is STILL an active direct-ship line renders
       -- transfer tracking — a line reclassified back to local (or
       -- removed) must not read as vendor-label-handled
       AND oi.direct_ship AND oi.removed_at IS NULL
       AND COALESCE(dt.refund_status, '') <> 'SUCCESS'
      WHERE oi.order_id = {{params.order_id}}::bigint
      -- a COA line with no product picked yet comes after the products
      ORDER BY public.is_coa_sku(p.sku_code) AND gbp.coa_for_line_id IS NULL,
               COALESCE(pp.sku_code, p.sku_code), gbp.coa_for_line_id IS NOT NULL, p.sku_code, oi.id
    `,
  });
}

export default getOrderItems;
