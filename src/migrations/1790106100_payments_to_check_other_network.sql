-- Payments to check: a claim still pending on Ethereum / Base no longer says
-- the storefront looks on the order's network only (Ian 2026-11-30, "Yes, fix
-- it here", after p2collective-app be5e954).
--
-- Since be5e954 (2026-11-16) the storefront reads an EVM store claim on the
-- OTHER EVM network too, once the order's own network answers that it has no
-- such transaction: money that paid the order's wallet there is flagged
-- off_token, counted $0 and recorded with `onchain.network`, so it reaches
-- this list as a flagged row; a transaction there that sends nothing to the
-- wallet stays pending with a check line that says where it is. The
-- not_found note (1790105300) still said "The storefront only looks on
-- Ethereum — the buyer may have paid on another network", which is now wrong
-- for Ethereum and Base. It now says what the storefront does for the claim's
-- network and appends the storefront's latest check line (verify_error, the
-- storefront's own sentence — never a buyer's email, address or a key), which
-- names the other network when the hash is there.
--
-- And it no longer opens "Not found on <network>": the not_found problem is
-- every claim still pending 30 minutes on, which includes claims whose
-- provider could not be reached, so nothing here establishes that a network
-- answered "no such transaction". The note says the claim is still pending,
-- after how long and how many checks, and leaves what the checks found to the
-- check line.
--
-- Only that note changes: same signature, same columns, same rows, same
-- order (CREATE OR REPLACE keeps the owner-only grant; the REVOKE is repeated
-- for a database where it was never applied). The network the money actually
-- landed on is read by P2 Collective Orders from `payments.onchain` for its
-- explorer links, not added here.
--
-- Numbered 1790106100: 1790105900 is taken twice in the folder and another
-- session's wallet migration is still unnumbered, so 1790106000 is left to it.

