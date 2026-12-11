-- 1790110500: a member changes the ship-to of a placed p2collective.app
-- group-buy order themselves until the organizers box it, and every payment
-- of an order paid in parts changes with it.
--
-- 2026-12-11, order 2026-E2-118: a member changed the name on his account
-- after paying and expected his order to follow. It can't: an order keeps the
-- ship-to it was placed with, and once a payment is in only Ops' "Correct
-- ship-to" (1790109300) could change it. Five more paid orders still carried
-- the first name or username their members had when ordering. Asked how
-- members should update a paid order, Ian chose "Self-serve until boxed".
--
--  * storefront.order_ship_to_set(order, expected version, name, phone,
--    street 1, street 2, city, state, ZIP, member, actor, reason) is the ONE
--    writer of a placed order's ship-to. p2collective.app's order page calls
--    it with the member from the session (p2collective-app
--    lib/orders/placed-ship-to.ts); Ops' public.correct_storefront_ship_to
--    keeps its signature and calls it with the organizer's name and reason.
--    A member's unpaid order on its own still changes through the
--    storefront's own updateOrderShipTo, which may re-price it.
--  * The order's group changes together: its lead and every live part
--    (1790109200), which share one name and address and ride in one box, so
--    a part is no longer refused on its own. Locks as the direct-ship switch
--    (1790109800): 42001 on each part's Ops order, ascending, each its own
--    statement; then 42010 on the campaign; the group read again and refused
--    if it moved; then the storefront orders FOR UPDATE, Ops' copies FOR
--    UPDATE, and the buy's import lease row FOR SHARE, refused while any
--    import holds it (1790109300's reason: a run in flight would write the
--    old ship-to back over Ops' copy).
--  * Refused as storefront.order_ship_to_blocked(order, member) says: the
--    order is cancelled; an order (or a part of it) that is not the member's
--    (read as not found); any part in a box here (draft or sent, not
--    cancelled), with a direct-ship transfer, or with a line already shipped
--    direct. The member's sentences send them to the organizers.
--  * Refused when the new state takes another outside-the-lower-48 surcharge
--    than the order's (that re-prices an order whose payment is in), and when
--    the ship-to changed since the form loaded it (compare-and-set on
--    public.storefront_ship_to_version of the order's own row).
--  * Writes the recipient, phone and address on every part that differs, the
--    storefront rows and Ops' copies, never money, speed or status. The
--    storefront rows are written under storefront.ship_region = 'remote-10'
--    (1790107000) and the new mark storefront.ship_to_group = 'together-1',
--    under which orders_addition_guard lets a part that can still be paid
--    change its name and address: every part changes in the one statement.
--    Both marks are put back as they were.
--  * Audited per part: 'ship_to_changed' on the storefront order (as the
--    storefront's own change writes it) and, on each Ops copy,
--    'storefront_ship_to_corrected' (organizers) or
--    'storefront_ship_to_changed' (member), with which fields changed and the
--    orders that moved together, never an address value.
--  * storefront.order_ship_to_state(order, member): the group's orders, the
--    order's version and why it can't change now (NULL: it can), for the
--    order page; Ops' order sheet reads the same through
--    public.storefront_ship_to_blocked, which keeps its signature.
--  * create_shipment_draft compares the recipient's name too when the Ship
--    dialog sends one in p_expected_to: the label carries the name the rate
--    was quoted with, and a name can now change between the quote and the
--    draft. The address-only form older Ops releases send is still accepted.

-- ---------------------------------------------------------------------------
-- 1) Why a placed order's ship-to can't change now (NULL: it can)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_ship_to_blocked(p_order_id bigint, p_member uuid)
RETURNS text
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
  v_number    text;
  v_status    text;
  v_owner     uuid;
  v_lead      bigint;
  v_foreign   boolean;
  v_ops       bigint[];
  v_gone      text;
  v_boxed     text;
  v_boxes     text;
  v_drafts    text;
  v_xfer_on   text;
  v_transfers text;
  v_direct    text;
BEGIN
  SELECT o.order_number, o.status::text, o.auth_user_id, COALESCE(o.adds_to_order_id, o.id)
    INTO v_number, v_status, v_owner, v_lead
  FROM storefront.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND OR (p_member IS NOT NULL AND v_owner IS DISTINCT FROM p_member) THEN
    RETURN 'That order was not found.';
  END IF;
  IF v_status = 'cancelled' THEN
    RETURN format('Order %s is cancelled, so it ships nowhere.', v_number);
  END IF;

  -- the group: the order's lead and its live parts (one name and address, one box)
  SELECT bool_or(p_member IS NOT NULL AND o.auth_user_id IS DISTINCT FROM p_member)
    INTO v_foreign
  FROM storefront.orders o
  WHERE o.status <> 'cancelled' AND (o.id = v_lead OR o.adds_to_order_id = v_lead);
  IF v_foreign THEN
    RETURN 'That order was not found.';
  END IF;

  -- the parts' Ops copies, matched as the import proves them
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.status <> 'cancelled' AND (so.id = v_lead OR so.adds_to_order_id = v_lead);
  v_ops := COALESCE(v_ops, '{}'::bigint[]);

  SELECT min(po.order_number) INTO v_gone
  FROM public.orders po
  WHERE po.id = ANY(v_ops) AND po.status::text IN ('cancelled', 'refunded');
  IF v_gone IS NOT NULL THEN
    RETURN format('Order %s is cancelled, so it ships nowhere.', v_gone);
  END IF;

  -- every box that carries a part, shared ones too (1790109100); a cancelled box carries nothing
  SELECT min(po.order_number),
         string_agg(DISTINCT '#' || s.id, ', ') FILTER (WHERE s.finalized_at IS NOT NULL),
         string_agg(DISTINCT '#' || s.id, ', ') FILTER (WHERE s.finalized_at IS NULL)
    INTO v_boxed, v_boxes, v_drafts
  FROM public.orders po
  JOIN public.shipment_orders sor ON sor.order_id = po.id
  JOIN public.shipments s ON s.id = sor.shipment_id AND s.cancelled_at IS NULL
  WHERE po.id = ANY(v_ops);
  IF v_boxes IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('Order %s is already packed, with a label for the address it has now, so its ship-to can''t change here. Message the organizers.', v_boxed)
      ELSE format('Order %s is already in box %s here, and a label carries the address it has now. Cancel that box in the Ship dialog first (if it has not gone out), then correct the ship-to.', v_boxed, v_boxes)
    END;
  END IF;
  IF v_drafts IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('The organizers are packing order %s right now, so its ship-to can''t change here. Message the organizers.', v_boxed)
      ELSE format('Order %s has a box being made here (draft %s), quoted for the address it has now. Discard the draft in the Ship dialog first, then correct the ship-to.', v_boxed, v_drafts)
    END;
  END IF;

  -- a direct line's own transfer (drafted or sent) carries the address in its quote
  SELECT min(po.order_number), string_agg(DISTINCT '#' || t.id, ', ')
    INTO v_xfer_on, v_transfers
  FROM public.orders po
  JOIN public.order_items oi ON oi.order_id = po.id
  JOIN public.transfers t ON t.direct_order_item_id = oi.id
  WHERE po.id = ANY(v_ops);
  IF v_transfers IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('Part of order %s ships direct from the vendor, and that shipment is already set up for the address it has now. Message the organizers.', v_xfer_on)
      ELSE format('A line of order %s ships direct and already has transfer %s, made for the address it has now, so its ship-to can''t be corrected here.', v_xfer_on, v_transfers)
    END;
  END IF;
  SELECT min(po.order_number) INTO v_direct
  FROM public.orders po
  WHERE po.id = ANY(v_ops)
    AND EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = po.id AND oi.direct_fulfilled_at IS NOT NULL);
  IF v_direct IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('Part of order %s already shipped direct from the vendor to the address it has now, so its ship-to can''t change here. Message the organizers.', v_direct)
      ELSE format('Part of order %s already shipped direct to the address it has now, so its ship-to can''t be corrected here.', v_direct)
    END;
  END IF;
  RETURN NULL;
END
$fn$;
COMMENT ON FUNCTION storefront.order_ship_to_blocked(bigint, uuid) IS
  'Why the ship-to of a placed p2collective.app order and every live part of it can''t change now (p_member = the member asking, NULL = the organizers), as one sentence; NULL when it can (1790110500). order_ship_to_set refuses with it after its locks.';

-- ---------------------------------------------------------------------------
-- 2) What the order page shows
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_ship_to_state(p_order_id bigint, p_member uuid)
RETURNS TABLE (orders text, version text, blocked text)
LANGUAGE sql STABLE
AS $$
  SELECT (SELECT string_agg(g.order_number, ', ' ORDER BY g.placed_at, g.id)
            FROM storefront.orders g
           WHERE g.status <> 'cancelled'
             AND (g.id = COALESCE(o.adds_to_order_id, o.id) OR g.adds_to_order_id = COALESCE(o.adds_to_order_id, o.id))),
         public.storefront_ship_to_version(o.contact_name, o.contact_phone, o.address_line1, o.address_line2,
                                           o.city, o.state_code, o.postal_code),
         storefront.order_ship_to_blocked(o.id, p_member)
  FROM storefront.orders o
  WHERE o.id = p_order_id AND (p_member IS NULL OR o.auth_user_id = p_member)
