import { action } from '@uibakery/data';

/**
 * Removes the swap recorded on a payment (1790109400,
 * public.remove_payment_swap): the order's 42001 lock, then the row, audited
 * `payment_swap_removed` with what it said. No row returned = there was none.
 */
function removePaymentSwap() {
  return action('removePaymentSwap', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.payment_id
      FROM public.remove_payment_swap({{params.payment_id}}::bigint, {{params.actor}}::text) r
    `,
  });
}

export default removePaymentSwap;
