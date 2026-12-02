-- Shop tracking: a poll's answer is recorded only against the carrier and
-- tracking number it was asked about (Codex review of 1790106400, 2026-12-02).
--
-- shop_tracking_due hands the job a shipment's carrier and number; the job
-- asks Shippo (up to ~20 s) and calls shop_record_tracking with the shipment
-- id alone. A manual shipment's tracking can be corrected in place in that
-- gap (the order row follows it), so a DELIVERED answer about the OLD number
-- would have delivered the order, and a RETURNED / FAILURE one would have
-- stopped the corrected number from ever being polled.
--
--   1. shop_record_tracking takes the polled carrier + tracking number and
--      writes nothing (zero rows) unless both are still the shipment's.
--   2. Changing a shipment's carrier or tracking number clears its tracking
--      snapshot, so the replacement number starts unpolled.
--
-- The 6-argument form from 1790106400 is dropped; its only caller (P2
-- Collective Orders tools/sync-shop-tracking.ts) moves to this one in the
-- same change. Idempotent: re-running changes nothing.

-- ── 1. a changed number forgets the old number's tracking ──────────────────
CREATE OR REPLACE FUNCTION storefront.store_shipments_tracking_reset() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.carrier IS DISTINCT FROM OLD.carrier OR NEW.tracking_number IS DISTINCT FROM OLD.tracking_number THEN
    NEW.tracking_status := NULL;
    NEW.tracking_substatus := NULL;
    NEW.tracking_status_date := NULL;
    NEW.tracking_checked_at := NULL;
    NEW.tracking_error := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.store_shipments_tracking_reset() FROM PUBLIC;

DROP TRIGGER IF EXISTS store_shipments_tracking_reset ON storefront.store_shipments;
CREATE TRIGGER store_shipments_tracking_reset BEFORE UPDATE ON storefront.store_shipments
  FOR EACH ROW EXECUTE FUNCTION storefront.store_shipments_tracking_reset();

-- ── 2. record one poll, bound to what was polled ───────────────────────────
-- As 1790106400, plus p_carrier / p_tracking_number: after the locks, a
-- shipment whose carrier or number is no longer the polled one returns zero
-- rows and nothing is written — not the status, not the error, not the
-- checked stamp — so the new number is polled on the next run.
DROP FUNCTION IF EXISTS storefront.shop_record_tracking(text, bigint, text, text, text, text);
DROP FUNCTION IF EXISTS storefront.shop_record_tracking(text, bigint, text, text, text, text, text, text);
CREATE FUNCTION storefront.shop_record_tracking(p_actor text, p_shipment_id bigint, p_carrier text,
                                                p_tracking_number text, p_status text, p_substatus text,
                                                p_status_date text, p_error text)
RETURNS TABLE (shipment_id bigint, order_number text, tracking_status text, order_status text, delivered boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
#variable_conflict use_column
DECLARE
  v_seller_id bigint; v_order_id bigint;
  v_kind storefront.seller_kind;
  v_o storefront.store_orders%ROWTYPE;
  v_sh storefront.store_shipments%ROWTYPE;
  v_status text := NULLIF(upper(btrim(COALESCE(p_status, ''))), '');
  v_sub text := NULLIF(left(btrim(COALESCE(p_substatus, '')), 80), '');
  v_err text := NULLIF(left(btrim(COALESCE(p_error, '')), 500), '');
  v_date timestamptz;
  v_delivered_at timestamptz;
  v_moved boolean := false;
BEGIN
  IF v_status IS NOT NULL AND v_status NOT IN ('PRE_TRANSIT', 'TRANSIT', 'DELIVERED', 'RETURNED', 'FAILURE', 'UNKNOWN') THEN
    RAISE EXCEPTION 'Unknown tracking status.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:status';
  END IF;
  IF btrim(COALESCE(p_status_date, '')) <> '' THEN
    BEGIN
      v_date := btrim(p_status_date)::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_date := NULL;   -- an unreadable date is no date; the status still counts
    END;
  END IF;

  SELECT sh.seller_id, sh.store_order_id INTO v_seller_id, v_order_id
    FROM storefront.store_shipments sh WHERE sh.id = p_shipment_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT s.kind INTO v_kind FROM storefront.sellers s WHERE s.id = v_seller_id FOR NO KEY UPDATE;   -- 1. seller
  IF v_kind IS DISTINCT FROM 'individual' THEN RETURN; END IF;

  SELECT * INTO v_o FROM storefront.store_orders o                                                 -- 2. order
   WHERE o.id = v_order_id AND o.seller_id = v_seller_id FOR UPDATE;
  IF NOT FOUND OR v_o.status <> 'shipped' THEN RETURN; END IF;

  SELECT * INTO v_sh FROM storefront.store_shipments sh                                            -- 3. shipment
   WHERE sh.id = p_shipment_id AND sh.seller_id = v_seller_id AND sh.store_order_id = v_order_id FOR UPDATE;
  IF NOT FOUND OR v_sh.cancelled_at IS NOT NULL OR v_sh.recorded_at IS NULL THEN RETURN; END IF;

  -- the answer is about the polled parcel; if the shipment is another parcel now, it says nothing
  IF v_sh.carrier IS DISTINCT FROM btrim(COALESCE(p_carrier, ''))
     OR v_sh.tracking_number IS DISTINCT FROM btrim(COALESCE(p_tracking_number, '')) THEN
    RETURN;
  END IF;

  IF v_err IS NOT NULL THEN
    UPDATE storefront.store_shipments sh
       SET tracking_error = v_err, tracking_checked_at = now()
     WHERE sh.id = v_sh.id;
    RETURN QUERY SELECT v_sh.id, v_o.order_number, v_sh.tracking_status, v_o.status::text, false;
    RETURN;
  END IF;

  UPDATE storefront.store_shipments sh
     SET tracking_status      = COALESCE(v_status, sh.tracking_status),
         tracking_substatus   = CASE WHEN v_status IS NULL THEN sh.tracking_substatus ELSE v_sub END,
         tracking_status_date = CASE WHEN v_status IS NULL THEN sh.tracking_status_date ELSE v_date END,
         tracking_checked_at  = now(),
         tracking_error       = NULL
   WHERE sh.id = v_sh.id;

  IF v_status = 'DELIVERED'
     AND v_o.carrier IS NOT DISTINCT FROM v_sh.carrier
     AND v_o.tracking_number IS NOT DISTINCT FROM v_sh.tracking_number THEN
    v_delivered_at := LEAST(now(), GREATEST(COALESCE(v_date, now()), COALESCE(v_o.shipped_at, v_sh.recorded_at)));
    UPDATE storefront.store_orders o SET status = 'delivered', delivered_at = v_delivered_at
     WHERE o.id = v_o.id AND o.seller_id = v_seller_id AND o.status = 'shipped';
    PERFORM storefront.shop_audit('storefront.store_orders', v_o.id, 'delivered_by_tracking', p_actor,
      jsonb_build_object('status', v_o.status),
      jsonb_build_object('status', 'delivered', 'delivered_at', v_delivered_at, 'shipment_id', v_sh.id,
                         'carrier', v_sh.carrier, 'carrier_status_date', v_date));
    v_moved := true;
  END IF;

  RETURN QUERY SELECT v_sh.id, v_o.order_number, COALESCE(v_status, v_sh.tracking_status),
                      CASE WHEN v_moved THEN 'delivered' ELSE v_o.status::text END, v_moved;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_record_tracking(text, bigint, text, text, text, text, text, text) FROM PUBLIC;