$$;
COMMENT ON FUNCTION storefront.order_ship_to_state(bigint, uuid) IS
  'A placed p2collective.app order''s ship-to state for the order page (p_member = the member; no row for an order that is not theirs): the orders that change together, the compare-and-set version of its ship-to, and why it can''t change now (NULL = it can) (1790110500).';

-- ---------------------------------------------------------------------------
-- 3) The change: members and organizers, every part together
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_ship_to_set(
  p_order_id bigint, p_expected_version text,
  p_name text, p_phone text, p_line1 text, p_line2 text, p_city text, p_state text, p_postal text,
  p_member uuid, p_actor text, p_reason text)
RETURNS TABLE (changed_orders text, changed boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor    text := NULLIF(btrim(COALESCE(p_actor, '')), '');
  v_reason   text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_name     text := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  v_phone_in text := btrim(COALESCE(p_phone, ''));
  v_phone    text;
  v_line1    text := btrim(COALESCE(p_line1, ''));
  v_line2    text := NULLIF(btrim(COALESCE(p_line2, '')), '');
  v_city     text := btrim(COALESCE(p_city, ''));
  v_state    text := upper(btrim(COALESCE(p_state, '')));
  v_postal   text := btrim(COALESCE(p_postal, ''));
  v_who      text;
  v_gb       bigint;
  v_lead     bigint;
  v_ids      bigint[];
  v_ids2     bigint[];
  v_ops      bigint[];
  v_ops2     bigint[];
  v_op       bigint;
  v_me       storefront.orders%ROWTYPE;
  v_leased   boolean;
  v_lease    text;
  v_block    text;
  v_orders   text;
  v_any      boolean;
  v_fields   jsonb;
  v_region   text;
  v_together text;
BEGIN
  IF p_member IS NULL AND v_actor IS NULL THEN
    RAISE EXCEPTION 'Sign in to Ops first: a ship-to correction names who made it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_member IS NULL AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Say why the ship-to is being corrected.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the reason under 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  v_who := COALESCE(p_member::text, v_actor);
  -- the storefront's own ship-to form (p2collective-app lib/customers/ship-to.ts), as 1790109300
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

  SELECT o.group_buy_id, COALESCE(o.adds_to_order_id, o.id) INTO v_gb, v_lead
  FROM storefront.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order was not found.' USING ERRCODE = 'no_data_found';
  END IF;

  -- the group and its Ops copies, read before any lock; both are read again under the locks
  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids
  FROM storefront.orders o
  WHERE o.status <> 'cancelled' AND (o.id = v_lead OR o.adds_to_order_id = v_lead);
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids, '{}'));

  -- 42001 on each part's Ops order, ascending, each its own statement (box writers and the import hold it)
  FOREACH v_op IN ARRAY COALESCE(v_ops, '{}'::bigint[]) LOOP
    PERFORM pg_advisory_xact_lock(42001, v_op::int);
  END LOOP;
  -- the campaign key the storefront places, edits and changes ship-tos under (p2collective-app lib/orders/place.ts)
  PERFORM pg_advisory_xact_lock(42010, v_gb::int);

  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids2
  FROM storefront.orders o
  WHERE o.status <> 'cancelled' AND (o.id = v_lead OR o.adds_to_order_id = v_lead);
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops2
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids2, '{}'));
  IF v_ids2 IS DISTINCT FROM v_ids OR v_ops2 IS DISTINCT FROM v_ops THEN
    RAISE EXCEPTION 'The order changed while its ship-to was being saved. Reload the page and try again.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- the rows: the storefront orders (the order itself too, should it be cancelled), then Ops' copies
  PERFORM 1 FROM storefront.orders o WHERE o.id = ANY(COALESCE(v_ids, '{}') || p_order_id) ORDER BY o.id FOR UPDATE OF o;
  PERFORM 1 FROM public.orders o WHERE o.id = ANY(COALESCE(v_ops, '{}')) ORDER BY o.id FOR UPDATE OF o;

  -- no import of this buy may be in flight: a run reads the storefront rows after it claims the lease
  -- (src/lib/orderImport.ts), so one that read the old ship-to would write it back over Ops' copy after this
  -- commits. Held FOR SHARE, a claim made now waits for this commit and reads the new ship-to. Any token counts,
  -- a stale one too: its holder may still renew and write (the pass takes it over within minutes).
  INSERT INTO public.order_import_state (group_buy_id) VALUES (v_gb) ON CONFLICT (group_buy_id) DO NOTHING;
  SELECT st.lease_token IS NOT NULL, st.lease_holder INTO v_leased, v_lease
  FROM public.order_import_state st
  WHERE st.group_buy_id = v_gb
  FOR SHARE OF st;
  SELECT * INTO v_me FROM storefront.orders o WHERE o.id = p_order_id;
  IF v_leased THEN
    IF p_member IS NOT NULL THEN
      RAISE EXCEPTION 'The organizers'' system is bringing this buy''s orders up to date right now. Try again in a minute.'
        USING ERRCODE = 'lock_not_available';
    END IF;
    RAISE EXCEPTION 'An import of this buy is running right now (%), and it may carry order %''s old ship-to back. Try again in a minute.',
      COALESCE(v_lease, 'another run'), v_me.order_number
      USING ERRCODE = 'lock_not_available';
  END IF;

  v_block := storefront.order_ship_to_blocked(p_order_id, p_member);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block USING ERRCODE = CASE WHEN v_block = 'That order was not found.' THEN 'no_data_found' ELSE 'object_not_in_prerequisite_state' END;
  END IF;

  IF p_expected_version IS DISTINCT FROM public.storefront_ship_to_version(
       v_me.contact_name, v_me.contact_phone, v_me.address_line1, v_me.address_line2, v_me.city, v_me.state_code, v_me.postal_code) THEN
    IF p_member IS NOT NULL THEN
      RAISE EXCEPTION 'This order''s ship-to changed since the page loaded it. Reload the page and check it before changing it.'
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RAISE EXCEPTION 'Order %''s ship-to changed since this form loaded it (on p2collective.app or in another tab). Reload it and check before correcting.', v_me.order_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- moving into or out of Alaska, Hawaii or a US territory re-prices the order: never here
  IF storefront.remote_shipping_usd(v_state) <> storefront.remote_shipping_usd(v_me.state_code) THEN
    IF p_member IS NOT NULL THEN
      RAISE EXCEPTION 'Moving order % from % to % changes its shipping (Alaska, Hawaii and the US territories add $10), and an order with a payment in isn''t re-priced here. Message the organizers.',
        v_me.order_number, v_me.state_code, v_state
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:state';
    END IF;
    RAISE EXCEPTION 'Moving order % from % to % changes its shipping (Alaska, Hawaii and the US territories add $10), and a correction never re-prices an order. With no payment in, the member can change the ship-to on p2collective.app and confirm the new total; otherwise cancel the order and place it again.',
      v_me.order_number, v_me.state_code, v_state
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:state';
  END IF;

  -- which fields change on the order asked about (the audit names fields, never a value), and whether any part differs
  SELECT COALESCE(jsonb_agg(u.f) FILTER (WHERE u.f IS NOT NULL), '[]'::jsonb) INTO v_fields
  FROM unnest(ARRAY[
    CASE WHEN v_name IS DISTINCT FROM v_me.contact_name THEN 'recipient' END,
    CASE WHEN v_phone IS DISTINCT FROM v_me.contact_phone THEN 'phone' END,
    CASE WHEN v_line1 IS DISTINCT FROM v_me.address_line1 THEN 'street1' END,
    CASE WHEN v_line2 IS DISTINCT FROM v_me.address_line2 THEN 'street2' END,
    CASE WHEN v_city IS DISTINCT FROM v_me.city THEN 'city' END,
    CASE WHEN v_state IS DISTINCT FROM v_me.state_code THEN 'state' END,
    CASE WHEN v_postal IS DISTINCT FROM v_me.postal_code THEN 'zip' END
  ]) AS u(f);
  SELECT string_agg(o.order_number, ', ' ORDER BY o.placed_at, o.id),
         bool_or((o.contact_name, o.contact_phone, o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code)
                 IS DISTINCT FROM (v_name, v_phone, v_line1, v_line2, v_city, v_state, v_postal))
    INTO v_orders, v_any
  FROM storefront.orders o
  WHERE o.id = ANY(v_ids);
  IF NOT COALESCE(v_any, false) THEN
    RETURN QUERY SELECT v_orders, false;
    RETURN;
  END IF;

  -- the surcharge stays exactly what the region takes (checked above, and by orders_remote_shipping again), and
  -- every part changes in this one statement (orders_addition_guard lets a payable part change only so)
  v_region := current_setting('storefront.ship_region', true);
  v_together := current_setting('storefront.ship_to_group', true);
  PERFORM set_config('storefront.ship_region', 'remote-10', true);
  PERFORM set_config('storefront.ship_to_group', 'together-1', true);
  UPDATE storefront.orders so
     SET contact_name = v_name, contact_phone = v_phone,
         address_line1 = v_line1, address_line2 = v_line2, city = v_city, state_code = v_state, postal_code = v_postal
   WHERE so.id = ANY(v_ids)
     AND (so.contact_name, so.contact_phone, so.address_line1, so.address_line2, so.city, so.state_code, so.postal_code)
         IS DISTINCT FROM (v_name, v_phone, v_line1, v_line2, v_city, v_state, v_postal);
  PERFORM set_config('storefront.ship_region', COALESCE(v_region, ''), true);
  PERFORM set_config('storefront.ship_to_group', COALESCE(v_together, ''), true);

  -- Ops' copies, as the import's mapper (src/lib/mapStorefrontOrder.ts) would write them: Fulfillment, the
  -- shared-box key and a direct-ship quote's address check read the new ship-to the moment this commits
  UPDATE public.orders o
     SET contact_name = v_name, contact_phone = v_phone,
         address_line1 = v_line1, address_line2 = v_line2, city = v_city, state_code = v_state, postal_code = v_postal
   WHERE o.id = ANY(COALESCE(v_ops, '{}'))
     AND (o.contact_name, o.contact_phone, o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code)
         IS DISTINCT FROM (v_name, v_phone, v_line1, v_line2, v_city, v_state, v_postal);

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  SELECT 'storefront.orders', o.id::text, 'ship_to_changed', v_who,
         jsonb_build_object('orderNumber', o.order_number, 'repriced', false,
                            'by', CASE WHEN p_member IS NULL THEN 'organizer' ELSE 'member' END,
                            'fields', v_fields, 'orders', v_orders, 'reason', v_reason)
  FROM storefront.orders o
  WHERE o.id = ANY(v_ids);
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  SELECT 'orders', po.id::text,
         CASE WHEN p_member IS NULL THEN 'storefront_ship_to_corrected' ELSE 'storefront_ship_to_changed' END, v_who,
         jsonb_build_object('order_number', po.order_number, 'storefront_order_id', so.id, 'changed', v_fields,
                            'by', CASE WHEN p_member IS NULL THEN 'organizer' ELSE 'member' END,
                            'orders', v_orders, 'reason', v_reason)
  FROM public.orders po
  JOIN storefront.orders so ON so.order_number = po.order_number AND so.group_buy_id = po.group_buy_id
                           AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE po.id = ANY(COALESCE(v_ops, '{}'));

  RETURN QUERY SELECT v_orders, true;
