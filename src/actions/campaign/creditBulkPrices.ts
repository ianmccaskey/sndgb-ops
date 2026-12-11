import { action } from '@uibakery/data';

/**
 * Give every order on the bulk price credit list (`listBulkPriceCredits`) what
 * it is owed, as the member's account credit (1790110600,
 * `public.credit_bulk_prices`): `expected_list` is the list's digest as the
 * operator saw it and `expected_usd` its total; any other list refuses with a
 * plain sentence, so a stale screen or a second click moves nothing. Takes the
 * campaign's placement lock first; each
 * credit is emailed like any the team gives and audited
 * (`bulk_price_credited`).
 */
function creditBulkPrices() {
  return action('creditBulkPrices', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT orders_credited, credited_usd::text AS credited_usd
      FROM public.credit_bulk_prices({{params.group_buy_id}}::bigint, {{params.expected_usd}}::text, {{params.expected_list}}::text, {{params.actor}}::text)
    `,
  });
}

export default creditBulkPrices;
