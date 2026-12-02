-- Shop tracking: an older answer never overwrites a newer one, and a
-- RETURNED / FAILURE shipment is looked at again once a day (Codex review of
-- 1790106500, 2026-12-02).
--
-- Two polls of the same shipment can overlap (a hand run beside the scheduled
-- one). If the one holding the OLDER carrier event recorded last, it replaced
-- the newer snapshot; had it been RETURNED / FAILURE, shop_tracking_due never
-- listed the shipment again, so nothing could correct it.
--
--   1. shop_record_tracking: an answer whose carrier event time is earlier
--      than the snapshot's — or that has no readable time while the snapshot
--      has one — only moves tracking_checked_at.
--   2. shop_tracking_due: RETURNED / FAILURE are polled once a day, like a
--      DELIVERED shipment whose order did not follow, instead of never. The
--      120-day window still ends it.
--
-- Same signatures as 1790106400 / 1790106500 (CREATE OR REPLACE keeps the
-- owner-only grant; the REVOKE is repeated). Idempotent.

CREATE OR REPLACE FUNCTION storefront.shop_tracking_due(p_limit int)
RETURNS TABLE (shipment_id bigint, store_order_id bigint, seller_id bigint,
               carrier text, tracking_number text, shippo_api_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT sh.id, sh.store_order_id, sh.seller_id, sh.carrier, sh.tracking_number, f.shippo_api_key
    FROM storefront.store_shipments sh
    JOIN storefront.store_orders o ON o.id = sh.store_order_id AND o.seller_id = sh.seller_id
    JOIN storefront.sellers s ON s.id = sh.seller_id
    JOIN storefront.seller_ship_from f ON f.seller_id = sh.seller_id
   WHERE sh.cancelled_at IS NULL
     AND sh.recorded_at IS NOT NULL
     AND sh.tracking_number IS NOT NULL
     AND sh.carrier IN ('USPS', 'UPS', 'FedEx', 'DHL')
     AND o.status = 'shipped'
     AND COALESCE(o.shipped_at, sh.recorded_at) > now() - interval '120 days'
     AND s.kind = 'individual'
     AND f.shippo_api_key LIKE 'shippo\_live\_%'
     AND (sh.tracking_checked_at IS NULL
          OR sh.tracking_checked_at < now() - CASE WHEN sh.tracking_status IN ('DELIVERED', 'RETURNED', 'FAILURE')
                                                   THEN interval '1 day' ELSE interval '25 minutes' END)
   ORDER BY sh.tracking_checked_at ASC NULLS FIRST, sh.id
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500))
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_tracking_due(int) FROM PUBLIC;

CREATE OR REPLACE FUNCTION storefront.shop_record_tracking(p_actor text, p_shipment_id bigint, p_carrier text,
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

  -- an answer older than the snapshot (an overlapping poll that finished
  -- late) changes nothing; nor does one with no readable carrier time once
  -- the snapshot has one, since it cannot be shown to be newer
  IF v_status IS NOT NULL AND v_sh.tracking_status_date IS NOT NULL
     AND (v_date IS NULL OR v_date < v_sh.tracking_status_date) THEN
    UPDATE storefront.store_shipments sh SET tracking_checked_at = now() WHERE sh.id = v_sh.id;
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
