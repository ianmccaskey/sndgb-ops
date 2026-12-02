-- Shop orders: the carrier's tracking is read back onto a shop's shipments and
-- a delivered parcel marks its order delivered (Ian 2026-11-30, "Shippo
-- doesn't seem to track Shop orders"; again 2026-12-02, "all mine read in
-- transit still").
--
-- A shop's label is a row of storefront.store_shipments, bought on that
-- shop's OWN Shippo key. Nothing read its tracking back, so a shop order sat
-- at Shipped until someone pressed Mark delivered. P2 Collective Orders'
-- tracking job (its tools/sync-shop-tracking.ts, GitHub workflow
-- tracking-sync) polls Shippo server-side and calls the two functions here;
-- its Shop orders drawer reads the third.
--
--   storefront.shop_tracking_due(limit)       who is due, with the shop's key
--   storefront.shop_record_tracking(actor, shipment, status, substatus,
--                                   status_date, error)
--                                             stamps the snapshot; DELIVERED
--                                             moves the order shipped -> delivered
--   storefront.shop_shipment_tracking(seller, order)
--                                             the drawer's read
--
-- All three are owner-only, like every storefront.shop_* core function.
--
-- Numbered 1790106400: P2 Collective Orders b7163d2 called this migration
-- 1790106200, but it was never written to this folder and 1790106200 /
-- 1790106300 were taken by other work the next day.
--
-- Idempotent: re-running changes nothing.

-- ── 1. the snapshot columns ────────────────────────────────────────────────
-- tracking_status is Shippo's vocabulary; NULL = not polled yet or no scans
-- yet. tracking_error is the LAST poll's problem and sits beside the last
-- good snapshot (an error never blanks it).
ALTER TABLE storefront.store_shipments
  ADD COLUMN IF NOT EXISTS tracking_status      text,
  ADD COLUMN IF NOT EXISTS tracking_substatus   text,
  ADD COLUMN IF NOT EXISTS tracking_status_date timestamptz,
  ADD COLUMN IF NOT EXISTS tracking_checked_at  timestamptz,
  ADD COLUMN IF NOT EXISTS tracking_error       text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'storefront.store_shipments'::regclass
                    AND conname = 'store_shipments_tracking_status_check') THEN
    ALTER TABLE storefront.store_shipments
      ADD CONSTRAINT store_shipments_tracking_status_check CHECK (
        tracking_status IS NULL
        OR tracking_status IN ('PRE_TRANSIT', 'TRANSIT', 'DELIVERED', 'RETURNED', 'FAILURE', 'UNKNOWN'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'storefront.store_shipments'::regclass
                    AND conname = 'store_shipments_tracking_text_check') THEN
    ALTER TABLE storefront.store_shipments
      ADD CONSTRAINT store_shipments_tracking_text_check CHECK (
        (tracking_substatus IS NULL OR char_length(tracking_substatus) <= 80)
        AND (tracking_error IS NULL OR char_length(tracking_error) <= 500));
  END IF;
END
$$;

-- ── 2. who is due for a poll ───────────────────────────────────────────────
-- Every live, recorded USPS / UPS / FedEx / DHL shipment of a SHIPPED order of
-- an individual shop (member shops included; a paused shop's parcels still
-- travel, so they are not excluded), shipped within 120 days, whose shop has
-- a LIVE Shippo key (a test key reads only Shippo's mock numbers).
-- Least recently polled first. Throttle: 25 minutes; a shipment already
-- stamped DELIVERED whose order did not follow (its order's tracking is
-- another shipment) is looked at once a day; RETURNED / FAILURE are final.
-- Returns the shop's key: owner-only, never granted further.
DROP FUNCTION IF EXISTS storefront.shop_tracking_due(int);
CREATE FUNCTION storefront.shop_tracking_due(p_limit int)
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
     AND (sh.tracking_status IS NULL OR sh.tracking_status NOT IN ('RETURNED', 'FAILURE'))
     AND (sh.tracking_checked_at IS NULL
          OR sh.tracking_checked_at < now() - CASE WHEN sh.tracking_status = 'DELIVERED'
                                                   THEN interval '1 day' ELSE interval '25 minutes' END)
   ORDER BY sh.tracking_checked_at ASC NULLS FIRST, sh.id
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500))
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_tracking_due(int) FROM PUBLIC;

-- ── 3. record one poll ─────────────────────────────────────────────────────
-- Locks seller -> order -> shipment (the order the other shop_* writes take),
-- then re-reads. Zero rows = nothing written: the shipment was voided, or its
-- order is no longer Shipped (delivered or cancelled by hand since it was
-- listed), or it is not an individual shop's.
--
-- p_error non-blank: only tracking_error and tracking_checked_at move; the
-- last good status stays. Otherwise the snapshot is stamped (a "no scans yet"
-- answer keeps an earlier status rather than blanking it) and the error
-- cleared.
--
-- DELIVERED moves the order shipped -> delivered only while the order's own
-- carrier + tracking number are still this shipment's (a re-shipped order
-- follows its newest label), at the carrier's time clamped to
-- shipped_at … now. Audited 'delivered_by_tracking'.
DROP FUNCTION IF EXISTS storefront.shop_record_tracking(text, bigint, text, text, text, text);
CREATE FUNCTION storefront.shop_record_tracking(p_actor text, p_shipment_id bigint, p_status text,
                                                p_substatus text, p_status_date text, p_error text)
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
REVOKE EXECUTE ON FUNCTION storefront.shop_record_tracking(text, bigint, text, text, text, text) FROM PUBLIC;

-- ── 4. the drawer's read ───────────────────────────────────────────────────
-- The carrier's latest word for each recorded shipment of ONE order of this
-- shop. Statuses and times only — no key, no address.
DROP FUNCTION IF EXISTS storefront.shop_shipment_tracking(bigint, text);
CREATE FUNCTION storefront.shop_shipment_tracking(p_seller_id bigint, p_order_id text)
RETURNS TABLE (shipment_id bigint, store_order_id bigint, tracking_status text, tracking_substatus text,
               tracking_status_date timestamptz, tracking_checked_at timestamptz, tracking_error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT sh.id, sh.store_order_id, sh.tracking_status, sh.tracking_substatus,
         sh.tracking_status_date, sh.tracking_checked_at, sh.tracking_error
    FROM storefront.store_shipments sh
    JOIN storefront.store_orders o ON o.id = sh.store_order_id
   WHERE sh.store_order_id = storefront.shop_parse_id(p_order_id, 'order')
     AND sh.seller_id = p_seller_id AND o.seller_id = p_seller_id
     AND sh.recorded_at IS NOT NULL
   ORDER BY sh.id
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_shipment_tracking(bigint, text) FROM PUBLIC;
