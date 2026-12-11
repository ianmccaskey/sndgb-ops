-- 1790110300: a recorded swap COUNTS as what the native-coin payment was worth.
--
-- Ian 2026-12-11, after 2026-E2-215 (0.30600606 ETH, swapped to 440.045021
-- USDC): "is it possible to have swaps get the place of payments rather than
-- having to override?", then "Yes, build it" to the rules below. Until now a
-- swap (1790109400, 1790110100) was evidence only and the operator typed the
-- same figure into a Reconciliation override.
--
--  * Counting is the operator's confirmed click, never automatic: the order
--    sheet shows what the swap counts (payment_swap_preview) and passes that
--    figure back as record_payment_swap's eighth parameter, p_count_usd. The
--    function works the figure out again and refuses if it moved. NULL (the
--    Ops release in production before this one) records the swap shown only,
--    as before, and every swap recorded so far stays shown only.
--  * Only the customer's share counts (payment_swap_share): the stablecoins
--    the swap kept x the native coin this payment brought in / the native
--    coin the swap spent. One swap may convert several payments and some of
--    our own coin: each payment takes what it sent, as long as the swap still
--    has coin no other payment counted (payment_swaps.native_counted), so a
--    swap never counts more than it produced. A swap whose spend the chain
--    does not show counts nothing (an override says it).
--  * The payment itself carries it: status verified, amount_usd = the
--    stablecoins it brought in itself + the share, value_at_pay_usd = the
--    share (the column that always meant "the native coin's USD value", never
--    written until now). So recon, P&L, rail cards and p2collective.app's
--    Paid read it with no change. A standing override still wins over the sum
--    of payments. Removing the swap puts the payment back as the chain
--    verified it; remove_payment_swap takes what the operator saw it count,
--    and refuses if that changed (an Ops tab from before this file passes
--    nothing, so it removes only swaps shown only).
--  * payments_swap_guard (BEFORE INSERT OR UPDATE on payments), for every
--    writer: rejecting a payment drops the swap it counted (audited); its
--    money, coin, network and hash change no other way while a swap counts;
--    and a payment whose hash is a recorded swap of ours is never verified,
--    or the same dollars would count twice.
--  * Lock: one-bigint 42090, 'payment_swap_' || hash (both hashes of a relayed
--    swap, in hash order), after the order's 42001
--    and the wallet locks: a share is worked out, and a payment under a
--    swap's hash verified, one after the other across orders.

ALTER TABLE public.payment_swaps ADD COLUMN IF NOT EXISTS native_counted numeric(30, 9);
ALTER TABLE public.payment_swaps ADD COLUMN IF NOT EXISTS counted_usd numeric(12, 2);
ALTER TABLE public.payment_swaps DROP CONSTRAINT IF EXISTS payment_swaps_counted;
ALTER TABLE public.payment_swaps ADD CONSTRAINT payment_swaps_counted CHECK (
  (native_counted IS NULL AND counted_usd IS NULL)
  OR (native_counted IS NOT NULL AND counted_usd IS NOT NULL AND native_spent IS NOT NULL
      AND native_counted > 0 AND native_counted <= native_spent AND counted_usd > 0));
COMMENT ON TABLE public.payment_swaps IS
  'The organizers'' swap of a native-coin payment into a stablecoin, read on-chain against the order''s receiving wallet. counted_usd is what it counts as on that payment (payments.value_at_pay_usd); NULL = shown only. Written only by record_payment_swap / remove_payment_swap and dropped by payments_swap_guard (1790109400, 1790110300).';
COMMENT ON COLUMN public.payment_swaps.native_counted IS
  'The native coin of this swap the payment counted: what the customer sent, at most what the swap had left (1790110300).';
COMMENT ON COLUMN public.payment_swaps.counted_usd IS
  'What the swap counts as on this payment: received_usd x native_counted / native_spent. NULL = shown only (1790110300).';

