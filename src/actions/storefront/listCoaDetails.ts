import { action } from '@uibakery/data';

/**
 * Every live storefront order of a campaign that holds a COA line, with what
 * the member asked to be printed on it (1790107200): the COA Reports page's
 * list and the lab export. Live = not cancelled on the storefront; "holds a
 * COA" is storefront.order_has_coa, the rule the member's form follows.
 * Details may be missing (optional: that COA prints plain). The name is
 * '#'-guarded (a digit-only name would come back a number; lib/dbText.ts);
 * paid = Ops reconciliation matched or over, read by number and campaign.
 */
function listCoaDetails() {
  return action('listCoaDetails', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT so.id AS storefront_order_id, so.order_number, so.contact_name,
             (r.recon_status IN ('matched', 'over')) AS paid,
             (SELECT string_agg(trim(to_char(oi.qty, 'FM999990.##')) || ' × ' || oi.product_name_snapshot, ', ' ORDER BY oi.id)
                FROM storefront.order_items oi
                JOIN public.group_buy_products g ON g.id = oi.group_buy_product_id
                JOIN public.products p ON p.id = g.product_id
               WHERE oi.order_id = so.id AND oi.qty > 0 AND public.is_coa_sku(p.sku_code)) AS coa_lines,
             '#' || d.display_name AS display_name, d.contact, d.contact_kind, d.logo_key, d.updated_at
      FROM storefront.orders so
      LEFT JOIN storefront.order_coa_details d ON d.order_id = so.id
      LEFT JOIN public.orders po
        ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
       AND COALESCE(po.raw_import->>'source', '') = 'storefront'
      LEFT JOIN public.v_order_reconciliation r ON r.order_id = po.id
      WHERE so.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
        AND so.status <> 'cancelled'
        AND storefront.order_has_coa(so.id)
      ORDER BY so.order_number
    `,
  });
}

export default listCoaDetails;