END
$fn$;
COMMENT ON FUNCTION storefront.order_ship_to_set(bigint, text, text, text, text, text, text, text, text, uuid, text, text) IS
  'The one writer of a placed p2collective.app order''s ship-to: the order and every live part of it at once, on the storefront and Ops'' copy, never re-pricing; the member (p_member, from the storefront''s session) until a box exists, the organizers (p_actor + p_reason) through correct_storefront_ship_to (1790110500).';

-- ---------------------------------------------------------------------------
-- 4) Ops' entry points keep their signatures and use the same rule
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.storefront_ship_to_blocked(p_order_id bigint)
RETURNS text
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
  v_number text;
  v_source text;
  v_sf     bigint;
BEGIN
  SELECT o.order_number, o.raw_import->>'source' INTO v_number, v_source
  FROM public.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RETURN 'That order was not found.';
  END IF;
  IF v_source IS DISTINCT FROM 'storefront' THEN
    RETURN format('Order %s was not placed on p2collective.app, so its ship-to is not corrected here.', v_number);
  END IF;
  v_sf := public.storefront_order_of(p_order_id);
  IF v_sf IS NULL THEN
    RETURN format('Order %s''s p2collective.app order was not found in the same buy under the same number.', v_number);
  END IF;
  RETURN storefront.order_ship_to_blocked(v_sf, NULL);
