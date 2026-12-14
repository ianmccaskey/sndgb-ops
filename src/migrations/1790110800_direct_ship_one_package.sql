-- 1790110800: a member's orders to one address leave the vendor as ONE
-- direct-ship package.
--
-- 2026-12-13, campaign 30 (Elora & More 2.0): one member's order and its
-- five add-on payments (2026-E2-001, 047, 138, 226, 268, 380; every line a
-- YUAN-TAI vendor-direct line) sat as six rows on Fulfillment's Direct ship
-- tab, each with its own "Vendor shipped". Ian: "Currently theres multiple
-- small ordered from the same person in direct ship in fulfillment. That
-- should all be one fulfillment order."
--
--  * Fulfillment's Direct ship tab now shows the orders that may share a box
--    (public.order_box_key, 1790109100: storefront orders of one member, one
--    campaign, one recipient name and address; never a ships-alone order,
--    1790109900) as ONE row, their kits summed per product, and its
--    "Vendor shipped" records each vendor's package across all of them.
--  * public.mark_direct_lines_shipped(lines, carrier, tracking, actor) is
--    that write: one vendor label (carrier + tracking, both optional,
--    tracking only with a carrier) on every line it names, across several
--    orders, all or nothing, written exactly as markOrderDirectFulfilled
--    writes one line (direct_fulfilled_at, no transfer, the vendor's carrier
--    and tracking, normalised the same way).
--      - `lines` is what the operator confirmed: [{id, qty, ship_to}], the
--        line's effective quantity and 'st' || md5(order_ship_to_key) of its order
--        as the dialog read them (getPackableItems). A line whose quantity
--        or whose order's recipient name or address changed since (an
--        import, a ship-to change by the member or Ops) refuses the whole
--        call, naming it, so the tracking is never recorded against another
--        destination or quantity than the one confirmed (Codex round 1).
--      - Every line must be an outstanding vendor-direct physical line
--        (direct_ship, not fulfilled, not removed, not digital) of a live
--        order; one that is not refuses the whole call, naming it, so one
--        package's tracking never lands on part of its lines (the anchored
--        rule of markOrderDirectFulfilled's chosen-lines mode).
--      - Lines of more than one order need one non-NULL order_box_key: a
--        package goes to one member at one name and address.
--      - Locks: 42001 on each order, ascending, each its own statement, then
--        every check and the write on a fresh snapshot (the order-item write
--        boundary every shipment path shares). No money gate, like the
--        one-order stamp: the vendor's shipping is a fact recorded, and the
--        Direct ship tab already lists only paid, unheld orders.
--      - Audited per order as 'direct_marked_fulfilled' (the row the
--        one-order action writes), plus `package_orders`, every order the
--        package carried.
--    Owner-only (EXECUTE revoked from PUBLIC). Undo stays the one-order
--    action's (an order's "Undo direct").

CREATE OR REPLACE FUNCTION public.mark_direct_lines_shipped(
  p_lines jsonb,
  p_carrier text,
  p_tracking text,
  p_actor text)
