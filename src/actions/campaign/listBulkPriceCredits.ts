import { action } from '@uibakery/data';

/**
 * Orders of the buy whose kits are owed bulk price credit that was never given
 * (1790110600): kits paid for at the line's price before the order, with its
 * add-ons, reached the bulk minimum, or before the bulk price existed. One row
 * per order and line, from `public.bulk_price_credits_due` (the one rule,
 * `storefront.bulk_credit_owed`). A payment written on p2collective.app settles
 * its own order, so this lists only orders nothing new was written for.
 * `list_digest` (the same on every row) is the list as one value: crediting
 * sends it back and is refused if the list is any other now.
 */
function listBulkPriceCredits() {
  return action('listBulkPriceCredits', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT d.lead_order_number, d.member_name, d.member_handle, d.orders, d.product,
             d.kits::text AS kits, d.bulk_min_kits, d.bulk_price_usd::text AS bulk_price_usd,
             d.owed_usd::text AS owed_usd, d.credited_usd::text AS credited_usd, d.due_usd::text AS due_usd,
             g.list_digest
      FROM public.bulk_price_credits_due({{params.group_buy_id}}::bigint) d
      CROSS JOIN (SELECT public.bulk_price_credits_digest({{params.group_buy_id}}::bigint) AS list_digest) g
    `,
  });
}

export default listBulkPriceCredits;
