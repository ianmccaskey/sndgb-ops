import { action } from '@uibakery/data';

function updateGroupBuy() {
  return action('updateGroupBuy', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH lck AS (
        -- the storefront's campaign lock (42010, the campaign id; p2collective-app lib/orders/place.ts):
        -- a placement or edit in flight finishes with the fees and shipping steps it read before
        -- these change, and the next one reads the new ones (1790106900)
        SELECT pg_advisory_xact_lock(42010, ({{params.id}})::int) AS locked
      )
      UPDATE group_buys SET
        name = {{params.name}}::text,
        status = {{params.status}}::group_buy_status,
        starts_on = NULLIF({{params.starts_on}}::text, '')::date,
        ends_on = NULLIF({{params.ends_on}}::text, '')::date,
        admin_fee_usd = {{params.admin_fee_usd}}::numeric,
        shipping_fee_usd = {{params.shipping_fee_usd}}::numeric,
        -- the steps above the shipping fee (1790106900); a blank keeps what is stored
        shipping_tiers = COALESCE(NULLIF({{params.shipping_tiers}}::text, '')::jsonb, shipping_tiers),
        -- what each faster UPS label costs a member (1790107100): a blank keeps
        -- what is stored, 'off' stops offering it, a number is the new price
        -- (the nested NULLIFs keep 'off' from ever reaching a numeric cast, even
        -- when the planner folds the branch with the bound literal)
        ups_second_day_air_usd = CASE WHEN COALESCE({{params.ups_second_day_air_usd}}::text, '') = '' THEN ups_second_day_air_usd
          ELSE NULLIF(NULLIF({{params.ups_second_day_air_usd}}::text, 'off'), '')::numeric END,
        ups_next_day_air_usd = CASE WHEN COALESCE({{params.ups_next_day_air_usd}}::text, '') = '' THEN ups_next_day_air_usd
          ELSE NULLIF(NULLIF({{params.ups_next_day_air_usd}}::text, 'off'), '')::numeric END,
        -- direct ship as one choice per order (1790107700): a blank keeps what is stored, 'off' makes
        -- it a choice per line again, a whole number is the kits an order must be MORE than
        direct_ship_over_kits = CASE WHEN COALESCE({{params.direct_ship_over_kits}}::text, '') = '' THEN direct_ship_over_kits
          ELSE NULLIF(NULLIF({{params.direct_ship_over_kits}}::text, 'off'), '')::integer END,
        -- direct ship per line only over a product size (1790109700): the same blank / 'off' / number;
        -- never set with the whole-order size (CHECK group_buys_direct_ship_one_size)
        direct_ship_line_over_kits = CASE WHEN COALESCE({{params.direct_ship_line_over_kits}}::text, '') = '' THEN direct_ship_line_over_kits
          ELSE NULLIF(NULLIF({{params.direct_ship_line_over_kits}}::text, 'off'), '')::integer END,
        cash_processor_fee_pct = {{params.cash_processor_fee_pct}}::numeric,
        reconcile_tolerance_usd = {{params.reconcile_tolerance_usd}}::numeric,
        notes = NULLIF({{params.notes}}::text, '')
      FROM lck
      WHERE id = {{params.id}}::bigint
        -- compare-and-set on the shipping steps (1790106900): a tab that loaded other steps
        -- than are stored saves nothing (no row), instead of putting its copy back over a newer save
        AND (NULLIF({{params.expected_shipping_tiers}}::text, '') IS NULL
             OR shipping_tiers = NULLIF({{params.expected_shipping_tiers}}::text, '')::jsonb)
        -- the same for the direct-ship size (1790107700): 'off' = the tab loaded none, '' = not checked (base44)
        AND (NULLIF({{params.expected_direct_ship_over_kits}}::text, '') IS NULL
             OR COALESCE(direct_ship_over_kits::text, 'off') = NULLIF({{params.expected_direct_ship_over_kits}}::text, ''))
        -- and for the product size (1790109700)
        AND (NULLIF({{params.expected_direct_ship_line_over_kits}}::text, '') IS NULL
             OR COALESCE(direct_ship_line_over_kits::text, 'off') = NULLIF({{params.expected_direct_ship_line_over_kits}}::text, ''))
      RETURNING group_buys.id
    `,
  });
}

export default updateGroupBuy;
