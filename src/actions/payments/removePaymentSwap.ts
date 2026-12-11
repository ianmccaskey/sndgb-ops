import { action } from '@uibakery/data';

/**
 * Removes the swap recorded on a payment (1790109400,
 * public.remove_payment_swap): the order's 42001 lock, then the row, and the
 * payment goes back to what the chain check made of it when the swap counted
 * (1790110300), audited `payment_swap_removed` with what it said.
 * `counted_usd` is what the sheet showed it counting (blank when shown only):
 * the function refuses if that changed since. No row returned = there was none.
 */
function removePaymentSwap() {
  return action('removePaymentSwap', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.payment_id
      FROM public.remove_payment_swap({{params.payment_id}}::bigint, {{params.actor}}::text, NULLIF({{params.counted_usd}}::text, '')::numeric) r
    `,
  });
}

export default removePaymentSwap;
