import { action } from '@uibakery/data';

/**
 * Correct the recipient, phone and address of a p2collective.app group-buy
 * order (by its Ops order id) through public.correct_storefront_ship_to
 * (1790109300): the member can no longer change it once a payment is in,
 * and Ops' copy alone would be overwritten by the next import, so the
 * storefront order itself is written, and Ops' copy with it.
 *
 * Locks 42001 (the order), then 42010 (the campaign, as the storefront's own
 * edits), then the storefront order and Ops' copy, then the buy's import
 * lease row. Refused, with a plain sentence the sheet shows: an import of the
 * buy in flight (it could write the old ship-to back), a ship-to that changed since the form loaded it
 * (`expected_version` from getStorefrontShipTo), an order with a box, a
 * direct-ship transfer or a line shipped direct, one part of an order paid
 * in parts, a cancelled order, a move into or out of Alaska, Hawaii or a US
 * territory (that re-prices the order), a field the storefront's own form
 * would refuse, or no reason. Writes nothing when nothing differs
 * (changed = false); otherwise audited 'storefront_ship_to_corrected' with
 * the reason and which fields changed, never the address.
 */
function correctStorefrontShipTo() {
  return action('correctStorefrontShipTo', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.ship_to_order AS order_number, r.ship_to_changed AS changed
      FROM public.correct_storefront_ship_to(
        NULLIF({{params.order_id}}::text, '')::bigint,
        {{params.expected_version}}::text,
        {{params.name}}::text,
        {{params.phone}}::text,
        {{params.street1}}::text,
        {{params.street2}}::text,
        {{params.city}}::text,
        {{params.state}}::text,
        {{params.zip}}::text,
        {{params.reason}}::text,
        {{params.actor}}::text
      ) r
    `,
  });
}

export default correctStorefrontShipTo;
