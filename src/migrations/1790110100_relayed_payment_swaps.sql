-- 1790110100: a recorded swap may be a relayed one (1inch Fusion), in two
-- transactions.
--
-- Ian 2026-12-11, order 2026-E2-215: the member paid 0.30600606 ETH, he
-- swapped it on 1inch, 440.05 USDC reached the buy's wallet, and "Record our
-- swap" (1790109400) refused it: "not signed by this order's ETH wallet".
-- Asked whether Ops should take these too: "Yes, change it". A 1inch Fusion
-- swap is two transactions: our wallet sends its ETH into an order, and a
-- resolver fills that order and sends the stablecoin. The order sheet now
-- proves both halves by the order hash 1inch logs in each
-- (src/lib/relayedSwap.ts, verifyPayment.ts lookupSwap) and records both.
--
--  * payment_swaps.tx_hash stays what it was: the transaction the stablecoin
--    arrived in (what a pasted payment, or Reconciliation's No hash tab,
--    would show).
--  * payment_swaps.sent_tx_hash: our own transaction that sent the ETH in.
--    NULL for a swap made in one transaction; never on Solana.
--  * record_payment_swap takes it as a seventh, optional parameter, so the
--    Ops release in production (six arguments) keeps working. The same
--    refusals hold for it: a transaction hash, not the swap's other half, not
--    the customer's own payment, and not standing as a payment anywhere.
--    Every other rule is 1790109400's, unchanged.

ALTER TABLE public.payment_swaps ADD COLUMN IF NOT EXISTS sent_tx_hash text;
ALTER TABLE public.payment_swaps DROP CONSTRAINT IF EXISTS payment_swaps_sent_shape;
ALTER TABLE public.payment_swaps ADD CONSTRAINT payment_swaps_sent_shape CHECK (
  sent_tx_hash IS NULL
  OR (network <> 'sol' AND sent_tx_hash ~ '^0x[0-9a-f]{64}$' AND sent_tx_hash <> tx_hash));
COMMENT ON COLUMN public.payment_swaps.sent_tx_hash IS
  'A relayed (1inch Fusion) swap''s other half: our own transaction that sent the ETH. tx_hash is the one the stablecoin arrived in. NULL for a swap made in one transaction (1790110100).';

DROP FUNCTION IF EXISTS public.record_payment_swap(bigint, text, text, numeric, jsonb, text);
DROP FUNCTION IF EXISTS public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text);
CREATE FUNCTION public.record_payment_swap(
  p_payment_id bigint,
  p_tx_hash text,
  p_expected_wallet text,
  p_native_spent numeric,
  p_received jsonb,
  p_actor text,
  p_sent_tx_hash text DEFAULT NULL
) RETURNS TABLE (payment_id bigint, received_usd numeric, also_orders text[])
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor text := btrim(COALESCE(p_actor, ''));
  v_order_id bigint;
  v_p record;
  v_hash text := btrim(COALESCE(p_tx_hash, ''));
  v_sent text := NULLIF(lower(btrim(COALESCE(p_sent_tx_hash, ''))), '');
  v_own text;
  v_holder record;
  v_w jsonb;
  v_item jsonb;
  v_total numeric := 0;
  v_symbol text;
  v_old public.payment_swaps%ROWTYPE;
  v_new public.payment_swaps%ROWTYPE;