-- The one rule of what a swap counts as on a payment: its share, or why none.
CREATE OR REPLACE FUNCTION public.payment_swap_share(
  p_payment_id bigint, p_tx_hash text, p_native_spent numeric, p_received_usd numeric
) RETURNS TABLE (native_counted numeric, count_usd numeric, refusal text)
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
  v_native numeric;
  v_method text;
  v_symbol text;
  v_dust numeric;
  v_hash text := btrim(COALESCE(p_tx_hash, ''));
  v_used numeric;
  v_orders text;
  v_left numeric;
BEGIN
  SELECT p.native_amount, p.method::text INTO v_native, v_method FROM public.payments p WHERE p.id = p_payment_id;
  v_symbol := CASE v_method WHEN 'sol' THEN 'SOL' ELSE 'ETH' END;
  v_dust := CASE v_method WHEN 'sol' THEN 0.005 ELSE 0.0005 END;
  IF v_method IS DISTINCT FROM 'sol' THEN v_hash := lower(v_hash); END IF;
  IF COALESCE(v_native, 0) <= 0 THEN
    RETURN QUERY SELECT NULL::numeric, NULL::numeric,
      format('This payment''s %s amount is not recorded, so a swap of it can''t be counted: set an override.', v_symbol);
    RETURN;
  END IF;
  IF COALESCE(p_native_spent, 0) <= 0 THEN
    RETURN QUERY SELECT NULL::numeric, NULL::numeric,
      format('The chain does not show how much %s this swap spent, so it can''t be counted: set an override.', v_symbol);
    RETURN;
  END IF;
  -- what other standing payments took of it; a swap recorded shown only stands for all its payment sent
  SELECT COALESCE(sum(COALESCE(s.native_counted, LEAST(p.native_amount, s.native_spent))), 0),
         string_agg(DISTINCT o.order_number, ', ' ORDER BY o.order_number)
    INTO v_used, v_orders
  FROM public.payment_swaps s
  JOIN public.payments p ON p.id = s.payment_id
  JOIN public.orders o ON o.id = p.order_id
  WHERE s.tx_hash = v_hash AND s.payment_id <> p_payment_id AND p.status <> 'rejected';
  v_left := p_native_spent - v_used;
  IF v_left <= v_dust THEN
    RETURN QUERY SELECT NULL::numeric, NULL::numeric,
      format('All the %s this swap spent is already recorded on %s, so none of it is left for this payment.', v_symbol, v_orders);
    RETURN;
  END IF;
  native_counted := round(LEAST(v_native, v_left), 9);
  count_usd := round(p_received_usd * native_counted / p_native_spent, 2);
  IF COALESCE(count_usd, 0) <= 0 THEN
    RETURN QUERY SELECT NULL::numeric, NULL::numeric, 'This swap comes to less than a cent for this payment: set an override.'::text;
    RETURN;
  END IF;
  RETURN NEXT;
END
$fn$;
COMMENT ON FUNCTION public.payment_swap_share(bigint, text, numeric, numeric) IS
  'What a swap counts as on a native-coin payment: the customer''s share of it, at most what no other payment counted, or the sentence saying why it counts nothing (1790110300).';

-- What the order sheet shows before the operator confirms.
CREATE OR REPLACE FUNCTION public.payment_swap_preview(
  p_payment_id bigint, p_tx_hash text, p_native_spent numeric, p_received_usd numeric
) RETURNS TABLE (count_usd numeric, native_counted numeric, refusal text, override_usd numeric,
                 due_usd numeric, received_after_usd numeric, status_after text)
