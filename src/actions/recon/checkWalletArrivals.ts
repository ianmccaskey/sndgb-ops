import { action } from '@uibakery/data';

/**
 * For each transfer Reconciliation found landing in a buy's wallet
 * (`items`: JSON [{network, hash}]), what this database already holds for
 * its hash (1790110000, src/lib/walletArrivals.ts): a live Ops payment on any
 * order, a live storefront claim (group-buy or store order), a recorded swap,
 * the orders it was REJECTED on (still listed: no order holds that money),
 * and an organizer's "handled" mark. Hashes compare in their canonical form:
 * EVM lower-case, Solana as they are (addPaymentHash and
 * storefront.payments.tx_hash_canonical use the same). One row per input.
 */
function checkWalletArrivals() {
  return action('checkWalletArrivals', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH input AS (
        SELECT DISTINCT btrim(i->>'network') AS network,
               CASE WHEN btrim(i->>'network') <> 'sol' AND btrim(i->>'hash') ~ '^0x[0-9a-fA-F]{64}$'
                    THEN lower(btrim(i->>'hash')) ELSE btrim(i->>'hash') END AS h
        FROM jsonb_array_elements(COALESCE(NULLIF({{params.items}}::text, ''), '[]')::jsonb) i
        WHERE btrim(COALESCE(i->>'hash', '')) <> ''
      )
      SELECT input.network, input.h AS tx_hash,
             (SELECT o.order_number FROM public.payments p JOIN public.orders o ON o.id = p.order_id
              WHERE (CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END) = input.h
                AND p.status <> 'rejected'
              ORDER BY p.id LIMIT 1) AS payment_order,
             (SELECT COALESCE(so.order_number, st.order_number)
              FROM storefront.payments sp
              LEFT JOIN storefront.orders so ON so.id = sp.gb_order_id
              LEFT JOIN storefront.store_orders st ON st.id = sp.store_order_id
              WHERE sp.tx_hash_canonical = input.h AND sp.status::text <> 'rejected'
              ORDER BY sp.id LIMIT 1) AS claim_order,
             EXISTS (SELECT 1 FROM public.payment_swaps s WHERE s.tx_hash = input.h) AS is_swap,
             (SELECT string_agg(DISTINCT x.order_number, ', ' ORDER BY x.order_number) FROM (
                SELECT o.order_number FROM public.payments p JOIN public.orders o ON o.id = p.order_id
                WHERE (CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END) = input.h
                  AND p.status = 'rejected'
                UNION
                SELECT COALESCE(so.order_number, st.order_number)
                FROM storefront.payments sp
                LEFT JOIN storefront.orders so ON so.id = sp.gb_order_id
                LEFT JOIN storefront.store_orders st ON st.id = sp.store_order_id
                WHERE sp.tx_hash_canonical = input.h AND sp.status::text = 'rejected'
              ) x) AS rejected_on,
             hd.reason AS handled_reason, hd.summary AS handled_summary,
             hd.handled_by, hd.handled_at
      FROM input
      LEFT JOIN public.wallet_arrivals_handled hd ON hd.network = input.network AND hd.tx_hash = input.h
    `,
  });
}

export default checkWalletArrivals;
