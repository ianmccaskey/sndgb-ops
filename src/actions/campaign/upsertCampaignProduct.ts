import { action } from '@uibakery/data';

/**
 * The update path refuses a VENDOR change once product-attributed vendor
 * payments exist for the line: per-product kit payments are summed by
 * group_buy_product_id, so silently moving the product to another vendor
 * would count old-vendor payments as the new vendor's progress (and eat its
 * kit allowance). Zero rows = refused; delete/reassign the payments first.
 *
 * `description` is what members read under the line on p2collective.app
 * (1790108800): plain text, blank stored as NULL, at most 1,000 characters
 * (CHECK `group_buy_products_description_shape`). The form always sends the
 * line's current text, so a save never drops it.
 *
 * `coa_for_line_id` (1790109000) is the line a COA line is for; blank for
 * every other line. A COA line sent blank gets the line its SKU names when
 * exactly one line here sells it, and is refused otherwise; the trigger
 * `group_buy_products_coa_for` holds every rule and raises a plain sentence
 * (HINT `field:coa_for_line_id`).
 *
 * `vendor_ships_direct` (1790109700): 'true' / 'false' from the line form's
 * "Vendor ships direct"; blank keeps what the line holds (a new line starts
 * unticked). A COA report is refused by trigger
 * `group_buy_products_vendor_ships_direct`.
 *
 * `bulk_min_kits` / `bulk_price_usd` (1790110600): the line's bulk price, both
 * blank for none. The form always sends what the line holds, so a save never
 * drops it. The trigger `group_buy_products_bulk_price` refuses a half pair, a
 * price at or over the line's own, and any change once an order was priced or
 * credited with it, each with a plain sentence (HINT `field:bulk_*`).
 */
function upsertCampaignProduct() {
  return action('upsertCampaignProduct', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      INSERT INTO group_buy_products
        (group_buy_id, product_id, vendor_id, unit_cost_usd, margin_usd, target_moq,
         testing_cost_usd, freight_usd, qty_cap, cost_tier_qty, cost_tier_price,
         direct_freight_usd, direct_box_kits, split_fee_usd, description, coa_for_line_id, vendor_ships_direct,
         bulk_min_kits, bulk_price_usd)
      VALUES (
        {{params.group_buy_id}}::bigint,
        {{params.product_id}}::bigint,
        {{params.vendor_id}}::bigint,
        {{params.unit_cost_usd}}::numeric,
        {{params.margin_usd}}::numeric,
        {{params.target_moq}}::int,
        {{params.testing_cost_usd}}::numeric,
        {{params.freight_usd}}::numeric,
        NULLIF({{params.qty_cap}}::text, '')::int,
        NULLIF({{params.cost_tier_qty}}::text, '')::int,
        NULLIF({{params.cost_tier_price}}::text, '')::numeric,
        COALESCE(NULLIF({{params.direct_freight_usd}}::text, '')::numeric, 0),
        COALESCE(NULLIF({{params.direct_box_kits}}::text, '')::int, 30),
        COALESCE(NULLIF({{params.split_fee_usd}}::text, '')::numeric, 0),
        NULLIF(btrim({{params.description}}::text, ' ' || chr(9) || chr(10) || chr(13)), ''),
        NULLIF({{params.coa_for_line_id}}::text, '')::bigint,
        COALESCE(NULLIF({{params.vendor_ships_direct}}::text, '')::boolean, false),
        NULLIF({{params.bulk_min_kits}}::text, '')::int,
        NULLIF({{params.bulk_price_usd}}::text, '')::numeric
      )
      ON CONFLICT (group_buy_id, product_id) DO UPDATE SET
        vendor_id = EXCLUDED.vendor_id,
        unit_cost_usd = EXCLUDED.unit_cost_usd,
        margin_usd = EXCLUDED.margin_usd,
        target_moq = EXCLUDED.target_moq,
        testing_cost_usd = EXCLUDED.testing_cost_usd,
        freight_usd = EXCLUDED.freight_usd,
        qty_cap = EXCLUDED.qty_cap,
        cost_tier_qty = EXCLUDED.cost_tier_qty,
        cost_tier_price = EXCLUDED.cost_tier_price,
        direct_freight_usd = EXCLUDED.direct_freight_usd,
        direct_box_kits = EXCLUDED.direct_box_kits,
        split_fee_usd = EXCLUDED.split_fee_usd,
        description = EXCLUDED.description,
        coa_for_line_id = EXCLUDED.coa_for_line_id,
        vendor_ships_direct = COALESCE(NULLIF({{params.vendor_ships_direct}}::text, '')::boolean, group_buy_products.vendor_ships_direct),
        bulk_min_kits = EXCLUDED.bulk_min_kits,
        bulk_price_usd = EXCLUDED.bulk_price_usd
      WHERE (group_buy_products.vendor_id = EXCLUDED.vendor_id
         OR NOT EXISTS (
           SELECT 1 FROM vendor_payments vp
           WHERE vp.group_buy_product_id = group_buy_products.id
         ))
        -- a line with AT-COST adjustments must stay flat-cost: the P&L
        -- margin waiver assumes qty x unit_cost, and switching to tiered
        -- pricing would silently break the sale's neutrality. Stock-plan
        -- lines pin flat-cost too — ANY line, committed or not: an
        -- uncommitted line's commit prices a real vendor payment as
        -- kits x (unit_cost + freight), and a COMMITTED line must stay
        -- recommittable if its payment is ever deleted (deleteVendorPayment
        -- un-stamps it). The pin releases only when the plan line itself
        -- is removed.
        AND (EXCLUDED.cost_tier_qty IS NULL OR (
           NOT EXISTS (
             SELECT 1 FROM admin_adjustments a
             WHERE a.group_buy_product_id = group_buy_products.id
               AND a.pricing = 'cost'
           )
           AND NOT EXISTS (
             SELECT 1 FROM stock_plan_items spi
             WHERE spi.group_buy_product_id = group_buy_products.id
           )
         ))
      RETURNING id
    `,
  });
}

export default upsertCampaignProduct;
