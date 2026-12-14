import { action } from '@uibakery/data';

/**
 * One vendor's direct-ship package (1790110800): stamps every named
 * outstanding vendor-direct line as vendor shipped with ONE carrier +
 * tracking (both optional; tracking needs a carrier), across a member's
 * orders to one name and address (one order_box_key) — the Direct ship
 * tab's grouped row. Thin wrapper over mark_direct_lines_shipped(), which
 * takes 42001 on every order ascending, refuses the WHOLE call with a plain
 * sentence when any line is no longer an outstanding direct line of a live
 * order or the orders are not one member's to one address, and audits per
 * order. item_ids: CSV of order_items ids. Returns one row per order.
 */
function markDirectLinesShipped() {
  return action('markDirectLinesShipped', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o_order_id AS order_id, o_order_number AS order_number, o_item_ids AS item_ids
      FROM public.mark_direct_lines_shipped(
        string_to_array(NULLIF({{params.item_ids}}::text, ''), ',')::bigint[],
        {{params.vendor_carrier}}::text,
        {{params.vendor_tracking}}::text,
        {{params.actor}}::text)
    `,
  });
}

export default markDirectLinesShipped;
