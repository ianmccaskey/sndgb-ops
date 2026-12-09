-- 1790110000: money that landed in a buy's wallet with no hash pasted, marked
-- handled by an organizer.
--
-- Ian 2026-12-09 ("Yes, build it", after asking why PYUSD sends to the group
-- buy wallet were "taking forever"): every PYUSD claim had verified in under a
-- second, but 860 PYUSD for 2026-E2-134 had sat in the Solana wallet since
-- two minutes after the order was placed, because nobody pasted its hash. An
-- order turns paid only through a hash on one of its payments, so money that
-- arrives without one matches nothing and the order waits.
--
-- Reconciliation now lists, for a storefront campaign, every transfer into
-- the wallets its payment options name that no payment, storefront claim or
-- recorded swap holds (src/lib/walletArrivals.ts reads the chain; nothing is
-- stored about an arrival until a person acts on it). The operator either
-- adds the hash to the order it pays, through the order sheet's own
-- addPaymentHash (pending, verified on-chain as usual), or marks it handled
-- here with a reason: a tip, our own top-up, a refund already sent. A handled
-- arrival drops out of the list, stays listed under "handled" with who and
-- why, and can be put back.
--
--  * public.wallet_arrivals_handled: one row per (network, canonical hash).
--    Evidence only: no recon, P&L, rail card, pass or assistant reads it, and
--    it never makes an order paid or a payment verified.
--  * Written only by public.mark_wallet_arrival_handled and
--    public.unmark_wallet_arrival_handled, owner-only, audited
--    (wallet_arrival_handled / wallet_arrival_unhandled). No money moves, so
--    no advisory lock: the primary key settles two marks of one arrival.
-- Idempotent.

CREATE TABLE IF NOT EXISTS public.wallet_arrivals_handled (
  network text NOT NULL CHECK (network IN ('eth', 'base', 'sol')),
  -- EVM hashes lower-case, Solana signatures as they are (the canonical form
  -- addPaymentHash and storefront.payments.tx_hash_canonical use)
  tx_hash text NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  -- what the list showed when it was marked ("860 PYUSD from fr6yQk…"), so
  -- the handled list says what it was without reading the chain again
  summary text CHECK (summary IS NULL OR length(summary) <= 300),
  handled_by text NOT NULL CHECK (btrim(handled_by) <> ''),
  handled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, tx_hash),
  CONSTRAINT wallet_arrivals_handled_hash_shape CHECK (
    CASE network WHEN 'sol' THEN tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{64,90}$'
                 ELSE tx_hash ~ '^0x[0-9a-f]{64}$' END)
);
COMMENT ON TABLE public.wallet_arrivals_handled IS
  'Money that landed in a buy''s wallet with no hash pasted, marked handled by an organizer with a reason; evidence only, never counted. Written only by mark_wallet_arrival_handled / unmark_wallet_arrival_handled (1790110000).';

DROP FUNCTION IF EXISTS public.mark_wallet_arrival_handled(text, text, text, text, text);
CREATE FUNCTION public.mark_wallet_arrival_handled(
  p_network text, p_tx_hash text, p_reason text, p_summary text, p_actor text)
RETURNS TABLE (network text, tx_hash text, reason text, handled_by text, handled_at timestamptz, already boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor text := btrim(COALESCE(p_actor, ''));
  v_network text := btrim(COALESCE(p_network, ''));
  v_hash text := btrim(COALESCE(p_tx_hash, ''));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_summary text := NULLIF(left(btrim(COALESCE(p_summary, '')), 300), '');
  v_row public.wallet_arrivals_handled%ROWTYPE;
BEGIN
  IF v_actor = '' THEN
    RAISE EXCEPTION 'Sign in again: an arrival is marked handled under your name.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_network NOT IN ('eth', 'base', 'sol') THEN
    RAISE EXCEPTION 'Pick the network the money arrived on (Ethereum, Base or Solana).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:network';
  END IF;
  IF v_network <> 'sol' AND v_hash ~ '^0x[0-9a-fA-F]{64}$' THEN
    v_hash := lower(v_hash);
  END IF;
  IF NOT (CASE v_network WHEN 'sol' THEN v_hash ~ '^[1-9A-HJ-NP-Za-km-z]{64,90}$' ELSE v_hash ~ '^0x[0-9a-f]{64}$' END) THEN
    RAISE EXCEPTION 'That is not a transaction hash on this network.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'Say why this money needs nothing more (a tip, our own top-up, a refund already sent).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Keep the reason under 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;

  INSERT INTO public.wallet_arrivals_handled AS h (network, tx_hash, reason, summary, handled_by)
  VALUES (v_network, v_hash, v_reason, v_summary, v_actor)
  ON CONFLICT ON CONSTRAINT wallet_arrivals_handled_pkey DO NOTHING
  RETURNING h.* INTO v_row;

  IF v_row.tx_hash IS NULL THEN
    -- someone marked it first: say who and why, change nothing
    RETURN QUERY
      SELECT h.network, h.tx_hash, h.reason, h.handled_by, h.handled_at, true
      FROM public.wallet_arrivals_handled h
      WHERE h.network = v_network AND h.tx_hash = v_hash;
    RETURN;
  END IF;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('wallet_arrivals_handled', v_network || ':' || v_hash, 'wallet_arrival_handled', v_actor,
          jsonb_build_object('network', v_network, 'tx_hash', v_hash, 'reason', v_reason, 'summary', v_summary));
  RETURN QUERY SELECT v_row.network, v_row.tx_hash, v_row.reason, v_row.handled_by, v_row.handled_at, false;
END
$fn$;
COMMENT ON FUNCTION public.mark_wallet_arrival_handled(text, text, text, text, text) IS
  'Marks money that landed in a buy''s wallet with no hash pasted as handled, with a reason; a second mark returns the first unchanged. Audited (1790110000).';

DROP FUNCTION IF EXISTS public.unmark_wallet_arrival_handled(text, text, text);
CREATE FUNCTION public.unmark_wallet_arrival_handled(p_network text, p_tx_hash text, p_actor text)
RETURNS TABLE (network text, tx_hash text)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor text := btrim(COALESCE(p_actor, ''));
  v_network text := btrim(COALESCE(p_network, ''));
  v_hash text := btrim(COALESCE(p_tx_hash, ''));
  v_old public.wallet_arrivals_handled%ROWTYPE;
BEGIN
  IF v_actor = '' THEN
    RAISE EXCEPTION 'Sign in again: an arrival is put back under your name.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_network <> 'sol' AND v_hash ~ '^0x[0-9a-fA-F]{64}$' THEN
    v_hash := lower(v_hash);
  END IF;
  DELETE FROM public.wallet_arrivals_handled h
  WHERE h.network = v_network AND h.tx_hash = v_hash
  RETURNING h.* INTO v_old;
  IF v_old.tx_hash IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data)
  VALUES ('wallet_arrivals_handled', v_network || ':' || v_hash, 'wallet_arrival_unhandled', v_actor, to_jsonb(v_old));
  RETURN QUERY SELECT v_old.network, v_old.tx_hash;
END
$fn$;
COMMENT ON FUNCTION public.unmark_wallet_arrival_handled(text, text, text) IS
  'Puts a handled wallet arrival back on the list, audited with what its mark said (1790110000).';

REVOKE EXECUTE ON FUNCTION public.mark_wallet_arrival_handled(text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.unmark_wallet_arrival_handled(text, text, text) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790110000_wallet_arrivals_handled.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790110000_wallet_arrivals_handled.sql');