CREATE OR REPLACE FUNCTION storefront.store_payments_to_check(p_scope text DEFAULT 'open')
RETURNS TABLE (payment_id bigint, store_order_id bigint, order_number text, order_status text, order_total_usd numeric,
               shop_name text, shop_kind text, house_source text, telegram_username text, discord_username text,
               rail text, status text, flags text[], flag_note text, received text, verified_usd numeric,
               tx_hash text, created_at timestamptz, flag_notified_at timestamptz,
               flag_resolved_at timestamptz, flag_resolved_by text, flag_resolution text,
               conversion_id bigint, conversion_status text, conversion_tx_hash text, conversion_usd numeric,
               conversion_note text, conversion_recorded_by text, conversion_created_at timestamptz,
               problem text, problem_note text, rejected_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE v_scope text := lower(btrim(COALESCE(p_scope, 'open')));
BEGIN
  IF v_scope NOT IN ('open', 'resolved') THEN
    RAISE EXCEPTION 'Unknown list: %.', p_scope USING ERRCODE = 'invalid_parameter_value', HINT = 'field:scope';
  END IF;
  RETURN QUERY
    WITH cand AS (
      SELECT p.*, o.order_number AS o_number, o.status::text AS o_status, o.total_usd AS o_total,
             o.telegram_username AS o_tg, o.discord_username AS o_dc, o.seller_id AS o_seller,
             storefront.store_payment_problem(p.flags, p.conversion_of, p.status::text, p.created_at, p.verified_at,
                                              p.verified_usd, p.verify_error, o.status::text) AS prob
        FROM storefront.payments p
        JOIN storefront.store_orders o ON o.id = p.store_order_id
       WHERE p.store_order_id IS NOT NULL
         AND (cardinality(p.flags) > 0
              OR p.handled_at IS NOT NULL   -- stays on the Handled tab after the storefront counts it
              OR (p.conversion_of IS NULL AND p.status <> 'verified')
              OR (p.conversion_of IS NULL AND p.verify_error LIKE 'order was % when verified'))
    ), shown AS (
      SELECT c.*,
             -- open: a flag not yet resolved, or a problem not handled as THAT problem
             CASE WHEN c.prob = 'flagged' THEN c.flag_resolved_at IS NULL
                  ELSE c.prob IS NOT NULL AND c.handled_problem IS DISTINCT FROM c.prob END AS is_open,
             count(*) FILTER (WHERE c.prob = 'rejected' AND c.handled_problem IS DISTINCT FROM 'rejected')
               OVER (PARTITION BY c.store_order_id) AS rej_open,
             row_number() OVER (PARTITION BY c.store_order_id, (c.prob = 'rejected' AND c.handled_problem IS DISTINCT FROM 'rejected')
                                ORDER BY c.created_at DESC, c.id DESC) AS rej_rank
        FROM cand c
    )
    SELECT s.id, s.store_order_id, s.o_number, s.o_status, s.o_total,
           sl.display_name, sl.kind::text, sl.house_source::text, s.o_tg, s.o_dc,
           s.rail::text, s.status::text, s.flags, s.flag_note, storefront.payment_received_text(s.onchain), s.verified_usd,
           s.tx_hash, s.created_at, s.flag_notified_at,
           -- what was done about it: only on a row that is no longer open (an open row
           -- may carry the handling of an EARLIER problem, which would read as this one's)
           CASE WHEN s.is_open THEN NULL WHEN cardinality(s.flags) > 0 THEN s.flag_resolved_at ELSE s.handled_at END,
           CASE WHEN s.is_open THEN NULL WHEN cardinality(s.flags) > 0 THEN s.flag_resolved_by ELSE s.handled_by END,
           CASE WHEN s.is_open THEN NULL WHEN cardinality(s.flags) > 0 THEN s.flag_resolution ELSE s.handled_note END,
           cv.id, cv.status::text, cv.tx_hash, cv.verified_usd, cv.verify_error, cv.recorded_by, cv.created_at,
           CASE WHEN cardinality(s.flags) > 0 THEN 'flagged' ELSE COALESCE(s.prob, s.handled_problem) END,
           CASE
             -- handled, and the problem has gone since (counted, or its order moved on)
             WHEN cardinality(s.flags) = 0 AND s.prob IS NULL THEN
               format('Handled as %s. The payment is %s now; the order is %s.',
                      CASE s.handled_problem WHEN 'not_found' THEN 'not found on-chain' WHEN 'rejected' THEN 'rejected'
                                             WHEN 'short' THEN 'paid short' ELSE 'arrived after paid or cancelled' END,
                      s.status::text, replace(s.o_status, '_', ' '))
             WHEN s.prob = 'not_found' THEN format('Still pending %s after it was pasted (%s checks on %s). %s%s',
                                          storefront.store_age_text(now() - s.created_at), s.verify_attempts, net.name,
                                          CASE WHEN net.other IS NULL
                                               THEN format('The storefront only looks on %s — the buyer may have paid on another network.', net.name)
                                               ELSE format('When %s answers that it has no such transaction, the storefront also reads %s and flags money that paid the wallet there.', net.name, net.other) END,
                                          CASE WHEN NULLIF(btrim(s.verify_error), '') IS NOT NULL THEN ' Last check: ' || btrim(s.verify_error) ELSE '' END)
             WHEN s.prob = 'rejected' THEN format('%s: %s. The order is still unpaid.',
                                         CASE WHEN rc.n > 1 THEN rc.n || ' payments rejected' ELSE 'Payment rejected' END,
                                         COALESCE(s.verify_error, 'no reason recorded'))
             WHEN s.prob = 'short' THEN format('Counted $%s of $%s on %s — the order is still waiting on the rest.',
                                      to_char(COALESCE(s.verified_usd, 0), 'FM999999990.00'), to_char(s.o_total, 'FM999999990.00'), net.name)
             WHEN s.prob = 'not_payable' THEN format('$%s arrived after the %s — refund or credit it.',
                                            to_char(COALESCE(s.verified_usd, 0), 'FM999999990.00'),
                                            CASE WHEN s.verify_error LIKE 'order was cancelled%' THEN 'order was cancelled' ELSE 'order was already paid' END)
           END,
           rc.n
      FROM shown s
      JOIN storefront.sellers sl ON sl.id = s.o_seller
      CROSS JOIN LATERAL (SELECT CASE s.rail::text WHEN 'sol' THEN 'Solana' WHEN 'base' THEN 'Base' WHEN 'eth' THEN 'Ethereum' ELSE s.rail::text END AS name,
                                 -- the EVM network the storefront also reads a claim on (p2collective-app be5e954)
                                 CASE s.rail::text WHEN 'eth' THEN 'Base' WHEN 'base' THEN 'Ethereum' END AS other) net
      -- rejected claims behind a row: the order's open ones, or those handled together with it
      CROSS JOIN LATERAL (
        SELECT CASE WHEN cardinality(s.flags) > 0 THEN NULL
                    WHEN s.is_open AND s.prob = 'rejected' THEN GREATEST(s.rej_open, 1)::integer
                    WHEN NOT s.is_open AND s.handled_problem = 'rejected' THEN
                      (SELECT count(*)::integer FROM storefront.payments r
                        WHERE r.store_order_id = s.store_order_id AND r.handled_problem = 'rejected'
                          AND (r.id = s.id OR r.handled_note LIKE format('(with payment #%s) %%', s.id)))
               END AS n
      ) rc
      LEFT JOIN LATERAL (
        SELECT c1.* FROM storefront.payments c1
         WHERE c1.conversion_of = s.id
         ORDER BY (c1.status <> 'rejected') DESC, c1.created_at DESC, c1.id DESC
         LIMIT 1
      ) cv ON true
     WHERE CASE WHEN v_scope = 'open'
                THEN s.is_open AND (s.prob <> 'rejected' OR s.rej_rank = 1)
                ELSE (s.flag_resolved_at IS NOT NULL AND s.flag_resolved_at >= now() - interval '60 days')
                  OR (cardinality(s.flags) = 0 AND s.handled_at IS NOT NULL AND s.handled_at >= now() - interval '60 days'
                      AND NOT s.is_open
                      -- a rejected order's claims were handled together: show the one the organizer acted on
                      AND (s.handled_problem <> 'rejected' OR s.handled_note NOT LIKE '(with payment #%'))
           END
     ORDER BY CASE WHEN v_scope = 'open' THEN extract(epoch FROM s.created_at)
                   ELSE -extract(epoch FROM COALESCE(s.flag_resolved_at, s.handled_at)) END, s.id;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.store_payments_to_check(text) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790106100_payments_to_check_other_network.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790106100_payments_to_check_other_network.sql');