END
$fn$;
COMMENT ON FUNCTION public.storefront_ship_to_blocked(bigint) IS
  'Why the ship-to of a p2collective.app order (by Ops order id) can''t be corrected now, as one sentence; NULL when it can. Since 1790110500 the rule is storefront.order_ship_to_blocked, and a part of an order paid in parts changes with the others instead of being refused.';

CREATE OR REPLACE FUNCTION public.correct_storefront_ship_to(
  p_order_id bigint, p_expected_version text, p_name text, p_phone text, p_line1 text, p_line2 text,
  p_city text, p_state text, p_postal text, p_reason text, p_actor text)
RETURNS TABLE(ship_to_order text, ship_to_changed boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_number  text;
  v_source  text;
  v_sf      bigint;
  v_changed boolean;
BEGIN
  IF NULLIF(btrim(COALESCE(p_actor, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Sign in to Ops first: a ship-to correction names who made it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Say why the ship-to is being corrected.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  SELECT o.order_number, o.raw_import->>'source' INTO v_number, v_source
  FROM public.orders o
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_source IS DISTINCT FROM 'storefront' THEN
    RAISE EXCEPTION 'Order % was not placed on p2collective.app, so its ship-to is not corrected here.', v_number USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_sf := public.storefront_order_of(p_order_id);
  IF v_sf IS NULL THEN
    RAISE EXCEPTION 'Order %''s p2collective.app order was not found in the same buy under the same number.', v_number USING ERRCODE = 'no_data_found';
  END IF;
  SELECT r.changed INTO v_changed
  FROM storefront.order_ship_to_set(v_sf, p_expected_version, p_name, p_phone, p_line1, p_line2, p_city, p_state, p_postal,
                                    NULL, p_actor, p_reason) r;
  RETURN QUERY SELECT v_number, v_changed;
END
$fn$;
COMMENT ON FUNCTION public.correct_storefront_ship_to(bigint, text, text, text, text, text, text, text, text, text, text) IS
  'Ops'' "Correct ship-to" on the order sheet (1790109300), by Ops order id: since 1790110500 it resolves the p2collective.app order and runs storefront.order_ship_to_set as the organizer, which changes every live part of the order with it.';

-- ---------------------------------------------------------------------------
-- 5) orders_addition_guard: a payable part changes its name and address only
--    with every other part, in order_ship_to_set's one statement
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.orders_addition_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_lead storefront.orders%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.adds_to_order_id IS DISTINCT FROM OLD.adds_to_order_id THEN
      RAISE EXCEPTION 'An order stays part of the order it was placed into.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'order-group',
              DETAIL = format('order %s: adds_to_order_id %s -> %s', NEW.order_number, OLD.adds_to_order_id, NEW.adds_to_order_id);
    END IF;
    -- a linked order that can still be paid keeps the name and address its parts share (the deletion scrub
    -- touches only cancelled and finished orders)
    IF OLD.status IN ('unpaid', 'payment_submitted')
       -- ...except in order_ship_to_set, which changes every part in one statement (1790110500)
       AND current_setting('storefront.ship_to_group', true) IS DISTINCT FROM 'together-1'
       AND storefront.order_ship_to_key(NEW.contact_name, NEW.address_line1, NEW.address_line2, NEW.city, NEW.state_code, NEW.postal_code)
           IS DISTINCT FROM storefront.order_ship_to_key(OLD.contact_name, OLD.address_line1, OLD.address_line2, OLD.city, OLD.state_code, OLD.postal_code)
       AND storefront.order_has_parts(NEW.id, NEW.adds_to_order_id) THEN
      RAISE EXCEPTION 'This order is part of a bigger order going to its address, so its ship-to can''t change. Cancel it and place it again to send it somewhere else.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:shipTo';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.adds_to_order_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_lead FROM storefront.orders WHERE id = NEW.adds_to_order_id;
  IF NOT FOUND OR v_lead.adds_to_order_id IS NOT NULL OR v_lead.id = NEW.id
     OR v_lead.group_buy_id <> NEW.group_buy_id
     OR NEW.auth_user_id IS NULL OR v_lead.auth_user_id IS DISTINCT FROM NEW.auth_user_id
     OR storefront.order_ship_to_key(NEW.contact_name, NEW.address_line1, NEW.address_line2, NEW.city, NEW.state_code, NEW.postal_code)
        IS DISTINCT FROM storefront.order_ship_to_key(v_lead.contact_name, v_lead.address_line1, v_lead.address_line2, v_lead.city, v_lead.state_code, v_lead.postal_code) THEN
    RAISE EXCEPTION 'These kits can only be added to your own order in this buy, going to the same name and address. Reload the page and try again.'
      USING ERRCODE = 'check_violation', HINT = 'order-group',
            DETAIL = format('order %s adds to %s', COALESCE(NEW.order_number, '?'), NEW.adds_to_order_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storefront.orders o
                  WHERE (o.id = v_lead.id OR o.adds_to_order_id = v_lead.id) AND o.status <> 'cancelled') THEN
    RAISE EXCEPTION 'The order these kits were going to join was cancelled. Reload the page and place them as a new order.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'order-group';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- 6) create_shipment_draft: the name the label was quoted with, when sent
--    (1790109100's body, unchanged but for the name check)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_shipment_draft(p_order_id bigint, p_group_buy_id bigint, p_ship_from_address_id bigint, p_expected_from jsonb, p_expected_to jsonb, p_parcel jsonb, p_carrier text, p_servicelevel text, p_rate_amount text, p_rate_currency text, p_shippo_rate_id text, p_items jsonb, p_box text, p_note text, p_actor text, p_return_address_id bigint DEFAULT NULL::bigint, p_expected_return jsonb DEFAULT NULL::jsonb, p_with_order_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS TABLE(id text, claimed_at text)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order orders%ROWTYPE;
  v_addr receive_addresses%ROWTYPE;
  v_ret receive_addresses%ROWTYPE;
  v_n int;
  v_distinct int;
  v_all_valid boolean;
  v_id bigint;
  v_claimed timestamptz;
  v_pid bigint;
  v_server_to jsonb;
  v_server_from jsonb;
  v_server_return jsonb;
  v_ids bigint[];
  v_oid bigint;
  v_box jsonb;
BEGIN
  -- every order the box carries, ascending: the lead and p_with_order_ids
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(array_append(COALESCE(p_with_order_ids, '{}'::bigint[]), p_order_id)) x
                  WHERE x IS NOT NULL ORDER BY x);
  FOREACH v_oid IN ARRAY v_ids LOOP
    PERFORM pg_advisory_xact_lock(42001, v_oid::int);
  END LOOP;

  SELECT * INTO v_order FROM orders o
  WHERE o.id = p_order_id
    AND o.group_buy_id = p_group_buy_id
    AND o.status NOT IN ('cancelled', 'refunded')
    AND NOT o.hold_shipping
    AND COALESCE(o.address_line1, '') <> ''
  FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'order_gate',
                               'detail', 'order missing for campaign, cancelled/refunded, held, or address blank',
                               'sent_group_buy_id', p_group_buy_id));
    RETURN;
  END IF;

  FOR v_pid IN
    SELECT DISTINCT g.product_id FROM order_items oi
    JOIN group_buy_products g ON g.id = oi.group_buy_product_id
    WHERE oi.order_id = ANY (v_ids)
    ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('prod_digital_' || v_pid::text, 42007));
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM v_order_reconciliation r
    WHERE r.order_id = p_order_id
      AND r.recon_status IN ('matched', 'over')
  ) THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'money_gate'));
    RETURN;
  END IF;

  -- the other orders the box carries (1790109100)
  v_box := public.ship_box_refusal(p_order_id, p_with_order_ids, p_group_buy_id);
  IF v_box IS NOT NULL THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'with_order_ids', to_jsonb(p_with_order_ids)) || v_box);
    RETURN;
  END IF;

  v_server_to := jsonb_build_object('street1', COALESCE(v_order.address_line1, ''),
                                    'street2', COALESCE(v_order.address_line2, ''),
                                    'city',    COALESCE(v_order.city, ''),
                                    'state',   COALESCE(v_order.state_code, ''),
                                    'zip',     COALESCE(v_order.postal_code, ''));
  -- 1790110500: the recipient's name too, when the Ship dialog sends it: the label carries the name the rate
  -- was quoted with, and a member may now change a paid order's name until a box exists
  IF p_expected_to ? 'name' THEN
    v_server_to := v_server_to || jsonb_build_object('name', COALESCE(v_order.contact_name, ''));
  END IF;
  IF v_server_to IS DISTINCT FROM p_expected_to THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'ship_to_cas',
                               'server', v_server_to, 'client', p_expected_to));
    RETURN;
  END IF;

  -- both saved addresses this label names, locked in id order (a draft
  -- shipping A->returns B and one shipping B->returns A cannot deadlock)
  PERFORM 1 FROM receive_addresses ra
  WHERE ra.id IN (p_ship_from_address_id, p_return_address_id)
  ORDER BY ra.id
  FOR UPDATE;

  SELECT * INTO v_addr FROM receive_addresses ra
  WHERE ra.id = p_ship_from_address_id AND ra.active
  FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'from_missing',
                               'ship_from_address_id', p_ship_from_address_id));
    RETURN;
  END IF;
  v_server_from := jsonb_build_object('name', v_addr.name, 'street1', v_addr.street1, 'street2', v_addr.street2,
                                      'city', v_addr.city, 'state', v_addr.state, 'zip', v_addr.zip,
                                      'country', v_addr.country, 'phone', v_addr.phone, 'email', v_addr.email);
  IF v_server_from IS DISTINCT FROM p_expected_from THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'ship_from_cas',
                               'server', v_server_from, 'client', p_expected_from));
    RETURN;
  END IF;

  -- the return address (1790105100): none = Shippo returns to the ship-from;
  -- else the live, active saved row must equal what the rate was quoted with
  IF p_return_address_id IS NULL THEN
    IF p_expected_return IS NOT NULL THEN
      INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
      VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
              jsonb_build_object('order_id', p_order_id, 'guard', 'return_shape'));
      RETURN;
    END IF;
  ELSE
    SELECT * INTO v_ret FROM receive_addresses ra
    WHERE ra.id = p_return_address_id AND ra.active
    FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
      VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
              jsonb_build_object('order_id', p_order_id, 'guard', 'return_missing',
                                 'return_address_id', p_return_address_id));
      RETURN;
    END IF;
    v_server_return := jsonb_build_object('name', v_ret.name, 'street1', v_ret.street1, 'street2', v_ret.street2,
                                          'city', v_ret.city, 'state', v_ret.state, 'zip', v_ret.zip,
                                          'country', v_ret.country, 'phone', v_ret.phone, 'email', v_ret.email);
    IF v_server_return IS DISTINCT FROM p_expected_return THEN
      INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
      VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
              jsonb_build_object('order_id', p_order_id, 'guard', 'return_cas',
                                 'server', v_server_return, 'client', p_expected_return));
      RETURN;
    END IF;
  END IF;

  IF NULLIF(p_shippo_rate_id, '') IS NULL THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'no_rate_id'));
    RETURN;
  END IF;

  SELECT count(*), count(DISTINCT x->>'order_item_id')
  INTO v_n, v_distinct
  FROM jsonb_array_elements(p_items) x;
  IF COALESCE(v_n, 0) = 0 OR v_distinct <> v_n THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'items_shape', 'items', p_items));
    RETURN;
  END IF;

  PERFORM 1 FROM order_items oi WHERE oi.order_id = ANY (v_ids) ORDER BY oi.id FOR UPDATE;

  SELECT bool_and(
           x->>'qty' ~ '^[0-9]+(\.[0-9]{1,2})?$'
           AND (x->>'qty')::numeric > 0
           AND oi.id IS NOT NULL
           AND (x->>'qty')::numeric
               <= COALESCE(oi.qty_override, oi.qty) - COALESCE(att.attributed, 0))
  INTO v_all_valid
  FROM jsonb_array_elements(p_items) x
  LEFT JOIN order_items oi
    ON oi.id = (x->>'order_item_id')::bigint
   AND oi.order_id = ANY (v_ids)
   AND NOT oi.direct_ship
   AND oi.removed_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM group_buy_products g
     JOIN products p ON p.id = g.product_id
     WHERE g.id = oi.group_buy_product_id AND p.digital)
  LEFT JOIN LATERAL (
    SELECT sum(si.qty) AS attributed
    FROM shipment_items si
    JOIN shipments sh ON sh.id = si.shipment_id
    WHERE si.order_item_id = oi.id
      AND COALESCE(sh.refund_status, '') <> 'SUCCESS'
  ) att ON true;
  IF NOT COALESCE(v_all_valid, false) THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'line_validation', 'items', p_items));
    RETURN;
  END IF;

  -- every order the box carries puts at least one line in it (1790109100)
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
                               JOIN order_items oi ON oi.id = (e->>'order_item_id')::bigint
                               WHERE oi.order_id = x)) THEN
    INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('shipments', p_order_id::text, 'draft_refused', p_actor,
            jsonb_build_object('order_id', p_order_id, 'guard', 'box_order_without_lines',
                               'with_order_ids', to_jsonb(p_with_order_ids), 'items', p_items));
    RETURN;
  END IF;

  INSERT INTO shipments (order_id, ship_from_address_id, from_label, from_address, destination, parcel,
                         carrier, servicelevel, rate_amount, rate_currency, shippo_rate_id,
                         box, note, status, label_cost_usd, created_by, purchase_started_at,
                         return_address_id, return_address)
  VALUES (p_order_id, v_addr.id, v_addr.label,
          v_server_from,
          jsonb_build_object('name', COALESCE(NULLIF(v_order.contact_name, ''), 'Customer'),
                             'street1', COALESCE(v_order.address_line1, ''),
                             'street2', COALESCE(v_order.address_line2, ''),
                             'city', COALESCE(v_order.city, ''),
                             'state', COALESCE(v_order.state_code, ''),
                             'zip', COALESCE(v_order.postal_code, ''),
                             'country', 'US',
                             'phone', COALESCE(v_order.contact_phone, ''),
                             'email', COALESCE(v_order.contact_email::text, '')),
          p_parcel,
          NULLIF(p_carrier, ''), NULLIF(p_servicelevel, ''), NULLIF(p_rate_amount, '')::numeric,
          NULLIF(p_rate_currency, ''), NULLIF(p_shippo_rate_id, ''),
          NULLIF(TRIM(COALESCE(p_box, '')), ''), NULLIF(TRIM(COALESCE(p_note, '')), ''),
          'pending', 0, p_actor, now(),
          v_ret.id, v_server_return)
  RETURNING shipments.id, shipments.purchase_started_at INTO v_id, v_claimed;

  -- the lead's row is the trigger's; the others join before the first line
  PERFORM set_config('snd.ship_box', v_id::text, true);
  INSERT INTO shipment_orders (shipment_id, order_id)
  SELECT v_id, x FROM unnest(v_ids) x WHERE x <> p_order_id ORDER BY x;
  PERFORM set_config('snd.ship_box', '', true);

  INSERT INTO shipment_items (shipment_id, order_item_id, qty)
  SELECT v_id, (x->>'order_item_id')::bigint, (x->>'qty')::numeric
  FROM jsonb_array_elements(p_items) x;

  INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('shipments', v_id::text, 'shipment_draft_created', p_actor,
          jsonb_build_object('order_id', p_order_id,
                             'ship_from_address_id', p_ship_from_address_id,
                             'return_address_id', p_return_address_id,
                             'carrier', NULLIF(p_carrier, ''), 'servicelevel', NULLIF(p_servicelevel, ''),
                             'rate_amount', NULLIF(p_rate_amount, '')::numeric,
                             'items', p_items,
                             'claimed_at', v_claimed)
          || CASE WHEN cardinality(v_ids) > 1
                  THEN jsonb_build_object('with_order_ids', to_jsonb(p_with_order_ids))
                  ELSE '{}'::jsonb END);

  RETURN QUERY SELECT v_id::text, (jsonb_build_object('c', v_claimed)->>'c');
END
$function$;

REVOKE EXECUTE ON FUNCTION storefront.order_ship_to_blocked(bigint, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_ship_to_state(bigint, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_ship_to_set(bigint, text, text, text, text, text, text, text, text, uuid, text, text) FROM PUBLIC;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110500_member_placed_ship_to.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110500_member_placed_ship_to.sql');
