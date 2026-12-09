import { action } from '@uibakery/data';

/**
 * Switch a p2collective.app order, with every payment of it to its address,
 * to direct ship from the vendor or back to shipping from us (1790109800):
 * public.set_storefront_direct_ship holds every rule (a payment in on each
 * part, no box here, nothing shipped direct yet, the campaign's size across
 * the group, a faster UPS label never left with no box, no import running)
 * and writes the storefront's lines and Ops' copy together, never money.
 * `direct` is 'true' or 'false'; `reason` optional. Returns the order numbers
 * and whether anything changed.
 */
function setStorefrontDirectShip() {
  return action('setStorefrontDirectShip', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT switched_orders, switched
      FROM public.set_storefront_direct_ship(
        NULLIF({{params.order_id}}::text, '')::bigint,
        NULLIF({{params.direct}}::text, '')::boolean,
        {{params.actor}}::text,
        NULLIF({{params.reason}}::text, ''))
    `,
  });
}

export default setStorefrontDirectShip;
