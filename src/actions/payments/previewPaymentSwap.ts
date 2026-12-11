import { action } from '@uibakery/data';

/**
 * What counting a swap on a native-coin payment would do to its order, for
 * the order sheet to show before the operator confirms (1790110300,
 * public.payment_swap_preview). `count_usd` is the customer's share of the
 * stablecoins the swap kept (payment_swap_share, the one rule), or NULL with
 * `refusal` saying why it counts nothing; `due_usd`, `received_after_usd`
 * and `status_after` are the order with it counted (NULL when the order is
 * cancelled); `override_usd` set means the override decides the order and
 * counting changes nothing. Reads only. `native_spent` is blank when the
 * chain showed none.
 */
function previewPaymentSwap() {
  return action('previewPaymentSwap', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT v.count_usd, v.native_counted, v.refusal, v.override_usd, v.due_usd, v.received_after_usd, v.status_after
      FROM public.payment_swap_preview(
        {{params.payment_id}}::bigint,
        {{params.tx_hash}}::text,
        NULLIF({{params.native_spent}}::text, '')::numeric,
        {{params.received_usd}}::numeric
      ) v
    `,
  });
}

export default previewPaymentSwap;
