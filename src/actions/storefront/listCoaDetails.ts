import { action } from '@uibakery/data';

/**
 * Members' COA purchases in a campaign, one row per live storefront order and
 * PRODUCT its COA is for, with what the member asked to be printed on it
 * (1790107200): the COA Reports page's list, grouped and filtered by product,
 * and the lab export. The product is the line the COA line names
 * (`coa_for_line_id`, 1790109000), the same link Ops draws COA lines under
 * their product by; a COA line with no product picked stands as its own group
 * (`product_unpicked`). An order whose COAs are for two products is two rows,
 * one under each: the lab prints a COA per product, each with the order's one
 * set of details. Live = not cancelled on the storefront; "holds a COA" is
 * storefront.order_has_coa, the rule the member's form follows. Details may
 * be missing (optional: that COA prints plain). The name and the product's
 * label are '#'-guarded (a digit-only one would come back a number;
 * lib/dbText.ts); paid = Ops reconciliation matched or over, read by number
 * and campaign.
 */
function listCoaDetails() {
  return action('listCoaDetails', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT so.id AS storefront_order_id, so.order_number, so.contact_name,
             (r.recon_status IN ('matched', 'over')) AS paid,
             x.product_key, '#' || x.product_label AS product_label, x.product_sku, x.product_unpicked, x.coa_lines,
             '#' || d.display_name AS display_name, d.contact, d.contact_kind, d.logo_key, d.updated_at
      FROM storefront.orders so
      JOIN LATERAL (
        SELECT CASE WHEN g.coa_for_line_id IS NULL THEN 'coa:' || g.id ELSE 'line:' || g.coa_for_line_id END AS product_key,
               CASE WHEN g.coa_for_line_id IS NULL THEN p.name
                    ELSE pp.name || COALESCE(' ' || NULLIF(btrim(pp.mass_label), ''), '') END AS product_label,
               COALESCE(pp.sku_code, p.sku_code) AS product_sku,
               (g.coa_for_line_id IS NULL) AS product_unpicked,
               string_agg(trim(to_char(oi.qty, 'FM999990.##')) || ' × ' || oi.product_name_snapshot, ', ' ORDER BY oi.id) AS coa_lines
          FROM storefront.order_items oi
          JOIN public.group_buy_products g ON g.id = oi.group_buy_product_id
          JOIN public.products p ON p.id = g.product_id
          LEFT JOIN public.group_buy_products par ON par.id = g.coa_for_line_id
          LEFT JOIN public.products pp ON pp.id = par.product_id
         WHERE oi.order_id = so.id AND oi.qty > 0 AND public.is_coa_sku(p.sku_code)
         GROUP BY 1, 2, 3, 4
      ) x ON true
      LEFT JOIN storefront.order_coa_details d ON d.order_id = so.id
      LEFT JOIN public.orders po
        ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
       AND COALESCE(po.raw_import->>'source', '') = 'storefront'
      LEFT JOIN public.v_order_reconciliation r ON r.order_id = po.id
      WHERE so.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
        AND so.status <> 'cancelled'
        AND storefront.order_has_coa(so.id)
      -- products as the Products card lists them (by SKU), an unpicked COA line after them
      ORDER BY x.product_unpicked, x.product_sku, x.product_key, so.order_number
    `,
  });
}

export default listCoaDetails;
