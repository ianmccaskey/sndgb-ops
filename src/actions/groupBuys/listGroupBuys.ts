import { action } from '@uibakery/data';

function listGroupBuys() {
  return action('listGroupBuys', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT gb.id, gb.external_id, gb.name, gb.status, gb.starts_on, gb.ends_on,
             gb.admin_fee_usd, gb.shipping_fee_usd, gb.shipping_tiers::text AS shipping_tiers_json,
             -- faster UPS labels a member may pay for (1790107100); NULL = not offered
             gb.ups_second_day_air_usd, gb.ups_next_day_air_usd,
             -- direct ship as one choice per order, for orders of more than this many physical kits (1790107700); NULL = per line
             gb.direct_ship_over_kits,
             -- per line, only for more than this many kits of the product (1790109700); NULL = any quantity
             gb.direct_ship_line_over_kits,
             gb.cash_processor_fee_pct,
             gb.reconcile_tolerance_usd, gb.notes, gb.created_at,
             -- storefront (p2collective.app) publishing state; NULL = never set up
             cs.code AS storefront_code, cs.published AS storefront_published
      FROM group_buys gb
      LEFT JOIN storefront.campaign_settings cs ON cs.group_buy_id = gb.id
      ORDER BY gb.created_at DESC
    `,
  });
}

export default listGroupBuys;