BEGIN
  IF v_actor = '' THEN
    RAISE EXCEPTION 'Sign in again: a swap is recorded under your name.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.order_id INTO v_order_id FROM public.payments p WHERE p.id = p_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That payment is gone: reload the order.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock(42001, v_order_id::int);

  SELECT p.id, p.order_id, p.method::text AS method, p.status::text AS status, p.native_symbol, p.tx_hash
    INTO v_p
  FROM public.payments p WHERE p.id = p_payment_id
  FOR UPDATE;
  IF NOT FOUND OR v_p.order_id <> v_order_id THEN
    RAISE EXCEPTION 'That payment is gone: reload the order.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_p.method NOT IN ('eth', 'base', 'sol') OR v_p.native_symbol IS NULL THEN
    RAISE EXCEPTION 'Only a payment that brought in native ETH or SOL takes a swap.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_p.status = 'rejected' THEN
    RAISE EXCEPTION 'This payment is rejected: a swap is recorded on a payment that stands.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF v_p.method = 'sol' THEN
    IF v_hash !~ '^[1-9A-HJ-NP-Za-km-z]{64,90}$' THEN
      RAISE EXCEPTION 'That is not a Solana transaction signature.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
    END IF;
  ELSE
    IF v_hash !~* '^0x[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'That is not an Ethereum / Base transaction hash (0x and 64 hex characters).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
    END IF;
    v_hash := lower(v_hash);
  END IF;

  IF v_sent IS NOT NULL THEN
    IF v_p.method = 'sol' THEN
      RAISE EXCEPTION 'A Solana swap is one transaction: paste the swap itself.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
    END IF;
    IF v_sent !~ '^0x[0-9a-f]{64}$' OR v_sent = v_hash THEN
      RAISE EXCEPTION 'The transaction that sent our ETH into the swap did not come through: check the swap again.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  v_own := CASE WHEN v_p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(v_p.tx_hash) ELSE btrim(COALESCE(v_p.tx_hash, '')) END;
  IF v_own IN (v_hash, v_sent) THEN
    RAISE EXCEPTION 'That is the customer''s payment itself: paste the transaction that swapped it.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
  END IF;

  -- a hash that stands as a payment is a customer's money, never our swap
  SELECT o.order_number, p.status::text AS status,
         CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END AS h INTO v_holder
  FROM public.payments p JOIN public.orders o ON o.id = p.order_id
  WHERE p.tx_hash IS NOT NULL AND p.status <> 'rejected'
    AND (CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END) IN (v_hash, v_sent)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% is a % payment on order %. If it is our swap, reject it there first (reason required), then record it here.',
      CASE WHEN v_holder.h = v_hash THEN 'This hash' ELSE 'The transaction that sent our ETH into this swap' END,
      v_holder.status, v_holder.order_number
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:tx_hash';
  END IF;

  -- the wallet the lookup read must still be the order's on this network
  v_w := public.lock_order_receiving_wallet(v_order_id, v_p.method);
  IF COALESCE(btrim(p_expected_wallet), '') = '' OR v_w ->> 'address' IS DISTINCT FROM btrim(p_expected_wallet) THEN
    RAISE EXCEPTION 'The order''s receiving wallet on % changed since the swap was read: check the swap again.', upper(v_p.method)
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF p_received IS NULL OR jsonb_typeof(p_received) <> 'array' OR jsonb_array_length(p_received) NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'The swap''s stablecoins did not come through: check the swap again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_received) LOOP
    -- each test on its own, so a missing key reads as a refusal, never as NULL
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
       OR COALESCE(v_item ->> 'token', '') NOT IN ('USDC', 'USDT', 'PYUSD')
       OR jsonb_typeof(v_item -> 'amount') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'The swap''s stablecoins did not come through: check the swap again.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF (v_item ->> 'amount')::numeric <= 0 THEN
      RAISE EXCEPTION 'The swap''s stablecoins did not come through: check the swap again.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_total := v_total + (v_item ->> 'amount')::numeric;
  END LOOP;

  v_symbol := CASE v_p.method WHEN 'sol' THEN 'SOL' ELSE 'ETH' END;
  IF p_native_spent IS NOT NULL AND p_native_spent <= 0 THEN
    RAISE EXCEPTION 'The native amount spent must be above 0.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_old FROM public.payment_swaps s WHERE s.payment_id = p_payment_id;

  INSERT INTO public.payment_swaps AS s (payment_id, network, tx_hash, sent_tx_hash, wallet, native_symbol, native_spent,
                                         received, received_usd, recorded_by, recorded_at)
  VALUES (p_payment_id, v_p.method, v_hash, v_sent, v_w ->> 'address',
          CASE WHEN p_native_spent IS NULL THEN NULL ELSE v_symbol END, p_native_spent,
          p_received, round(v_total, 6), v_actor, now())
  ON CONFLICT ON CONSTRAINT payment_swaps_pkey DO UPDATE SET
    network = EXCLUDED.network, tx_hash = EXCLUDED.tx_hash, sent_tx_hash = EXCLUDED.sent_tx_hash, wallet = EXCLUDED.wallet,
    native_symbol = EXCLUDED.native_symbol, native_spent = EXCLUDED.native_spent,
    received = EXCLUDED.received, received_usd = EXCLUDED.received_usd,
    recorded_by = EXCLUDED.recorded_by, recorded_at = EXCLUDED.recorded_at
  RETURNING s.* INTO v_new;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('payment_swaps', p_payment_id::text, 'payment_swap_recorded', v_actor,
          CASE WHEN v_old.payment_id IS NULL THEN NULL ELSE to_jsonb(v_old) END,
          to_jsonb(v_new) || jsonb_build_object('order_id', v_order_id));

  RETURN QUERY
  SELECT v_new.payment_id, v_new.received_usd,
         COALESCE((SELECT array_agg(DISTINCT o.order_number ORDER BY o.order_number)
                   FROM public.payment_swaps s2
                   JOIN public.payments p2 ON p2.id = s2.payment_id
                   JOIN public.orders o ON o.id = p2.order_id
                   WHERE s2.tx_hash = v_new.tx_hash AND p2.order_id <> v_order_id), ARRAY[]::text[]);
END
$fn$;
COMMENT ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text) IS
  'Records (or replaces) the swap of a native-coin payment into a stablecoin, read on-chain by the order sheet against the order''s receiving wallet, with our own send when the swap was relayed; evidence only, audited (1790109400, 1790110100).';
REVOKE EXECUTE ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790110100_relayed_payment_swaps.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790110100_relayed_payment_swaps.sql');