RETURNS TABLE (o_order_id bigint, o_order_number text, o_item_ids bigint[])
LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE
  v_ids bigint[];
  v_orders bigint[];
  v_oid bigint;
  v_found int;
  v_rows int;
  v_carrier text := NULLIF(lower(btrim(COALESCE(p_carrier, ''))), '');
  v_tracking text := NULLIF(regexp_replace(upper(btrim(COALESCE(p_tracking, ''))), '\s', '', 'g'), '');
  v_actor text := NULLIF(btrim(COALESCE(p_actor, '')), '');
  v_bad text;
  v_keys int;
  v_null_key boolean;
  v_n int;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Tick at least one line the vendor shipped.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  -- every element must be an object with a line id, the quantity and the
  -- ship-to digest the operator confirmed, each line once
  BEGIN
    SELECT array_agg(DISTINCT x.id ORDER BY x.id), count(*),
           bool_or(x.id IS NULL OR x.qty IS NULL OR NULLIF(btrim(x.ship_to), '') IS NULL)
      INTO v_ids, v_rows, v_null_key
      FROM jsonb_to_recordset(p_lines) AS x(id bigint, qty numeric, ship_to text);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range
                 OR invalid_parameter_value OR datatype_mismatch THEN
    v_ids := NULL;
  END;
  IF v_ids IS NULL OR v_null_key OR v_rows <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'This list of lines could not be read. Close and open it again.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Who is marking this is missing. Reload the page and try again.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tracking IS NOT NULL AND v_carrier IS NULL THEN
    RAISE EXCEPTION 'Enter the carrier for the tracking number, or clear the tracking number.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:carrier';
  END IF;

  -- the orders the lines belong to (a line never changes order)
  SELECT array_agg(DISTINCT oi.order_id ORDER BY oi.order_id), count(*)
    INTO v_orders, v_found
    FROM public.order_items oi
   WHERE oi.id = ANY (v_ids);
  IF v_orders IS NULL OR v_found <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'A line in this list no longer exists. Nothing was marked: close and open it again.'
      USING ERRCODE = 'no_data_found';
  END IF;

  -- the order-item write boundary, every order of the package, ascending
  FOREACH v_oid IN ARRAY v_orders LOOP
    PERFORM pg_advisory_xact_lock(42001, v_oid::int);
  END LOOP;

  -- from here every read is a fresh snapshot taken after the locks
  SELECT string_agg(o.order_number || ' ' || p.sku_code, ', ' ORDER BY o.order_number, p.sku_code)
    INTO v_bad
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.group_buy_products g ON g.id = oi.group_buy_product_id
    JOIN public.products p ON p.id = g.product_id
   WHERE oi.id = ANY (v_ids)
     AND NOT (oi.direct_ship
              AND oi.direct_fulfilled_at IS NULL
              AND oi.removed_at IS NULL
              AND NOT p.digital
              AND o.status NOT IN ('cancelled', 'refunded'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '% changed since this list loaded (already marked, no longer direct ship, removed, or its order cancelled). Nothing was marked: close and open it again.', v_bad
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- what the operator confirmed: each line's quantity ...
  SELECT string_agg(o.order_number || ' ' || p.sku_code
                    || ' (now ' || trim_scale(COALESCE(oi.qty_override, oi.qty))::text
                    || ', was ' || trim_scale(x.qty)::text || ')',
                    ', ' ORDER BY o.order_number, p.sku_code)
    INTO v_bad
    FROM jsonb_to_recordset(p_lines) AS x(id bigint, qty numeric, ship_to text)
    JOIN public.order_items oi ON oi.id = x.id
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.group_buy_products g ON g.id = oi.group_buy_product_id
    JOIN public.products p ON p.id = g.product_id
   WHERE COALESCE(oi.qty_override, oi.qty) <> x.qty;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'The quantity changed since this list loaded: %. Nothing was marked: close and open it again.', v_bad
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- ... and the recipient name and address it ships to
  SELECT string_agg(DISTINCT o.order_number, ', ' ORDER BY o.order_number)
    INTO v_bad
    FROM jsonb_to_recordset(p_lines) AS x(id bigint, qty numeric, ship_to text)
    JOIN public.order_items oi ON oi.id = x.id
    JOIN public.orders o ON o.id = oi.order_id
   WHERE 'st' || md5(public.order_ship_to_key(o)) <> btrim(x.ship_to);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'The ship-to of % changed since this list loaded. Nothing was marked: close and open it again to see where it goes now.', v_bad
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF cardinality(v_orders) > 1 THEN
    SELECT count(DISTINCT public.order_box_key(o)), bool_or(public.order_box_key(o) IS NULL)
      INTO v_keys, v_null_key
      FROM public.orders o
     WHERE o.id = ANY (v_orders);
    IF v_null_key OR v_keys <> 1 THEN
      RAISE EXCEPTION 'One vendor package goes to one member at one name and address, and these orders are not all that. Mark each order on its own.'
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;

  UPDATE public.order_items oi SET
    direct_fulfilled_at = now(),
    -- a manual mark is owned by no transfer (as markOrderDirectFulfilled)
    direct_fulfilled_transfer_id = NULL,
    direct_vendor_carrier = v_carrier,
    direct_vendor_tracking = v_tracking
   WHERE oi.id = ANY (v_ids)
     AND oi.direct_ship
     AND oi.direct_fulfilled_at IS NULL
     AND oi.removed_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'A line changed while it was being marked. Nothing was marked: close and open it again.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  SELECT 'order_items', oi.order_id::text, 'direct_marked_fulfilled', v_actor,
         jsonb_build_object('order_id', oi.order_id,
                            'item_ids', jsonb_agg(oi.id ORDER BY oi.id),
                            'fulfilled', true,
                            'vendor_carrier', v_carrier,
                            'vendor_tracking', v_tracking,
                            'package_orders', to_jsonb(v_orders))
    FROM public.order_items oi
   WHERE oi.id = ANY (v_ids)
   GROUP BY oi.order_id;

  RETURN QUERY
  SELECT o.id, o.order_number::text, array_agg(oi.id ORDER BY oi.id)
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
   WHERE oi.id = ANY (v_ids)
   GROUP BY o.id, o.order_number
   ORDER BY o.order_number;
END
$fn$;

COMMENT ON FUNCTION public.mark_direct_lines_shipped(jsonb, text, text, text) IS
  'One vendor direct-ship package (1790110800): stamps every named outstanding vendor-direct line as vendor shipped with one carrier + tracking, across a member''s orders to one name and address (one order_box_key), all or nothing, refused when a line''s quantity or its order''s ship-to differs from what the operator confirmed; 42001 per order ascending; audited per order.';

REVOKE EXECUTE ON FUNCTION public.mark_direct_lines_shipped(jsonb, text, text, text) FROM PUBLIC;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110800_direct_ship_one_package.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110800_direct_ship_one_package.sql');
