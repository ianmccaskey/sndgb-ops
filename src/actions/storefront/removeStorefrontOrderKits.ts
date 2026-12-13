import { action } from '@uibakery/data';

/**
 * Take kits off a p2collective.app order (by its Ops order id) through
 * public.remove_storefront_order_kits → storefront.order_kits_remove
 * (1790110700), the one writer of it: the storefront order's lines and Ops'
 * copy change together, the total comes down by exactly what those kits
 * were charged (shipping, the organizer fee and the other kits stay), and
 * what the member paid for them comes back as `return_as` = 'credit' (their
 * p2collective.app account credit, recorded here) or 'refund' (the order is
 * left overpaid by that amount; the sheet's refund form records the refund
 * itself through addOrderRefund). Nothing paid: nothing comes back and
 * `return_as` is ignored.
 *
 * Compare-and-set: `expected_version` and `expected_return_usd` are what
 * previewStorefrontKitRemoval showed; either moving refuses, so a double
 * click or a retry after a lost answer never takes kits off or credits twice.
 * Locks 42001 (each payment's Ops order) → 42010 (the campaign) → the rows →
 * the import lease (refused while an import runs) → 42080 for a credit.
 * Refused with a plain sentence the sheet shows (see the preview); audited
 * 'storefront_kits_removed' on the Ops order with the reason.
 */
function removeStorefrontOrderKits() {
  return action('removeStorefrontOrderKits', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.order_number, r.kits_value_usd, r.returned_usd, r.returned_as, r.removal_id
      FROM public.remove_storefront_order_kits(
        NULLIF({{params.order_id}}::text, '')::bigint,
        {{params.lines}}::jsonb,
        NULLIF({{params.return_as}}::text, ''),
        {{params.expected_version}}::text,
        NULLIF({{params.expected_return_usd}}::text, '')::numeric,
        {{params.reason}}::text,
        {{params.actor}}::text
      ) r
    `,
  });
}

export default removeStorefrontOrderKits;
