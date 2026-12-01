import { action } from '@uibakery/data';

/**
 * Every storefront order for a campaign (the P² Collective app writes
 * storefront.orders; this app imports them through the same ParsedOrder →
 * importUpsertOrder pipeline base44 orders use). One row per order with its
 * lines (SKU resolved through group_buy_products → products) and EVERY
 * payment claim with its state, as JSON. Cancelled orders are included so
 * the import can apply the cancellation locally.
 *
 * The row comes from v_storefront_import_rows (1790106200), the one read
 * the Import button and the auto-import pass share: it adds source_digest
 * (the row as it stands), imported_digest (the row as last imported clean)
 * and import_due (the two differ, a live order has no copy here, or a
 * cancelled order's copy here is not cancelled). The
 * mapper ignores the three; the shared import records source_digest for the
 * rows that imported clean, and the pass imports only rows still due.
 */
function listStorefrontOrders() {
  return action('listStorefrontOrders', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT v.*
      FROM v_storefront_import_rows v
      WHERE v.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
      ORDER BY v.placed_at, v.id
    `,
  });
}

export default listStorefrontOrders;