LANGUAGE sql STABLE
AS $fn$
  SELECT sh.count_usd, sh.native_counted, sh.refusal, a.override_usd, a.due_usd, a.received_after_usd,
         CASE WHEN a.due_usd IS NULL OR sh.count_usd IS NULL THEN NULL
              WHEN abs(a.due_usd - a.received_after_usd) <= a.tolerance THEN 'matched'
              WHEN a.due_usd > a.received_after_usd THEN 'short'
              ELSE 'over' END
  FROM public.payment_swap_share(p_payment_id, p_tx_hash, p_native_spent, p_received_usd) sh
  LEFT JOIN LATERAL (
    SELECT r.override_usd, gb.reconcile_tolerance_usd AS tolerance,
           -- counting clears a write-off unless an override decides the order
           r.due_usd + CASE WHEN r.override_usd IS NULL THEN r.writeoff_usd ELSE 0 END AS due_usd,
           r.effective_received_usd + CASE WHEN r.override_usd IS NULL
             THEN COALESCE(sh.count_usd, 0)
                - COALESCE((SELECT s.counted_usd FROM public.payment_swaps s WHERE s.payment_id = p_payment_id), 0)
             ELSE 0 END AS received_after_usd
    FROM public.payments p
    JOIN public.v_order_reconciliation r ON r.order_id = p.order_id
    JOIN public.group_buys gb ON gb.id = r.group_buy_id
    WHERE p.id = p_payment_id
  ) a ON true
$fn$;
COMMENT ON FUNCTION public.payment_swap_preview(bigint, text, numeric, numeric) IS
  'What counting a swap on a payment would do to its order, for the operator to confirm (1790110300).';

-- The one write of what a swap counts as on its payment. Internal: only
-- record_payment_swap and remove_payment_swap call it, under 42001.
CREATE OR REPLACE FUNCTION public.set_payment_swap_value(p_payment_id bigint, p_stable_usd numeric, p_count_usd numeric)
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  PERFORM set_config('ops.payment_swap', 'on', true);
  UPDATE public.payments p SET
    amount_usd = p_stable_usd + COALESCE(p_count_usd, 0),
    value_at_pay_usd = p_count_usd,
    -- without the swap, back to what the chain check made of it: its own stablecoins, or coin to price
    status = CASE WHEN p_stable_usd + COALESCE(p_count_usd, 0) > 0 THEN 'verified' ELSE 'mismatch' END::public.payment_status
  WHERE p.id = p_payment_id AND p.status IN ('verified', 'mismatch');
  PERFORM set_config('ops.payment_swap', '', true);
END
$fn$;

CREATE OR REPLACE FUNCTION public.payments_swap_guard() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_swap public.payment_swaps%ROWTYPE;
  v_hash text;
  v_on text;
BEGIN
  IF current_setting('ops.payment_swap', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT * INTO v_swap FROM public.payment_swaps s WHERE s.payment_id = OLD.id AND s.counted_usd IS NOT NULL;
    IF FOUND THEN
      IF NEW.status IN ('rejected', 'pending') THEN
        -- the payment no longer stands, so nothing of it was swapped for this order
        DELETE FROM public.payment_swaps s WHERE s.payment_id = OLD.id;
        NEW.value_at_pay_usd := NULL;
        IF NEW.amount_usd = OLD.amount_usd THEN
          NEW.amount_usd := OLD.amount_usd - v_swap.counted_usd;
        END IF;
        INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
        VALUES ('payment_swaps', OLD.id::text, 'payment_swap_dropped', 'payment ' || NEW.status::text,
                to_jsonb(v_swap), jsonb_build_object('order_id', OLD.order_id));
      ELSIF (NEW.status, NEW.amount_usd, NEW.native_amount, NEW.native_symbol, NEW.value_at_pay_usd, NEW.method, NEW.tx_hash, NEW.order_id)
            IS DISTINCT FROM (OLD.status, OLD.amount_usd, OLD.native_amount, OLD.native_symbol, OLD.value_at_pay_usd, OLD.method, OLD.tx_hash, OLD.order_id) THEN
        RAISE EXCEPTION 'This payment counts our swap of its coin ($%): remove the swap first.', v_swap.counted_usd
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'verified' AND NEW.tx_hash IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.tx_hash IS DISTINCT FROM NEW.tx_hash) THEN
    v_hash := CASE WHEN NEW.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(NEW.tx_hash) ELSE btrim(NEW.tx_hash) END;
    PERFORM pg_advisory_xact_lock(hashtextextended('payment_swap_' || v_hash, 42090));
    SELECT o.order_number INTO v_on
    FROM public.payment_swaps s
    JOIN public.payments p ON p.id = s.payment_id
    JOIN public.orders o ON o.id = p.order_id
    WHERE s.tx_hash = v_hash OR s.sent_tx_hash = v_hash
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'This transaction is our own swap, recorded on order %: not a customer''s payment. Reject it (reason required).', v_on
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS payments_swap_guard ON public.payments;
CREATE TRIGGER payments_swap_guard BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_swap_guard();

