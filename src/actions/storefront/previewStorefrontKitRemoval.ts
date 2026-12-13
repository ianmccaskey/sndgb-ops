import { action } from '@uibakery/data';

/**
 * What taking kits off a p2collective.app order (by its Ops order id) would
 * do, for the order sheet's "Take kits off" dialog (1790110700): runs
 * storefront.order_kits_remove as a dry run and rolls it back, so it refuses
 * exactly what the removal would. `lines` is a JSON array of
 * {group_buy_product_id, qty} (kits to take OFF, half steps). One row:
 * `refusal` (the sentence, everything else NULL) or the plan: the lines with
 * names and what each was charged, `kits_value_usd` (what comes off the
 * order), `returned_usd` (what the member paid for those kits and gets back:
 * 0 when nothing was paid), `can_credit` (the order has an account to hold
 * credit) and `version`, the compare-and-set token removeStorefrontOrderKits
 * sends back. Writes nothing.
 */
function previewStorefrontKitRemoval() {
  return action('previewStorefrontKitRemoval', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.order_number, r.version, r.kits_value_usd, r.returned_usd, r.can_credit, r.lines, r.refusal
      FROM public.preview_storefront_kit_removal(
        NULLIF({{params.order_id}}::text, '')::bigint,
        {{params.lines}}::jsonb,
        {{params.actor}}::text
      ) r
    `,
  });
}

export default previewStorefrontKitRemoval;
