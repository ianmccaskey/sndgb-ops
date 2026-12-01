import { action } from '@uibakery/data';

/**
 * The auto-import pass's look (storefront_import_due, 1790106200): every
 * campaign set up on the storefront, with how many of its orders are there
 * and how many are DUE — changed since they last imported clean, or live
 * with no copy here. Stamps each campaign's looked_at, so Campaign Setup can
 * say when the pass (the server's, or an open Ops tab's) last compared it
 * with the storefront. The pass runs
 * the import only for a campaign with something due.
 */
function listStorefrontImportDue() {
  return action('listStorefrontImportDue', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o_group_buy_id AS group_buy_id, o_orders AS orders, o_due AS due
      FROM storefront_import_due()
    `,
  });
}

export default listStorefrontImportDue;