DROP FUNCTION IF EXISTS public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text);
DROP FUNCTION IF EXISTS public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text, numeric);
CREATE FUNCTION public.record_payment_swap(
  p_payment_id bigint,
  p_tx_hash text,
  p_expected_wallet text,
  p_native_spent numeric,
  p_received jsonb,
  p_actor text,
  p_sent_tx_hash text DEFAULT NULL,
  -- what the operator confirmed it counts as; NULL = shown only
  p_count_usd numeric DEFAULT NULL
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
  v_count numeric := round(p_count_usd, 2);
  v_native_counted numeric;
  v_count_now numeric;
  v_refusal text;
  v_stable numeric;
  v_amount numeric;
BEGIN
  IF v_actor = '' THEN
    RAISE EXCEPTION 'Sign in again: a swap is recorded under your name.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.order_id INTO v_order_id FROM public.payments p WHERE p.id = p_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That payment is gone: reload the order.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock(42001, v_order_id::int);

  SELECT p.id, p.order_id, p.method::text AS method, p.status::text AS status, p.native_symbol, p.tx_hash,
         p.amount_usd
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

  IF v_count IS NOT NULL AND v_p.status = 'pending' THEN
    RAISE EXCEPTION 'Verify this payment first: a swap counts only once the chain shows what the customer sent.'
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

  -- the wallet the lookup read must still be the order's on this network
  v_w := public.lock_order_receiving_wallet(v_order_id, v_p.method);
  IF COALESCE(btrim(p_expected_wallet), '') = '' OR v_w ->> 'address' IS DISTINCT FROM btrim(p_expected_wallet) THEN
    RAISE EXCEPTION 'The order''s receiving wallet on % changed since the swap was read: check the swap again.', upper(v_p.method)
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- one swap may convert several orders' payments: whoever counts a share of it, or records a payment
  -- under its hash (payments_swap_guard), takes this key last and reads after it. A relayed swap has two
  -- hashes, taken in one order (Codex round 1)
  PERFORM pg_advisory_xact_lock(hashtextextended('payment_swap_' || k.h, 42090))
  FROM (SELECT x.h FROM unnest(ARRAY[v_hash, v_sent]) AS x(h) WHERE x.h IS NOT NULL ORDER BY x.h) k;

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

  -- a call that counts nothing (an Ops tab from before this file, above all) never takes back what an
  -- operator confirmed: removing the swap is its own step (Codex round 1)
  IF v_count IS NULL AND v_old.counted_usd IS NOT NULL THEN
    RAISE EXCEPTION 'This payment already counts a swap ($%): remove it first. If this tab has been open a while, reload it.', v_old.counted_usd
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF v_count IS NOT NULL THEN
    SELECT sh.native_counted, sh.count_usd, sh.refusal INTO v_native_counted, v_count_now, v_refusal
    FROM public.payment_swap_share(p_payment_id, v_hash, p_native_spent, round(v_total, 6)) sh;
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:tx_hash';
    END IF;
    IF v_count_now IS DISTINCT FROM v_count THEN
      RAISE EXCEPTION 'This swap now counts $% toward this order, not the $% you confirmed: check it again.', v_count_now, v_count
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;

  INSERT INTO public.payment_swaps AS s (payment_id, network, tx_hash, sent_tx_hash, wallet, native_symbol, native_spent,
                                         received, received_usd, native_counted, counted_usd, recorded_by, recorded_at)
  VALUES (p_payment_id, v_p.method, v_hash, v_sent, v_w ->> 'address',
          CASE WHEN p_native_spent IS NULL THEN NULL ELSE v_symbol END, p_native_spent,
          p_received, round(v_total, 6),
          v_native_counted, v_count, v_actor, now())
  ON CONFLICT ON CONSTRAINT payment_swaps_pkey DO UPDATE SET
    network = EXCLUDED.network, tx_hash = EXCLUDED.tx_hash, sent_tx_hash = EXCLUDED.sent_tx_hash, wallet = EXCLUDED.wallet,
    native_symbol = EXCLUDED.native_symbol, native_spent = EXCLUDED.native_spent,
    received = EXCLUDED.received, received_usd = EXCLUDED.received_usd,
    native_counted = EXCLUDED.native_counted, counted_usd = EXCLUDED.counted_usd,
    recorded_by = EXCLUDED.recorded_by, recorded_at = EXCLUDED.recorded_at
  RETURNING s.* INTO v_new;

  -- the payment counts its own stablecoins plus its share of the swap
  v_stable := v_p.amount_usd - COALESCE(v_old.counted_usd, 0);
  v_amount := v_stable + COALESCE(v_count, 0);
  IF v_count IS DISTINCT FROM v_old.counted_usd THEN
    PERFORM public.set_payment_swap_value(p_payment_id, v_stable, v_count);
    IF v_amount > v_p.amount_usd AND NOT EXISTS (SELECT 1 FROM public.payment_overrides ov WHERE ov.order_id = v_order_id) THEN
      -- money landed: a standing write-off no longer describes the order (as every other landing does)
      WITH gone AS (
        DELETE FROM public.order_writeoffs w WHERE w.order_id = v_order_id RETURNING w.id, w.amount_usd
      )
      INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
      SELECT 'order_writeoffs', gone.id::text, 'writeoff_auto_cleared', v_actor,
             jsonb_build_object('order_id', v_order_id, 'amount_usd', gone.amount_usd, 'trigger', 'swap_counted')
      FROM gone;
    END IF;
  END IF;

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
COMMENT ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text, numeric) IS
  'Records (or replaces) the swap of a native-coin payment into a stablecoin, read on-chain by the order sheet against the order''s receiving wallet, with our own send when the swap was relayed; with p_count_usd it counts the customer''s share as the payment''s value (1790109400, 1790110100, 1790110300).';

