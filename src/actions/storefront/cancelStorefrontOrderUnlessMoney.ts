import { action } from '@uibakery/data';

/**
 * The auto-import pass's cancellation of a storefront order the storefront
 * cancelled (cancel_storefront_order_unless_money, 1790106200): one call
 * that takes the order's 42001 lock, re-reads its payments and cancels it
 * only when it holds none that is not rejected. One row back, `outcome`:
 * absent (no storefront copy here), held (not cancelled yet, holds money —
 * payments / statuses say what; a person decides, nothing was written),
 * held_cancelled (already cancelled here yet still holds such money — a
 * person decides), unchanged (already cancelled, no money), cancelled. The
 * Import button keeps syncOrderStatus.
 */
function cancelStorefrontOrderUnlessMoney() {
  return action('cancelStorefrontOrderUnlessMoney', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o_outcome AS outcome, o_payments AS payments, o_statuses AS statuses
      FROM cancel_storefront_order_unless_money(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        NULLIF(btrim({{params.order_number}}::text), '')
      )
    `,
  });
}

export default cancelStorefrontOrderUnlessMoney;
