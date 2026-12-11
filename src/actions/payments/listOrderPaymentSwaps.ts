import { action } from '@uibakery/data';

/**
 * The swaps recorded on an order's payments (1790109400, public.payment_swaps),
 * for the order sheet: each payment's swap transaction, the wallet it was
 * read against, the native coin it spent and the stablecoins the wallet
 * kept. `also_orders`: other orders whose payments the same swap converted;
 * `shared_native`: what every payment the swap converts brought in, in the
 * native coin, to set against what it spent; `standing_payment`: an order
 * where the swap's hash also stands as a payment (added or re-opened after
 * the swap was recorded, which no lock between two orders prevents), for the
 * operator to reject there. `sent_tx_hash`: our own transaction that sent the
 * ETH into a relayed swap (1790110100), NULL for a swap made in one.
 * `counted_usd`: what the swap counts as on this payment (1790110300), NULL
 * when it is shown only. Hashes and wallets are '#'-guarded (strip with
 * lib/dbText).
 */
function listOrderPaymentSwaps() {
  return action('listOrderPaymentSwaps', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.payment_id, s.network, '#' || s.tx_hash AS tx_hash, '#' || s.sent_tx_hash AS sent_tx_hash, '#' || s.wallet AS wallet,
             s.native_symbol, s.native_spent, s.received, s.received_usd, s.counted_usd, s.native_counted, s.recorded_by, s.recorded_at,
             COALESCE((SELECT jsonb_agg(DISTINCT o2.order_number ORDER BY o2.order_number)
                       FROM public.payment_swaps s2
                       JOIN public.payments p2 ON p2.id = s2.payment_id
                       JOIN public.orders o2 ON o2.id = p2.order_id
                       WHERE s2.tx_hash = s.tx_hash AND p2.order_id <> p.order_id), '[]'::jsonb) AS also_orders,
             (SELECT SUM(p3.native_amount)
              FROM public.payment_swaps s3
              JOIN public.payments p3 ON p3.id = s3.payment_id
              WHERE s3.tx_hash = s.tx_hash AND p3.status <> 'rejected') AS shared_native,
             -- canonicalised as payments_tx_hash_uniq does: at most one payment stands per hash
             (SELECT o4.order_number || ' (' || p4.status::text || ')'
              FROM public.payments p4
              JOIN public.orders o4 ON o4.id = p4.order_id
              WHERE p4.tx_hash IS NOT NULL AND p4.status <> 'rejected'
                AND (CASE WHEN p4.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p4.tx_hash) ELSE p4.tx_hash END) = s.tx_hash
              LIMIT 1) AS standing_payment
      FROM public.payment_swaps s
      JOIN public.payments p ON p.id = s.payment_id
      WHERE p.order_id = {{params.order_id}}::bigint
      ORDER BY s.payment_id
    `,
  });
}

export default listOrderPaymentSwaps;