DROP FUNCTION IF EXISTS public.remove_payment_swap(bigint, text);
DROP FUNCTION IF EXISTS public.remove_payment_swap(bigint, text, numeric);
CREATE FUNCTION public.remove_payment_swap(
  p_payment_id bigint,
  p_actor text,
  -- what the swap counted as when the operator clicked Remove; NULL = shown only
  p_expected_counted_usd numeric DEFAULT NULL
) RETURNS TABLE (payment_id bigint)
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
  -- money an operator confirmed since this tab loaded is never taken back unseen (Codex round 2)
  IF v_old.counted_usd IS DISTINCT FROM p_expected_counted_usd THEN
    RAISE EXCEPTION 'This swap changed since you opened the order: it %. Reload the order, then remove it if you still want to.',
      CASE WHEN v_old.counted_usd IS NULL THEN 'no longer counts' ELSE 'now counts $' || v_old.counted_usd END
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_old.counted_usd IS NOT NULL THEN
    PERFORM public.set_payment_swap_value(p.id, p.amount_usd - v_old.counted_usd, NULL)
    FROM public.payments p WHERE p.id = p_payment_id;
  END IF;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('payment_swaps', p_payment_id::text, 'payment_swap_removed', v_actor,
          to_jsonb(v_old), jsonb_build_object('order_id', v_order_id));
  RETURN QUERY SELECT p_payment_id;
END
$fn$;
COMMENT ON FUNCTION public.remove_payment_swap(bigint, text, numeric) IS
  'Removes the swap recorded on a payment, and what it counted as the operator saw it, audited with what it said (1790109400, 1790110300).';

REVOKE EXECUTE ON FUNCTION public.payment_swap_share(bigint, text, numeric, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.payment_swap_preview(bigint, text, numeric, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.set_payment_swap_value(bigint, numeric, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.payments_swap_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_payment_swap(bigint, text, text, numeric, jsonb, text, text, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.remove_payment_swap(bigint, text, numeric) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790110300_swap_counts_as_payment.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790110300_swap_counts_as_payment.sql');
