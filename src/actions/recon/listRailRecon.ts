import { action } from '@uibakery/data';

/**
 * One card per RAIL the campaign touched: every rail that holds customer
 * orders (v_rail_reconciliation) PLUS every rail a vendor send or a refund
 * left from (1790102100 — a payment made as SOL + ETH on a SOL-only
 * campaign still shows its ETH outflow and wallet). A rail with no orders
 * reports zero orders/billed/received/gap and its outflows.
 *
 * A card's wallet figures cover only the wallets the campaign's money on
 * that network sits in (1790106000): those its orders were told to pay on
 * it (for each order's rail AND every network it holds a live payment on;
 * for orders checked against the default, every wallet that has ever been
 * the default), plus those its vendor sends and refunds left from — not
 * every wallet on the chain, so another buy's own wallet never lands on
 * this card.
 */
function listRailRecon() {
  return action('listRailRecon', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH rails AS (
        SELECT rr.payment_rail::text AS rail
        FROM v_rail_reconciliation rr
        WHERE rr.group_buy_id = {{params.group_buy_id}}::bigint
        UNION
        -- a wallet's chain names a rail; the fiat wallet is the cash rail
        SELECT CASE WHEN w.chain = 'fiat' THEN 'cash' ELSE w.chain::text END
        FROM v_vendor_outflows vo
        JOIN wallets w ON w.id = vo.wallet_id
        WHERE vo.group_buy_id = {{params.group_buy_id}}::bigint
        UNION
        SELECT CASE WHEN w.chain = 'fiat' THEN 'cash' ELSE w.chain::text END
        FROM order_refunds orf
        JOIN orders o ON o.id = orf.order_id AND o.group_buy_id = {{params.group_buy_id}}::bigint
        JOIN wallets w ON w.id = orf.wallet_id
      ),
      -- every network each live order touches: its rail, and every network
      -- it holds a live payment on (an EVM option is paid on ETH or Base, and
      -- a storefront order's rail is not corrected here, so an ETH order can
      -- hold Base money)
      order_nets AS (
        SELECT o.id AS order_id, o.payment_rail::text AS network
        FROM orders o
        WHERE o.group_buy_id = {{params.group_buy_id}}::bigint
          AND o.status NOT IN ('cancelled', 'refunded')
        UNION
        SELECT o.id, p.method::text
        FROM orders o
        JOIN payments p ON p.order_id = o.id AND p.status <> 'rejected'
        WHERE o.group_buy_id = {{params.group_buy_id}}::bigint
          AND o.status NOT IN ('cancelled', 'refunded')
      ),
      -- what each of those orders was told to pay, worked out ONCE per order
      -- (1790105800's one rule: the buy's payment option, else the default
      -- wallet) before any wallet is joined
      told_raw AS MATERIALIZED (
        SELECT q.order_id, public.order_receiving_wallets(q.order_id) AS rw
        FROM (SELECT DISTINCT order_id FROM order_nets WHERE network IN ('eth', 'base', 'sol')) q
      ),
      told AS (
        SELECT DISTINCT n.network AS rail,
               t.rw -> n.network ->> 'address' AS address,
               t.rw -> n.network ->> 'source' AS source
        FROM order_nets n
        JOIN told_raw t ON t.order_id = n.order_id
        WHERE n.network IN ('eth', 'base', 'sol')
      ),
      -- the wallets THIS campaign's money on each rail sits in (1790106000):
      -- the ones its orders were told to pay on that network — for an order
      -- checked against the default, every wallet that has EVER been the
      -- default there (its money may sit in an earlier one) — every wallet
      -- its vendor sends and refunds left from, and the fiat wallet(s) for
      -- cash. Another buy's own wallet never joins this card, so a buy with
      -- its own wallet gets a one-wallet card whose drift line is its money.
      scope AS (
        SELECT told.rail, w.id AS wallet_id
        FROM told
        JOIN wallets w ON w.chain::text = told.rail AND w.address IS NOT NULL
         AND CASE WHEN told.source = 'settings' THEN w.ever_default
                  WHEN w.chain IN ('eth', 'base') THEN lower(w.address) = lower(told.address)
                  ELSE w.address = told.address END
        UNION
        SELECT CASE WHEN w.chain = 'fiat' THEN 'cash' ELSE w.chain::text END, w.id
        FROM v_vendor_outflows vo
        JOIN wallets w ON w.id = vo.wallet_id
        WHERE vo.group_buy_id = {{params.group_buy_id}}::bigint
        UNION
        SELECT CASE WHEN w.chain = 'fiat' THEN 'cash' ELSE w.chain::text END, w.id
        FROM order_refunds orf
        JOIN orders o ON o.id = orf.order_id AND o.group_buy_id = {{params.group_buy_id}}::bigint
        JOIN wallets w ON w.id = orf.wallet_id
        UNION
        SELECT 'cash', w.id FROM wallets w WHERE w.chain = 'fiat'
      )
      SELECT rails.rail AS payment_rail,
             COALESCE(rr.order_count, 0) AS order_count,
             COALESCE(rr.billed_usd, 0) AS billed_usd,
             COALESCE(rr.received_usd, 0) AS received_usd,
             COALESCE(rr.gap_usd, 0) AS gap_usd,
             ws.wallet_name, ws.wallet_balance_usd, ws.taken_at AS snapshot_at, ws.wallet_count,
             vpo.vendor_paid_usd, vpo.vendor_paid_asof_usd,
             rfo.refunded_usd, rfo.refunded_asof_usd
      FROM rails
      -- orders with NO rail form their own card ('—' on the page): keep
      -- that row joined by null-safe equality
      LEFT JOIN v_rail_reconciliation rr
        ON rr.group_buy_id = {{params.group_buy_id}}::bigint
       AND rr.payment_rail::text IS NOT DISTINCT FROM rails.rail
      -- the campaign's wallets on the rail (scope above), each at its latest
      -- snapshot, summed — the same wallets as the payout sum below, so
      -- expected-vs-snapshot drift compares like with like.
      -- taken_at reports the OLDEST of the latest snapshots (the staleness
      -- bound of the combined figure).
      LEFT JOIN LATERAL (
        SELECT string_agg(x.name, ' + ') FILTER (WHERE x.balance_usd IS NOT NULL) AS wallet_name,
               SUM(x.balance_usd) AS wallet_balance_usd,
               MIN(x.taken_at) AS taken_at,
               -- counts EVERY wallet mapped to the rail, snapshotted or not:
               -- the expected-vs-snapshot drift is only a coherent claim when
               -- the rail has exactly ONE wallet (one balance, one moment,
               -- one as-of payout figure) AND that wallet has a snapshot —
               -- the UI suppresses the drift line otherwise. A snapshot-only
               -- count would misread a two-wallet rail with one unsnapshotted
               -- wallet as single-wallet and fabricate drift.
               COUNT(*) AS wallet_count
        FROM (
          SELECT w.name, ls.balance_usd, ls.taken_at
          FROM wallets w
          LEFT JOIN LATERAL (
            SELECT s.balance_usd, s.taken_at
            FROM wallet_snapshots s
            WHERE s.wallet_id = w.id
            ORDER BY s.taken_at DESC
            LIMIT 1
          ) ls ON true
          WHERE w.id IN (SELECT sc.wallet_id FROM scope sc WHERE sc.rail = rails.rail)
        ) x
      ) ws ON true
      -- money paid OUT of this rail's wallet(s) to vendors for this campaign:
      -- lets the card explain a lower wallet balance instead of it reading
      -- like missing customer money
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(vp.amount_usd), 0) AS vendor_paid_usd,
               -- only payouts already reflected in the observed balances
               -- participate in the expected-vs-snapshot math, judged PER
               -- PAYING WALLET against that wallet's own latest snapshot.
               -- The cutoff compares the payout row's created_at (timestamp,
               -- when it was recorded) to the snapshot's taken_at — full
               -- precision, so same-day ordering is provable for the normal
               -- flow (pay → record → refresh snapshot). A payout recorded
               -- after the snapshot shows as drift until the next snapshot
               -- proves it — conservative and self-healing.
               COALESCE(SUM(vp.amount_usd) FILTER (WHERE wsnap.taken_at IS NOT NULL AND vp.created_at <= wsnap.taken_at), 0) AS vendor_paid_asof_usd
        -- v_vendor_outflows (1790102100): unbatched payment rows with a
        -- wallet PLUS every send of a batched payment — a payment sent on
        -- two rails shows up under each rail with its own amount
        FROM v_vendor_outflows vp
        JOIN wallets w2 ON w2.id = vp.wallet_id
        LEFT JOIN LATERAL (
          SELECT s.taken_at
          FROM wallet_snapshots s
          WHERE s.wallet_id = w2.id
          ORDER BY s.taken_at DESC
          LIMIT 1
        ) wsnap ON true
        WHERE vp.group_buy_id = {{params.group_buy_id}}::bigint
          AND (w2.chain::text = rails.rail
               OR (rails.rail = 'cash' AND w2.chain = 'fiat'))
      ) vpo ON true
      -- money RETURNED to customers out of this rail's wallet(s): same shape
      -- and cutoff semantics as the vendor payouts above, so a refund never
      -- reads as missing customer money on the wallet card. Only
      -- wallet-linked refunds participate (a refund with no wallet has no
      -- observable balance to explain).
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(orf.amount_usd), 0) AS refunded_usd,
               COALESCE(SUM(orf.amount_usd) FILTER (WHERE rsnap.taken_at IS NOT NULL AND orf.created_at <= rsnap.taken_at), 0) AS refunded_asof_usd
        FROM order_refunds orf
        JOIN orders o3 ON o3.id = orf.order_id AND o3.group_buy_id = {{params.group_buy_id}}::bigint
        JOIN wallets w3 ON w3.id = orf.wallet_id
        LEFT JOIN LATERAL (
          SELECT s.taken_at
          FROM wallet_snapshots s
          WHERE s.wallet_id = w3.id
          ORDER BY s.taken_at DESC
          LIMIT 1
        ) rsnap ON true
        WHERE (w3.chain::text = rails.rail
               OR (rails.rail = 'cash' AND w3.chain = 'fiat'))
      ) rfo ON true
      ORDER BY rails.rail NULLS LAST
    `,
  });
}

export default listRailRecon;
