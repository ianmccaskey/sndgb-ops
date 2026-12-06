-- 1790109400: the organizers' swap of a member's native-coin payment, shown
-- on that payment.
--
-- Ian 2026-12-06: a member paid order 2026-E2-036 in native SOL
-- (3.289041994 SOL), he swapped it to USDC (200.13 USDC, tx 5bsBX5…), and
-- "I want to be able to easily see the swap to confirm that money is in our
-- wallet". Ops never prices a native coin itself (the settled auto-reconcile
-- rule), and Verify never records a transaction our wallet signed, so the
-- swap had nowhere to go: pasted as a payment it sat pending for good.
--
-- A recorded swap is EVIDENCE on the payment row, nothing more: the swap
-- transaction, the native coin the receiving wallet spent in it and the
-- stablecoins it kept, read on-chain by the order sheet
-- (src/lib/verifyPayment.ts lookupSwap) against the order's receiving wallet
-- on the payment's network (public.order_receiving_wallets). What the order
-- RECEIVED is still the operator's Reconciliation override; no recon, P&L,
-- rail card, pass or assistant reads this table.
--
--  * public.payment_swaps: one swap per payment that brought in native ETH
--    or SOL. One swap may convert several payments (several members' coin
--    in one go), so the hash is not unique; the order sheet names the other
--    orders that share it.
--  * Written only by public.record_payment_swap (record or replace) and
--    public.remove_payment_swap, owner-only, each under the order's 42001
--    lock as its own statement, audited (payment_swap_recorded /
--    payment_swap_removed). The record re-proves that the wallet the lookup
--    read is still the order's receiving wallet on that network
--    (lock_order_receiving_wallet, as recordChainVerification does), and
--    refuses a hash that is a live payment on any order (a payment is the
--    customer's money; reject a swap pasted as one first) or that is the
--    payment's own hash.

CREATE TABLE IF NOT EXISTS public.payment_swaps (
  payment_id bigint PRIMARY KEY REFERENCES public.payments (id) ON DELETE CASCADE,
  network text NOT NULL CHECK (network IN ('eth', 'base', 'sol')),
  -- EVM hashes stored lower-case, Solana signatures as they are
  tx_hash text NOT NULL,
  -- the receiving wallet the swap was read against
  wallet text NOT NULL CHECK (btrim(wallet) <> ''),
  -- the native coin the wallet spent in the swap, when the chain shows it
  native_symbol text,
  native_spent numeric(30, 9),
  -- the stablecoins the wallet kept: [{token, amount}], largest first
  received jsonb NOT NULL,
  received_usd numeric(20, 6) NOT NULL CHECK (received_usd > 0),
  recorded_by text NOT NULL CHECK (btrim(recorded_by) <> ''),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_swaps_hash_shape CHECK (
    CASE network WHEN 'sol' THEN tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{64,90}$'
                 ELSE tx_hash ~ '^0x[0-9a-f]{64}$' END),
  CONSTRAINT payment_swaps_native CHECK (
    (native_symbol IS NULL AND native_spent IS NULL)
    OR (native_symbol = CASE network WHEN 'sol' THEN 'SOL' ELSE 'ETH' END AND native_spent > 0)),
  CONSTRAINT payment_swaps_received_shape CHECK (
    jsonb_typeof(received) = 'array' AND jsonb_array_length(received) BETWEEN 1 AND 3)
);
CREATE INDEX IF NOT EXISTS payment_swaps_tx_idx ON public.payment_swaps (tx_hash);
COMMENT ON TABLE public.payment_swaps IS
  'The organizers'' swap of a native-coin payment into a stablecoin, read on-chain against the order''s receiving wallet: evidence on the order sheet only, never counted (the override says what the order received). Written only by record_payment_swap / remove_payment_swap (1790109400).';

DROP FUNCTION IF EXISTS public.record_payment_swap(bigint, text, text, numeric, jsonb, text);
CREATE FUNCTION public.record_payment_swap(
  p_payment_id bigint,
  p_tx_hash text,
  p_expected_wallet text,
  p_native_spent numeric,
  p_received jsonb,
  p_actor text
) RETURNS TABLE (payment_id bigint, received_usd numeric, also_orders text[])
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor text := btrim(COALESCE(p_actor, ''));
  v_order_id bigint;
  v_p record;
  v_hash text := btrim(COALESCE(p_tx_hash, ''));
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

  v_own := CASE WHEN v_p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(v_p.tx_hash) ELSE btrim(COALESCE(v_p.tx_hash, '')) END;
  IF v_own = v_hash THEN
    RAISE EXCEPTION 'That is the customer''s payment itself: paste the transaction that swapped it.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:tx_hash';
  END IF;

  -- a hash that stands as a payment is a customer's money, never our swap
  SELECT o.order_number, p.status::text AS status INTO v_holder
  FROM public.payments p JOIN public.orders o ON o.id = p.order_id
  WHERE p.tx_hash IS NOT NULL AND p.status <> 'rejected'
    AND (CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END) = v_hash
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'This hash is a % payment on order %. If it is our swap, reject it there first (reason required), then record it here.',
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

  INSERT INTO public.payment_swaps AS s (payment_id, network, tx_hash, wallet, native_symbol, native_spent,
                                         received, received_usd, recorded_by, recorded_at)
  VALUES (p_payment_id, v_p.method, v_hash, v_w ->> 'address',
          CASE WHEN p_native_spent IS NULL THEN NULL ELSE v_symbol END, p_native_spent,
          p_received, round(v_total, 6), v_actor, now())
  ON CONFLICT ON CONSTRAINT payment_swaps_pkey DO UPDATE SET
    network = EXCLUDED.network, tx_hash = EXCLUDED.tx_hash, wallet = EXCLUDED.wallet,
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
COMMENT ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text) IS
  'Records (or replaces) the swap of a native-coin payment into a stablecoin, read on-chain by the order sheet against the order''s receiving wallet; evidence only, audited (1790109400).';

DROP FUNCTION IF EXISTS public.remove_payment_swap(bigint, text);
CREATE FUNCTION public.remove_payment_swap(p_payment_id bigint, p_actor text)
RETURNS TABLE (payment_id bigint)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor text := btrim(COALESCE(p_actor, ''));
  v_order_id bigint;
  v_old public.payment_swaps%ROWTYPE;
BEGIN
  IF v_actor = '' THEN
    RAISE EXCEPTION 'Sign in again: a swap is removed under your name.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.order_id INTO v_order_id FROM public.payments p WHERE p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(42001, v_order_id::int);
  DELETE FROM public.payment_swaps s WHERE s.payment_id = p_payment_id RETURNING s.* INTO v_old;
  IF v_old.payment_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('payment_swaps', p_payment_id::text, 'payment_swap_removed', v_actor,
          to_jsonb(v_old), jsonb_build_object('order_id', v_order_id));
  RETURN QUERY SELECT p_payment_id;
END
$fn$;
COMMENT ON FUNCTION public.remove_payment_swap(bigint, text) IS
  'Removes the swap recorded on a payment, audited with what it said (1790109400).';

REVOKE EXECUTE ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.remove_payment_swap(bigint, text) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109400_payment_swaps.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109400_payment_swaps.sql');
