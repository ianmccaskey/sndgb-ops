-- 1790109300: the organizers correct the ship-to of a p2collective.app
-- group-buy order from Ops, once a payment is in, before any box exists for
-- it.
--
-- 2026-12-06: a member could neither change the address of an unpaid order
-- nor find how to cancel it. p2collective.app now lets a member change the
-- ship-to of an order with no payment in (p2collective-app c79e7b6,
-- lib/orders/place.ts updateOrderShipTo); once a payment is submitted the
-- ship-to is frozen for the member, and nobody could correct it: Ops'
-- setManualOrderAddress covers manual orders only, and Ops' copy of a
-- storefront order is overwritten by the import. So the write lands on
-- storefront.orders itself, through one owner-only function:
--
--  * public.correct_storefront_ship_to(order, expected version, name, phone,
--    street 1, street 2, city, state, ZIP, reason, actor): the order is the
--    Ops order (orders.id) of a p2collective.app order, matched as the import
--    proves it (raw_import's storefront id, same campaign, same number).
--    Locks: 42001 on the Ops order as its own statement, then the campaign
--    key 42010 the storefront places, edits and changes ship-tos under (a
--    placement picks the open order its kits join by address under it, and
--    an addition its lead), then the storefront order FOR UPDATE, then the
--    Ops order row FOR UPDATE (the row a direct-ship transfer draft locks
--    before it compares its quote to the order's address), then the buy's
--    import lease row (public.order_import_state) FOR SHARE.
--  * Refused while the buy's import lease is held (any token, a stale one
--    too): a run reads the storefront rows only after claiming the lease
--    (src/lib/orderImport.ts), so one in flight may have read the old
--    ship-to and would write it back over Ops' copy after this commits; a
--    claim made meanwhile waits on the shared row lock and reads the new
--    one. The Import BUTTON imports what its page pulled before the click,
--    so a pull older than the correction can still carry the old ship-to
--    into Ops' copy until the next look (the storefront order stays right).
--  * Inputs as the storefront's own ship-to form takes them
--    (p2collective-app lib/customers/ship-to.ts): recipient 2-80 characters,
--    phone blank or a 10-digit US number (kept as digits and +), street
--    3-120, street 2 up to 120, city 2-80, a state storefront.ship_state_ok
--    allows, a 5-digit ZIP or ZIP+4. The name's runs of spaces collapse to
--    one, as the import's mapper does.
--  * Compare-and-set: expected version is public.storefront_ship_to_version
--    of the ship-to the operator's form loaded (getStorefrontShipTo); a
--    ship-to changed since (the member, another tab) refuses.
--  * Refused while public.storefront_ship_to_blocked(order) says why: the
--    order is cancelled (here or there); any box here carries it (a
--    shipments row through shipment_orders, draft or finalized, that is not
--    cancelled: a cancelled box carries nothing); a direct-ship transfer was
--    made for one of its lines (its label carries the address); a line
--    already shipped direct; or the order is one part of an order paid in
--    parts (1790109200: the parts share one box and one shipping charge, so
--    one is never moved apart from the others). The parts check runs only
--    once 1790109200 is applied (dynamic SQL, so this file applies before or
--    after it).
--  * Refused when the new state takes another outside-the-lower-48 surcharge
--    than the old (storefront.remote_shipping_usd): that re-prices the order,
--    and this correction never touches money. With no payment in, the member
--    re-prices it on p2collective.app; otherwise the order is cancelled and
--    placed again. Within one region the surcharge stays exactly what the
--    order carries, so the write marks storefront.ship_region = 'remote-10'
--    (the 1790107000 rollback floor, which the storefront's own ship-to
--    change sets the same way) and orders_remote_shipping checks it again;
--    the mark is put back as it was right after.
--  * Writes the recipient, phone and address only (never shipping, speed,
--    credit or status, so no pricing trigger is touched) on the storefront
--    order AND on Ops' copy, the same values the import's mapper would write:
--    Fulfillment, the shared-box key and a direct-ship quote's address check
--    read the new address the moment this commits, and the import (whose
--    digest moved) writes the same values again on its next look.
--  * Audited 'storefront_ship_to_corrected' on the Ops order with the
--    storefront order, the reason and WHICH fields changed, never an address
--    value. Nothing to change answers changed = false and writes nothing.

-- ---------------------------------------------------------------------------
-- The version a form loaded
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.storefront_ship_to_version(
  p_name text, p_phone text, p_line1 text, p_line2 text, p_city text, p_state text, p_postal text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  -- 'v' first: a version token is never numeric-looking (src/actions/AGENTS.md)
  SELECT 'v' || md5(jsonb_build_array(p_name, p_phone, p_line1, p_line2, p_city, p_state, p_postal)::text)
$$;
COMMENT ON FUNCTION public.storefront_ship_to_version(text, text, text, text, text, text, text) IS
  'A storefront order''s recipient, phone and address as one compare-and-set token (1790109300): what getStorefrontShipTo hands the form and correct_storefront_ship_to compares.';

-- ---------------------------------------------------------------------------
-- Why an order's ship-to can't be corrected now (NULL: it can)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.storefront_ship_to_blocked(p_order_id bigint)
RETURNS text
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
  v_number    text;
  v_gb        bigint;
  v_status    text;
  v_source    text;
  v_sf_txt    text;
  v_sf_id     bigint;
  v_sf_status text;
  v_drafts    text;
  v_boxes     text;
  v_transfers text;
  v_direct    boolean;
  v_has_parts boolean;
  v_parts     text;
BEGIN
  SELECT o.order_number, o.group_buy_id, o.status::text, o.raw_import->>'source', o.raw_import->>'storefront_order_id'
    INTO v_number, v_gb, v_status, v_source, v_sf_txt
  FROM public.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RETURN 'That order was not found.';
  END IF;
  IF v_source IS DISTINCT FROM 'storefront' THEN
    RETURN format('Order %s was not placed on p2collective.app, so its ship-to is not corrected here.', v_number);
  END IF;
  SELECT so.id, so.status::text INTO v_sf_id, v_sf_status
  FROM storefront.orders so
  WHERE so.id::text = v_sf_txt AND so.group_buy_id = v_gb AND so.order_number = v_number;
  IF NOT FOUND THEN
    RETURN format('Order %s''s p2collective.app order was not found in the same buy under the same number.', v_number);
  END IF;
  IF v_sf_status = 'cancelled' OR v_status IN ('cancelled', 'refunded') THEN
    RETURN format('Order %s is cancelled, so it ships nowhere.', v_number);
  END IF;

  -- every box that carries it, shared ones too (1790109100); a cancelled box carries nothing
  SELECT string_agg('#' || s.id, ', ' ORDER BY s.id) FILTER (WHERE s.finalized_at IS NULL),
         string_agg('#' || s.id, ', ' ORDER BY s.id) FILTER (WHERE s.finalized_at IS NOT NULL)
    INTO v_drafts, v_boxes
  FROM public.shipment_orders sor
  JOIN public.shipments s ON s.id = sor.shipment_id
  WHERE sor.order_id = p_order_id AND s.cancelled_at IS NULL;
  IF v_boxes IS NOT NULL THEN
    RETURN format('Order %s is already in box %s here, and a label carries the address it has now. Cancel that box in the Ship dialog first (if it has not gone out), then correct the ship-to.', v_number, v_boxes);
  END IF;
  IF v_drafts IS NOT NULL THEN
    RETURN format('Order %s has a box being made here (draft %s), quoted for the address it has now. Discard the draft in the Ship dialog first, then correct the ship-to.', v_number, v_drafts);
  END IF;

  -- a direct line's own transfer (drafted or sent) carries the address in its quote
  SELECT string_agg('#' || t.id, ', ' ORDER BY t.id) INTO v_transfers
  FROM public.transfers t
  JOIN public.order_items oi ON oi.id = t.direct_order_item_id
  WHERE oi.order_id = p_order_id;
  IF v_transfers IS NOT NULL THEN
    RETURN format('A line of order %s ships direct and already has transfer %s, made for the address it has now, so its ship-to can''t be corrected here.', v_number, v_transfers);
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = p_order_id AND oi.direct_fulfilled_at IS NOT NULL)
    INTO v_direct;
  IF v_direct THEN
    RETURN format('Part of order %s already shipped direct to the address it has now, so its ship-to can''t be corrected here.', v_number);
  END IF;

  -- an order paid in parts (1790109200), once that file is applied
  IF to_regprocedure('storefront.order_has_parts(bigint,bigint)') IS NOT NULL THEN
    EXECUTE $q$
      SELECT storefront.order_has_parts(me.id, me.adds_to_order_id),
             (SELECT string_agg(o.order_number, ', ' ORDER BY o.placed_at, o.id)
                FROM storefront.orders o
               WHERE o.status <> 'cancelled' AND o.id <> me.id
                 AND (o.id = COALESCE(me.adds_to_order_id, me.id) OR o.adds_to_order_id = COALESCE(me.adds_to_order_id, me.id)))
        FROM storefront.orders me
       WHERE me.id = $1
    $q$ INTO v_has_parts, v_parts USING v_sf_id;
    IF v_has_parts THEN
      RETURN format('Order %s is one part of a bigger order%s that ships in one box with its shipping charged once, so its ship-to can''t be corrected here on its own.',
                    v_number, CASE WHEN v_parts IS NULL THEN '' ELSE ' (with ' || v_parts || ')' END);
    END IF;
  END IF;
  RETURN NULL;
END
$fn$;
COMMENT ON FUNCTION public.storefront_ship_to_blocked(bigint) IS
  'Why the ship-to of a p2collective.app order (by Ops order id) can''t be corrected now, as one sentence; NULL when it can (1790109300). correct_storefront_ship_to refuses with it after its locks; getStorefrontShipTo shows it before the form.';

-- ---------------------------------------------------------------------------
-- The correction
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.correct_storefront_ship_to(
  p_order_id bigint,
  p_expected_version text,
  p_name text,
  p_phone text,
  p_line1 text,
  p_line2 text,
  p_city text,
  p_state text,
  p_postal text,
  p_reason text,
  p_actor text)
RETURNS TABLE (ship_to_order text, ship_to_changed boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor   text := NULLIF(btrim(COALESCE(p_actor, '')), '');
  v_reason  text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_name    text := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  v_phone_in text := btrim(COALESCE(p_phone, ''));
  v_phone   text;
  v_line1   text := btrim(COALESCE(p_line1, ''));
  v_line2   text := NULLIF(btrim(COALESCE(p_line2, '')), '');
  v_city    text := btrim(COALESCE(p_city, ''));
  v_state   text := upper(btrim(COALESCE(p_state, '')));
  v_postal  text := btrim(COALESCE(p_postal, ''));
  v_number  text;
  v_gb      bigint;
  v_source  text;
  v_sf_txt  text;
  v_sf      storefront.orders%ROWTYPE;
  v_block   text;
  v_leased  boolean;
  v_lease   text;
  v_mark    text;
  v_changed jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Sign in to Ops first: a ship-to correction names who made it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Say why the ship-to is being corrected.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Keep the reason under 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  -- the storefront's own ship-to form (p2collective-app lib/customers/ship-to.ts)
  IF length(v_name) < 2 OR length(v_name) > 80 THEN
    RAISE EXCEPTION 'Enter the recipient''s name (2 to 80 characters).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:name';
  END IF;
  v_phone := regexp_replace(v_phone_in, '[^0-9+]', '', 'g');
  IF length(v_phone_in) > 32 OR (v_phone <> '' AND v_phone !~ '^\+?1?[0-9]{10}$') THEN
    RAISE EXCEPTION 'Enter a 10-digit US phone number, or leave it blank.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:phone';
  END IF;
  v_phone := NULLIF(v_phone, '');
  IF length(v_line1) < 3 OR length(v_line1) > 120 THEN
    RAISE EXCEPTION 'Enter the street address (3 to 120 characters).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:street1';
  END IF;
  IF length(COALESCE(v_line2, '')) > 120 THEN
    RAISE EXCEPTION 'Keep the second address line under 120 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:street2';
  END IF;
  IF length(v_city) < 2 OR length(v_city) > 80 THEN
    RAISE EXCEPTION 'Enter the city (2 to 80 characters).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:city';
  END IF;
  IF v_state = '' OR NOT storefront.ship_state_ok(v_state) THEN
    RAISE EXCEPTION 'Pick a US state or territory by its 2-letter code: orders ship to US addresses only.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:state';
  END IF;
  IF v_postal !~ '^[0-9]{5}(-[0-9]{4})?$' THEN
    RAISE EXCEPTION 'Enter a 5-digit ZIP (or ZIP+4).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:zip';
  END IF;

  PERFORM pg_advisory_xact_lock(42001, p_order_id::int);

  SELECT o.order_number, o.group_buy_id, o.raw_import->>'source', o.raw_import->>'storefront_order_id'
    INTO v_number, v_gb, v_source, v_sf_txt
  FROM public.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_source IS DISTINCT FROM 'storefront' THEN
    RAISE EXCEPTION 'Order % was not placed on p2collective.app, so its ship-to is not corrected here.', v_number USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- the campaign key the storefront places, edits and changes ship-tos under (p2collective-app lib/orders/place.ts)
  PERFORM pg_advisory_xact_lock(42010, v_gb::int);

  SELECT so.* INTO v_sf
  FROM storefront.orders so
  WHERE so.id::text = v_sf_txt AND so.group_buy_id = v_gb AND so.order_number = v_number
  FOR UPDATE OF so;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order %''s p2collective.app order was not found in the same buy under the same number.', v_number USING ERRCODE = 'no_data_found';
  END IF;
  -- Ops' copy next: a direct-ship transfer draft locks this row before it compares its quote to the address
  PERFORM 1 FROM public.orders o WHERE o.id = p_order_id FOR UPDATE OF o;

  -- no import of this buy may be in flight: a run reads the storefront rows after it claims the lease
  -- (src/lib/orderImport.ts), so one that read the old ship-to would write it back over Ops' copy after this
  -- commits. Held FOR SHARE, a claim made now waits for this commit and reads the new ship-to. Any token
  -- counts, a stale one too: its holder may still renew and write (the pass takes it over within minutes).
  -- (the row is locked whatever its token: a claim takes it FOR UPDATE)
  INSERT INTO public.order_import_state (group_buy_id) VALUES (v_gb) ON CONFLICT (group_buy_id) DO NOTHING;
  SELECT st.lease_token IS NOT NULL, st.lease_holder INTO v_leased, v_lease
  FROM public.order_import_state st
  WHERE st.group_buy_id = v_gb
  FOR SHARE OF st;
  IF v_leased THEN
    RAISE EXCEPTION 'An import of this buy is running right now (%), and it may carry order %''s old ship-to back. Try again in a minute.',
      COALESCE(v_lease, 'another run'), v_number
      USING ERRCODE = 'lock_not_available';
  END IF;

  v_block := public.storefront_ship_to_blocked(p_order_id);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF p_expected_version IS DISTINCT FROM public.storefront_ship_to_version(
       v_sf.contact_name, v_sf.contact_phone, v_sf.address_line1, v_sf.address_line2, v_sf.city, v_sf.state_code, v_sf.postal_code) THEN
    RAISE EXCEPTION 'Order %''s ship-to changed since this form loaded it (on p2collective.app or in another tab). Reload it and check before correcting.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- moving into or out of Alaska, Hawaii or a US territory re-prices the order: never here
  IF storefront.remote_shipping_usd(v_state) <> storefront.remote_shipping_usd(v_sf.state_code) THEN
    RAISE EXCEPTION 'Moving order % from % to % changes its shipping (Alaska, Hawaii and the US territories add $10), and a correction never re-prices an order. With no payment in yet, the member can change the ship-to on p2collective.app and confirm the new total; otherwise cancel the order and place it again.',
      v_number, v_sf.state_code, v_state
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:state';
  END IF;

  SELECT COALESCE(jsonb_agg(u.f) FILTER (WHERE u.f IS NOT NULL), '[]'::jsonb) INTO v_changed
  FROM unnest(ARRAY[
    CASE WHEN v_name IS DISTINCT FROM v_sf.contact_name THEN 'recipient' END,
    CASE WHEN v_phone IS DISTINCT FROM v_sf.contact_phone THEN 'phone' END,
    CASE WHEN v_line1 IS DISTINCT FROM v_sf.address_line1 THEN 'street1' END,
    CASE WHEN v_line2 IS DISTINCT FROM v_sf.address_line2 THEN 'street2' END,
    CASE WHEN v_city IS DISTINCT FROM v_sf.city THEN 'city' END,
    CASE WHEN v_state IS DISTINCT FROM v_sf.state_code THEN 'state' END,
    CASE WHEN v_postal IS DISTINCT FROM v_sf.postal_code THEN 'zip' END
  ]) AS u(f);
  IF jsonb_array_length(v_changed) = 0 THEN
    RETURN QUERY SELECT v_number, false;
    RETURN;
  END IF;

  -- the surcharge stays exactly what the region takes (checked above, and by orders_remote_shipping again)
  v_mark := current_setting('storefront.ship_region', true);
  PERFORM set_config('storefront.ship_region', 'remote-10', true);
  UPDATE storefront.orders so
     SET contact_name = v_name, contact_phone = v_phone,
         address_line1 = v_line1, address_line2 = v_line2, city = v_city, state_code = v_state, postal_code = v_postal
   WHERE so.id = v_sf.id;
  PERFORM set_config('storefront.ship_region', COALESCE(v_mark, ''), true);

  -- Ops' copy, as the import's mapper (src/lib/mapStorefrontOrder.ts) would write it
  UPDATE public.orders o
     SET contact_name = v_name, contact_phone = v_phone,
         address_line1 = v_line1, address_line2 = v_line2, city = v_city, state_code = v_state, postal_code = v_postal
   WHERE o.id = p_order_id;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('orders', p_order_id::text, 'storefront_ship_to_corrected', v_actor,
          jsonb_build_object('order_number', v_number, 'storefront_order_id', v_sf.id,
                             'changed', v_changed, 'reason', v_reason));

  RETURN QUERY SELECT v_number, true;
END
$fn$;
COMMENT ON FUNCTION public.correct_storefront_ship_to(bigint, text, text, text, text, text, text, text, text, text, text) IS
  'Ops corrects the recipient, phone and address of a p2collective.app group-buy order with no box yet, on the storefront order and Ops'' copy, within one shipping region, compare-and-set, audited without the address (1790109300).';

REVOKE EXECUTE ON FUNCTION public.correct_storefront_ship_to(bigint, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.storefront_ship_to_blocked(bigint) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109300_storefront_ship_to_correction.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109300_storefront_ship_to_correction.sql');
