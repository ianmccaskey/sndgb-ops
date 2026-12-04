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
        cash_processor_fee_pct = {{params.cash_processor_fee_pct}}::numeric,
        reconcile_tolerance_usd = {{params.reconcile_tolerance_usd}}::numeric,
        notes = NULLIF({{params.notes}}::text, '')
      FROM lck
      WHERE id = {{params.id}}::bigint
        -- compare-and-set on the shipping steps (1790106900): a tab that loaded other steps
        -- than are stored saves nothing (no row), instead of putting its copy back over a newer save
        AND (NULLIF({{params.expected_shipping_tiers}}::text, '') IS NULL
             OR shipping_tiers = NULLIF({{params.expected_shipping_tiers}}::text, '')::jsonb)
      RETURNING group_buys.id
    `,
  });
}

export default updateGroupBuy;
