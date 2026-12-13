import { action } from '@uibakery/data';

/**
 * Kits the organizers took off a p2collective.app order (by its Ops order
 * id), newest first (1790110700): the lines with names and what each was
 * charged, what came off the order, what came back and how ('credit',
 * 'refund', 'none'), the reason and the Ops user. Its own load on the order
 * sheet, never in getOrder, whose row feeds the assistant. Read-only.
 */
function listStorefrontKitRemovals() {
  return action('listStorefrontKitRemovals', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT k.id, k.lines, k.kits_value_usd, k.returned_usd, k.returned_as, k.reason, k.actor, k.created_at
      FROM storefront.order_kit_removals k
      WHERE k.ops_order_id = NULLIF({{params.order_id}}::text, '')::bigint
      ORDER BY k.created_at DESC, k.id DESC
    `,
  });
}

export default listStorefrontKitRemovals;
