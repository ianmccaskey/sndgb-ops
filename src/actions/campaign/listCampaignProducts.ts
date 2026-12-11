import { action } from '@uibakery/data';

function listCampaignProducts() {
  return action('listCampaignProducts', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT vpp.group_buy_product_id, vpp.group_buy_id, vpp.sku_code, vpp.product_name, vpp.mass_label,
             vpp.vendor_code, vpp.unit_cost_usd, vpp.margin_usd, vpp.gb_price_usd, vpp.target_moq,
             vpp.demand_qty, vpp.adjustment_qty, vpp.final_count, vpp.moq_met, vpp.vendor_order_value_usd,
             vpp.testing_cost_usd, vpp.freight_usd, vpp.testing_per_unit_usd, vpp.freight_per_unit_usd,
             vpp.net_profit_per_unit_usd, vpp.total_product_profit_usd,
             vpp.owed_to_vendor_usd, vpp.expected_revenue_usd, vpp.ordered_from_vendor_at, vpp.status,
             vpp.vendor_in_house,
             gbp.qty_cap, gbp.cost_tier_qty, gbp.cost_tier_price,
             gbp.direct_freight_usd, gbp.direct_box_kits, gbp.split_fee_usd,
             -- the vendor ships this line straight to the member: members may choose direct ship on it (1790109700)
             gbp.vendor_ships_direct,
             -- what members read under the line on p2collective.app (1790108800)
             gbp.description,
             -- a COA report: never counts toward a whole-order direct-ship size (1790107700)
             p.digital,
             -- a COA line and the line it is for (1790109000): each COA
             -- comes right after its product, drawn under it (lib/coaLines.ts)
             public.is_coa_sku(p.sku_code) AS is_coa,
             gbp.coa_for_line_id, pp.sku_code AS coa_for_sku,
             -- the line's bulk price (1790110600): an order with its add-ons at or over the minimum pays it for every kit
             gbp.bulk_min_kits, gbp.bulk_price_usd
      FROM v_product_profit vpp
      JOIN group_buy_products gbp ON gbp.id = vpp.group_buy_product_id
      JOIN products p ON p.id = gbp.product_id
      LEFT JOIN group_buy_products par ON par.id = gbp.coa_for_line_id
      LEFT JOIN products pp ON pp.id = par.product_id
      WHERE vpp.group_buy_id = {{params.group_buy_id}}::bigint
      -- a COA line with no product picked yet comes after the products
      ORDER BY public.is_coa_sku(p.sku_code) AND gbp.coa_for_line_id IS NULL,
               COALESCE(pp.sku_code, vpp.sku_code), gbp.coa_for_line_id IS NOT NULL, vpp.sku_code
    `,
  });
}

export default listCampaignProducts;
