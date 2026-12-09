import { action } from '@uibakery/data';

/**
 * The campaign's orders still owing money (Reconciliation's own figures,
 * v_order_reconciliation: awaiting or short, not cancelled), for the
 * no-hash arrivals list to suggest which order an arrival pays
 * (src/lib/walletArrivals.ts arrivalOrderHints) and to offer in its "Add to
 * order" picker. `remaining_usd` is what is due less what counts as received.
 */
function listArrivalOrderCandidates() {
  return action('listArrivalOrderCandidates', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.order_id, r.order_number, r.payment_rail::text AS payment_rail, r.recon_status,
             (r.due_usd - r.effective_received_usd) AS remaining_usd,
             o.placed_at
      FROM v_order_reconciliation r
      JOIN public.orders o ON o.id = r.order_id
      WHERE r.group_buy_id = {{params.group_buy_id}}::bigint
        AND r.recon_status IN ('awaiting', 'short')
        AND r.order_status::text <> 'cancelled'
        AND (r.due_usd - r.effective_received_usd) > 0
      ORDER BY o.placed_at DESC NULLS LAST, r.order_number DESC
      LIMIT 1000
    `,
  });
}

export default listArrivalOrderCandidates;
