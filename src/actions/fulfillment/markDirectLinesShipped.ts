import { action } from '@uibakery/data';

/**
 * One vendor's direct-ship package (1790110800): stamps every named
 * outstanding vendor-direct line as vendor shipped with ONE carrier +
 * tracking (both optional; tracking needs a carrier), across a member's
 * orders to one name and address (one order_box_key) — the Direct ship
 * tab's grouped row. Thin wrapper over mark_direct_lines_shipped(), which
 * takes 42001 on every order ascending and refuses the WHOLE call with a
 * plain sentence when any line is no longer an outstanding direct line of a
 * live order, its quantity or its order's ship-to is not what the operator
 * confirmed, or the orders are not one member's to one address; audited per
 * order. lines: JSON [{id, qty, ship_to}] as getPackableItems read them
 * (order_item_id, effective_qty, ship_to_digest). Returns one row per order.
 */
function markDirectLinesShipped() {
  return action('markDirectLinesShipped', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o_order_id AS order_id, o_order_number AS order_number, o_item_ids AS item_ids
      FROM public.mark_direct_lines_shipped(
        NULLIF({{params.lines}}::text, '')::jsonb,
        {{params.vendor_carrier}}::text,
        {{params.vendor_tracking}}::text,
        {{params.actor}}::text)
    `,
  });
}

export default markDirectLinesShipped;
