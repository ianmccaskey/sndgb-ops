import { action } from '@uibakery/data';

/**
 * The auto-import pass's last check on ONE storefront row, right before the
 * shared import would write it (after the run's release pre-pass): what
 * would turn its import row red, read from what Ops holds now. One row per
 * problem; none = safe to import. The pass words the problems
 * (src/lib/autoImport.ts screenProblems) and lists the row under "needs
 * you" instead of importing it.
 *
 * kind 'order':
 *   number_taken       — the number is an order here in another campaign or
 *                        from another source (the upsert would refuse it);
 *   unknown_sku        — a line's SKU is not a product of this campaign (the
 *                        line would not import; the header already would);
 *   hash_held          — a claimed hash is live on ANOTHER order here
 *                        (importPayments would skip it: one order holds a hash);
 *   hash_rejected_here — a claimed hash was rejected on THIS order here while
 *                        the member's claim is still live on the storefront.
 *   A hash already live on this order is an idempotent re-import, no problem.
 * kind 'cancellation':
 *   money_here         — the local copy is not cancelled yet and holds a
 *                        payment that is not rejected (pending, verified or
 *                        mismatch): cancelling it takes that money out of
 *                        reconciliation, which is a person's call.
 * hashes and skus are JSON arrays of strings; EVM hashes compare lower-case.
 */
function screenStorefrontImport() {
  return action('screenStorefrontImport', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH inp AS (
        SELECT NULLIF({{params.group_buy_id}}::text, '')::bigint AS gb,
               NULLIF(btrim({{params.order_number}}::text), '') AS num,
               NULLIF(btrim({{params.kind}}::text), '') AS kind,
               COALESCE(NULLIF({{params.hashes}}::text, '')::jsonb, '[]'::jsonb) AS hashes,
               COALESCE(NULLIF({{params.skus}}::text, '')::jsonb, '[]'::jsonb) AS skus
      ), mine AS (
        SELECT o.id, o.group_buy_id, o.status::text AS status, COALESCE(o.raw_import->>'source', '') AS source
        FROM inp JOIN orders o ON o.order_number = inp.num
      ), h AS (
        SELECT DISTINCT CASE WHEN x ~ '^0x[0-9a-fA-F]{64}$' THEN lower(x) ELSE btrim(x) END AS hash
        FROM inp, jsonb_array_elements_text(CASE WHEN jsonb_typeof(inp.hashes) = 'array' THEN inp.hashes ELSE '[]'::jsonb END) AS x
        WHERE NULLIF(btrim(x), '') IS NOT NULL
      ), pay AS (
        SELECT p.order_id, p.status::text AS status,
               CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END AS hash
        FROM payments p
        WHERE p.tx_hash IS NOT NULL
      )
      SELECT problem, sku, hash, holder, holder_status, payments, statuses
      FROM (
        SELECT 1 AS ord, 'number_taken'::text AS problem, NULL::text AS sku, NULL::text AS hash,
               NULL::text AS holder, NULL::text AS holder_status, NULL::bigint AS payments, NULL::text AS statuses
        FROM inp JOIN mine ON true
        WHERE inp.kind = 'order' AND (mine.group_buy_id <> inp.gb OR mine.source <> 'storefront')
        UNION ALL
        SELECT 2, 'unknown_sku', s, NULL, NULL, NULL, NULL, NULL
        FROM inp, jsonb_array_elements_text(CASE WHEN jsonb_typeof(inp.skus) = 'array' THEN inp.skus ELSE '[]'::jsonb END) AS s
        WHERE inp.kind = 'order'
          AND NOT EXISTS (SELECT 1 FROM products pr
                          JOIN group_buy_products gbp ON gbp.product_id = pr.id AND gbp.group_buy_id = inp.gb
                          WHERE pr.sku_code = s)
        UNION ALL
        SELECT 3,
               CASE WHEN el.order_number IS NOT NULL THEN 'hash_held' ELSE 'hash_rejected_here' END,
               NULL, h.hash, el.order_number, el.status, NULL, NULL
        FROM inp CROSS JOIN h
        LEFT JOIN mine ON true
        LEFT JOIN LATERAL (
          SELECT ho.order_number, pay.status
          FROM pay JOIN orders ho ON ho.id = pay.order_id
          WHERE pay.hash = h.hash AND pay.status <> 'rejected'
            AND (mine.id IS NULL OR pay.order_id <> mine.id)
          ORDER BY pay.order_id
          LIMIT 1
        ) el ON true
        WHERE inp.kind = 'order'
          AND NOT EXISTS (SELECT 1 FROM pay WHERE pay.order_id = mine.id AND pay.hash = h.hash AND pay.status <> 'rejected')
          AND (el.order_number IS NOT NULL
               OR EXISTS (SELECT 1 FROM pay WHERE pay.order_id = mine.id AND pay.hash = h.hash AND pay.status = 'rejected'))
        UNION ALL
        SELECT 4, 'money_here', NULL, NULL, NULL, NULL, count(*), string_agg(DISTINCT p.status::text, ', ')
        FROM inp
        JOIN mine ON mine.group_buy_id = inp.gb AND mine.source = 'storefront' AND mine.status <> 'cancelled'
        JOIN payments p ON p.order_id = mine.id AND p.status <> 'rejected'
        WHERE inp.kind = 'cancellation'
        GROUP BY inp.num
      ) x
      ORDER BY ord, sku, hash
    `,
  });
}

export default screenStorefrontImport;
