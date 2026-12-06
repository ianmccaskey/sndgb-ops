import { action } from '@uibakery/data';

/**
 * Everything audited about ONE order, oldest first: rows keyed on the
 * order itself and on its child rows (items, payments, overrides,
 * credits, refunds, write-offs, shipments, direct-ship transfers), plus
 * rows from any table whose new_data names this order_id — that second
 * leg is what keeps a deleted credit or an auto-cleared write-off in the
 * story after its own row is gone. A storefront order's own rows on
 * p2collective.app (placed — by the member or, 1790107300, by the Ops user
 * who placed it — lines changed, cancelled, the fee moved) come in through
 * the storefront order the number and campaign match; the member's typed
 * cancel reason never does. Campaign-pinned: an order number
 * outside the given campaign returns nothing, so a caller (the read-only
 * assistant included) cannot wander across campaigns. Read-only.
 */
function readAuditTrail() {
  return action('readAuditTrail', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH inp AS (
        SELECT NULLIF({{params.order_number}}::text, '') AS order_number,
               NULLIF({{params.group_buy_id}}::text, '')::bigint AS group_buy_id
      ),
      ord AS (
        SELECT o.id FROM orders o, inp
        WHERE o.order_number = inp.order_number AND o.group_buy_id = inp.group_buy_id
      ),
      scope AS (
        SELECT 'orders'::text AS t, id::text AS pk FROM ord
        UNION ALL SELECT 'order_items', oi.id::text FROM order_items oi JOIN ord ON ord.id = oi.order_id
        UNION ALL SELECT 'payments', p.id::text FROM payments p JOIN ord ON ord.id = p.order_id
        UNION ALL SELECT 'payment_overrides', po.id::text FROM payment_overrides po JOIN ord ON ord.id = po.order_id
        UNION ALL SELECT 'order_credits', c.id::text FROM order_credits c JOIN ord ON ord.id = c.order_id
        UNION ALL SELECT 'order_refunds', r.id::text FROM order_refunds r JOIN ord ON ord.id = r.order_id
        UNION ALL SELECT 'order_writeoffs', w.id::text FROM order_writeoffs w JOIN ord ON ord.id = w.order_id
        -- every box the order is in, shared ones too (1790109100)
        UNION ALL SELECT 'shipments', so.shipment_id::text FROM shipment_orders so JOIN ord ON ord.id = so.order_id
        UNION ALL SELECT 'transfers', t.id::text
          FROM transfers t JOIN order_items oi ON oi.id = t.direct_order_item_id JOIN ord ON ord.id = oi.order_id
        UNION ALL SELECT 'storefront.orders', so.id::text
          FROM storefront.orders so, inp
          WHERE so.order_number = inp.order_number AND so.group_buy_id = inp.group_buy_id
            AND EXISTS (SELECT 1 FROM ord)
      )
      -- raw upstream snapshots and shipment destinations carry member
      -- contact data; the trail never needs them (the consumer redacts
      -- nested keys too, this is the first net)
      -- (a storefront row's actor is the member's account id, shown as "member",
      -- or the name of the Ops user who placed or cancelled it; its free-text
      -- reason is the member's and stays out)
      SELECT a.id, a.at, a.table_name, a.row_pk, a.action,
             CASE WHEN a.table_name = 'storefront.orders' AND a.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN 'member' ELSE a.actor END AS actor,
             a.old_data - 'raw_import' - 'destination' - 'parcel' - 'from_label' - 'address_to' - 'address_from'
               - CASE WHEN a.table_name = 'storefront.orders' THEN 'reason' ELSE '' END AS old_data,
             a.new_data - 'raw_import' - 'destination' - 'parcel' - 'from_label' - 'address_to' - 'address_from'
               - CASE WHEN a.table_name = 'storefront.orders' THEN 'reason' ELSE '' END AS new_data
      FROM audit_log a
      WHERE EXISTS (SELECT 1 FROM scope s WHERE s.t = a.table_name AND s.pk = a.row_pk)
         OR (a.new_data ? 'order_id' AND (a.new_data->>'order_id') = (SELECT id::text FROM ord))
      ORDER BY a.at, a.id
      LIMIT 500
    `,
  });
}

export default readAuditTrail;
