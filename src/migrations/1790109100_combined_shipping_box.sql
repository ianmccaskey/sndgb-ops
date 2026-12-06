-- 1790109100: one box may carry several paid orders of one member to one
-- address.
--
-- Ian, 2026-12-06: a member paid nine group-buy orders on p2collective.app to
-- the same address, each before placing the next, so the storefront's
-- same-address merge (it joins only an UNPAID order) kept them apart. Asked
-- whether to combine paid same-address orders into one box in Fulfillment:
-- "Yes, build it".
--
-- A shipment stays ONE box with one label, but may now hold lines of several
-- orders:
--  * public.shipment_orders (shipment, order) lists every order a box
--    carries. shipments.order_id stays the box's LEAD: the order the box was
--    made from, whose contact is the label's recipient. Trigger
--    shipments_lead_member writes the lead's row for every shipment, from
--    every writer, and the backfill below writes it for every box already
--    recorded. A reader of "an order's boxes" reads this table; a reader of
--    a box's lines already went through shipment_items.
--  * The list is fixed once the box holds anything (shipment_orders_guard):
--    no update, no delete while the box exists (deleting a draft takes its
--    rows with it), and another order joins a box only as the box is made,
--    before its first line. A box's lead never changes
--    (shipments_order_fixed).
--  * Which orders may share a box, for every writer (the guard, through
--    public.order_box_key): storefront orders only (raw_import source
--    'storefront' and no external_id, so no ordering-app push recomputes an
--    order a box shares), of the same campaign and the same customer, to the
--    same recipient name and address. The address compares as the
--    storefront's merge compares it (lib/orders/merge-rules.ts
--    shipAddressKey: case, spacing and . , # make no difference, the ZIP
--    compares on five digits). The name counts here, unlike in the merge,
--    because it is printed on the label: a forwarding suite written in the
--    name routes the box.
--  * shipment_items_member_order: a box holds only lines of its orders.
--  * create_shipment_draft and create_manual_shipment take
--    p_with_order_ids, the OTHER orders the box also carries. Every order's
--    42001 key is taken first, in ascending id, then every product's 42007
--    key; each other order passes the lead's own gates (in this campaign,
--    live, not held, an address, paid: matched or over) and shares the
--    lead's box key (public.ship_box_refusal); the lines may come from any
--    of them, and each of them, the lead too, puts at least one line in the
--    box (an order is never "in" a box that holds nothing of it). Called
--    without it, both behave exactly as before.
--  * public.lock_shipment_orders(shipment) takes 42001 for every order a box
--    carries, ascending, and returns the lead. Every writer of an existing
--    box takes it instead of the lead's key alone: cancel, delete a draft,
--    adjust a recorded line (now any line of the box's orders), and the
--    finalize, purchase-claim, refund and status actions. The purchase claim
--    (markShipmentPurchaseStarted) also re-proves every other order's gates
--    before the money POST, as it re-proves the lead's.

-- ---------------------------------------------------------------------------
-- The box key: who may share a box
-- ---------------------------------------------------------------------------

-- one address or name field as the storefront's merge compares it
CREATE OR REPLACE FUNCTION public.ship_box_text(p text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT btrim(regexp_replace(regexp_replace(lower(COALESCE(p, '')), '[.,#]', ' ', 'g'), '\s+', ' ', 'g'))
$$;

-- the recipient name and address an order's label would carry, as one
-- comparable key (equal = the same name at the same door). A JSON array, so
-- no character typed in one field can stand in for a field boundary.
CREATE OR REPLACE FUNCTION public.order_ship_to_key(o public.orders)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_build_array(
           public.ship_box_text(o.contact_name),
           public.ship_box_text(o.address_line1),
           public.ship_box_text(o.address_line2),
           public.ship_box_text(o.city),
           upper(btrim(COALESCE(o.state_code, ''))),
           left(regexp_replace(COALESCE(o.postal_code, ''), '\D', '', 'g'), 5))::text
$$;

-- NULL for an order that never shares a box; else campaign, customer, name
-- and address. Two orders may share a box exactly when their keys are equal.
CREATE OR REPLACE FUNCTION public.order_box_key(o public.orders)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
    WHEN o.external_id IS NULL
     AND COALESCE(o.raw_import->>'source', '') = 'storefront'
     AND o.customer_id IS NOT NULL
     AND btrim(COALESCE(o.address_line1, '')) <> ''
    THEN jsonb_build_array(o.group_buy_id, o.customer_id, public.order_ship_to_key(o))::text
  END
$$;

-- ---------------------------------------------------------------------------
-- The orders a box carries
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.shipment_orders (
  shipment_id bigint NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  order_id    bigint NOT NULL REFERENCES public.orders(id),
  PRIMARY KEY (shipment_id, order_id)
);
CREATE INDEX IF NOT EXISTS shipment_orders_order_idx ON public.shipment_orders (order_id);

INSERT INTO public.shipment_orders (shipment_id, order_id)
SELECT s.id, s.order_id FROM public.shipments s
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.shipments_lead_member()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO public.shipment_orders (shipment_id, order_id)
  VALUES (NEW.id, NEW.order_id)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS shipments_lead_member ON public.shipments;
CREATE TRIGGER shipments_lead_member
  AFTER INSERT ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.shipments_lead_member();

CREATE OR REPLACE FUNCTION public.shipments_order_fixed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'A box''s order never changes: it is the order the box was made from.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS shipments_order_fixed ON public.shipments;
CREATE TRIGGER shipments_order_fixed
  BEFORE UPDATE OF order_id ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.shipments_order_fixed();

CREATE OR REPLACE FUNCTION public.shipment_orders_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ship public.shipments%ROWTYPE;
  v_lead_key text;
  v_key text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'The orders a box carries never change.' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- only with the box itself (a draft deleted, an order deleted with its boxes)
    IF EXISTS (SELECT 1 FROM public.shipments s WHERE s.id = OLD.shipment_id) THEN
      RAISE EXCEPTION 'The orders a box carries never change.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  SELECT * INTO v_ship FROM public.shipments s WHERE s.id = NEW.shipment_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- the foreign key refuses it
  END IF;
  IF NEW.order_id = v_ship.order_id THEN
    RETURN NEW;  -- the lead
  END IF;
  -- only the function making the box, before its first line (a manual box
  -- is made already finalized, so finalized_at cannot say it)
  IF COALESCE(current_setting('snd.ship_box', true), '') <> NEW.shipment_id::text
     OR v_ship.cancelled_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.shipment_items si WHERE si.shipment_id = NEW.shipment_id) THEN
    RAISE EXCEPTION 'An order joins a box only as the box is made, before anything is in it.'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT public.order_box_key(o) INTO v_lead_key FROM public.orders o WHERE o.id = v_ship.order_id;
  SELECT public.order_box_key(o) INTO v_key FROM public.orders o WHERE o.id = NEW.order_id;
  IF v_lead_key IS NULL OR v_key IS NULL OR v_key <> v_lead_key THEN
    RAISE EXCEPTION 'Only storefront orders of one member in one campaign, to the same name and address, share a box.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS shipment_orders_guard ON public.shipment_orders;
CREATE TRIGGER shipment_orders_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.shipment_orders
  FOR EACH ROW EXECUTE FUNCTION public.shipment_orders_guard();

CREATE OR REPLACE FUNCTION public.shipment_items_member_order()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.order_items oi
      JOIN public.shipment_orders so ON so.order_id = oi.order_id AND so.shipment_id = NEW.shipment_id
     WHERE oi.id = NEW.order_item_id
  ) THEN
    RAISE EXCEPTION 'A box holds only lines of the orders it carries.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS shipment_items_member_order ON public.shipment_items;
CREATE TRIGGER shipment_items_member_order
  BEFORE INSERT OR UPDATE OF shipment_id, order_item_id ON public.shipment_items
  FOR EACH ROW EXECUTE FUNCTION public.shipment_items_member_order();

-- 42001 for every order a box carries, ascending; returns the lead (NULL: no such box)
CREATE OR REPLACE FUNCTION public.lock_shipment_orders(p_shipment_id bigint)
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
  v_lead bigint;
  v_oid bigint;
BEGIN
  SELECT s.order_id INTO v_lead FROM public.shipments s WHERE s.id = p_shipment_id;
  IF v_lead IS NULL THEN
    RETURN NULL;
  END IF;
  FOR v_oid IN
    SELECT so.order_id FROM public.shipment_orders so
     WHERE so.shipment_id = p_shipment_id
     ORDER BY so.order_id
  LOOP
    PERFORM pg_advisory_xact_lock(42001, v_oid::int);
  END LOOP;
  RETURN v_lead;
END
$$;

-- Why the other orders may NOT share the lead's box (NULL: they may). Run
-- after the caller took every order's 42001 key; locks each other order's row.
CREATE OR REPLACE FUNCTION public.ship_box_refusal(p_lead bigint, p_with bigint[], p_group_buy_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_lead_key text;
  v_oid bigint;
  v_o public.orders%ROWTYPE;
BEGIN
  IF p_with IS NULL OR cardinality(p_with) = 0 THEN
    RETURN NULL;
  END IF;
  IF array_position(p_with, NULL) IS NOT NULL
     OR p_lead = ANY (p_with)
     OR (SELECT count(DISTINCT x) FROM unnest(p_with) x) <> cardinality(p_with) THEN
    RETURN jsonb_build_object('guard', 'box_shape');
  END IF;
  SELECT public.order_box_key(o) INTO v_lead_key FROM public.orders o WHERE o.id = p_lead;
  IF v_lead_key IS NULL THEN
    RETURN jsonb_build_object('guard', 'box_orders', 'box_order_id', p_lead,
                              'detail', 'only storefront orders share a box');
  END IF;
  FOR v_oid IN SELECT x FROM unnest(p_with) x ORDER BY x LOOP
    SELECT * INTO v_o FROM public.orders o WHERE o.id = v_oid FOR UPDATE;
    IF NOT FOUND
       OR v_o.group_buy_id IS DISTINCT FROM p_group_buy_id
       OR v_o.status IN ('cancelled', 'refunded')
       OR v_o.hold_shipping
       OR COALESCE(v_o.address_line1, '') = '' THEN
      RETURN jsonb_build_object('guard', 'box_orders', 'box_order_id', v_oid,
                                'detail', 'order missing for campaign, cancelled/refunded, held, or address blank');
    END IF;
    IF public.order_box_key(v_o) IS DISTINCT FROM v_lead_key THEN
      RETURN jsonb_build_object('guard', 'box_orders', 'box_order_id', v_oid,
                                'detail', 'not the same member, campaign, name and address');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.v_order_reconciliation r
                    WHERE r.order_id = v_oid AND r.recon_status IN ('matched', 'over')) THEN
      RETURN jsonb_build_object('guard', 'box_orders', 'box_order_id', v_oid, 'detail', 'money_gate');
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- Making a box: the label draft and the manual record
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_shipment_draft(bigint, bigint, bigint, jsonb, jsonb, jsonb, text, text, text, text, text, jsonb, text, text, text, bigint, jsonb);

CREATE FUNCTION public.create_shipment_draft(p_order_id bigint, p_group_buy_id bigint, p_ship_from_address_id bigint, p_expected_from jsonb, p_expected_to jsonb, p_parcel jsonb, p_carrier text, p_servicelevel text, p_rate_amount text, p_rate_currency text, p_shippo_rate_id text, p_items jsonb, p_box text, p_note text, p_actor text, p_return_address_id bigint DEFAULT NULL::bigint, p_expected_return jsonb DEFAULT NULL::jsonb, p_with_order_ids bigint[] DEFAULT NULL::bigint[])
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

DROP FUNCTION IF EXISTS public.create_manual_shipment(bigint, bigint, bigint, jsonb, jsonb, text, text, text, jsonb, text, text, text);

CREATE FUNCTION public.create_manual_shipment(p_order_id bigint, p_group_buy_id bigint, p_ship_from_address_id bigint, p_expected_from jsonb, p_expected_to jsonb, p_carrier text, p_tracking_number text, p_cost text, p_items jsonb, p_box text, p_note text, p_actor text, p_with_order_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS TABLE(id text)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order orders%ROWTYPE;
  v_addr receive_addresses%ROWTYPE;
  v_n int;
  v_distinct int;
  v_all_valid boolean;
  v_id bigint;
  v_tracking text;
  v_pid bigint;
  v_ids bigint[];
  v_oid bigint;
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
  IF NOT FOUND THEN RETURN; END IF;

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
  ) THEN RETURN; END IF;

  -- the other orders the box carries (1790109100)
  IF public.ship_box_refusal(p_order_id, p_with_order_ids, p_group_buy_id) IS NOT NULL THEN RETURN; END IF;

  IF jsonb_build_object('street1', COALESCE(v_order.address_line1, ''),
                        'street2', COALESCE(v_order.address_line2, ''),
                        'city',    COALESCE(v_order.city, ''),
                        'state',   COALESCE(v_order.state_code, ''),
                        'zip',     COALESCE(v_order.postal_code, ''))
     IS DISTINCT FROM p_expected_to THEN RETURN; END IF;

  IF p_ship_from_address_id IS NOT NULL THEN
    SELECT * INTO v_addr FROM receive_addresses ra
    WHERE ra.id = p_ship_from_address_id AND ra.active
    FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    IF jsonb_build_object('name', v_addr.name, 'street1', v_addr.street1, 'street2', v_addr.street2,
                          'city', v_addr.city, 'state', v_addr.state, 'zip', v_addr.zip,
                          'country', v_addr.country, 'phone', v_addr.phone, 'email', v_addr.email)
       IS DISTINCT FROM p_expected_from THEN RETURN; END IF;
  END IF;

  v_tracking := regexp_replace(UPPER(TRIM(COALESCE(p_tracking_number, ''))), '\s', '', 'g');
  IF TRIM(COALESCE(p_carrier, '')) = '' OR v_tracking = '' THEN RETURN; END IF;
  IF NULLIF(TRIM(COALESCE(p_cost, '')), '') IS NOT NULL
     AND NOT (TRIM(p_cost) ~ '^[0-9]+(\.[0-9]{1,2})?$' AND TRIM(p_cost)::numeric > 0) THEN RETURN; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('track_' || regexp_replace(v_tracking, '[^A-Z0-9]', '', 'g'), 42006));

  IF EXISTS (
    SELECT 1 FROM shipments s2
    WHERE s2.finalized_at IS NOT NULL
      AND s2.finalized_at > now() - interval '120 days'
      AND s2.tracking_number IS NOT NULL
      AND regexp_replace(UPPER(s2.tracking_number), '[^A-Z0-9]', '', 'g')
          = regexp_replace(v_tracking, '[^A-Z0-9]', '', 'g')
  ) OR EXISTS (
    SELECT 1 FROM transfers t2
    WHERE t2.finalized_at IS NOT NULL
      AND t2.finalized_at > now() - interval '120 days'
      AND t2.tracking_number IS NOT NULL
      AND regexp_replace(UPPER(t2.tracking_number), '[^A-Z0-9]', '', 'g')
          = regexp_replace(v_tracking, '[^A-Z0-9]', '', 'g')
  ) THEN RETURN; END IF;

  SELECT count(*), count(DISTINCT x->>'order_item_id')
  INTO v_n, v_distinct
  FROM jsonb_array_elements(p_items) x;
  IF COALESCE(v_n, 0) = 0 OR v_distinct <> v_n THEN RETURN; END IF;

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
  IF NOT COALESCE(v_all_valid, false) THEN RETURN; END IF;

  -- every order the box carries puts at least one line in it (1790109100)
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
                               JOIN order_items oi ON oi.id = (e->>'order_item_id')::bigint
                               WHERE oi.order_id = x)) THEN RETURN; END IF;

  INSERT INTO shipments (order_id, ship_from_address_id, from_label, from_address, destination, parcel,
                         carrier, tracking_number, label_cost_usd, rate_currency,
                         box, note, status, shipped_at, finalized_at, created_by)
  VALUES (p_order_id, p_ship_from_address_id,
          CASE WHEN p_ship_from_address_id IS NOT NULL THEN v_addr.label END,
          CASE WHEN p_ship_from_address_id IS NOT NULL THEN
            jsonb_build_object('name', v_addr.name, 'street1', v_addr.street1, 'street2', v_addr.street2,
                               'city', v_addr.city, 'state', v_addr.state, 'zip', v_addr.zip,
                               'country', v_addr.country, 'phone', v_addr.phone, 'email', v_addr.email)
          END,
          jsonb_build_object('name', COALESCE(NULLIF(v_order.contact_name, ''), 'Customer'),
                             'street1', COALESCE(v_order.address_line1, ''),
                             'street2', COALESCE(v_order.address_line2, ''),
                             'city', COALESCE(v_order.city, ''),
                             'state', COALESCE(v_order.state_code, ''),
                             'zip', COALESCE(v_order.postal_code, ''),
                             'country', 'US',
                             'phone', COALESCE(v_order.contact_phone, ''),
                             'email', COALESCE(v_order.contact_email::text, '')),
          '{}'::jsonb,
          LOWER(TRIM(p_carrier)), v_tracking,
          COALESCE(NULLIF(TRIM(COALESCE(p_cost, '')), '')::numeric, 0),
          CASE WHEN NULLIF(TRIM(COALESCE(p_cost, '')), '') IS NOT NULL THEN 'USD' END,
          NULLIF(TRIM(COALESCE(p_box, '')), ''), NULLIF(TRIM(COALESCE(p_note, '')), ''),
          'shipped', now(), now(), p_actor)
  RETURNING shipments.id INTO v_id;

  -- the lead's row is the trigger's; the others join before the first line
  PERFORM set_config('snd.ship_box', v_id::text, true);
  INSERT INTO shipment_orders (shipment_id, order_id)
  SELECT v_id, x FROM unnest(v_ids) x WHERE x <> p_order_id ORDER BY x;
  PERFORM set_config('snd.ship_box', '', true);

  INSERT INTO shipment_items (shipment_id, order_item_id, qty)
  SELECT v_id, (x->>'order_item_id')::bigint, (x->>'qty')::numeric
  FROM jsonb_array_elements(p_items) x;

  INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('shipments', v_id::text, 'manual_shipment_recorded', p_actor,
          jsonb_build_object('order_id', p_order_id,
                             'ship_from_address_id', p_ship_from_address_id,
                             'carrier', LOWER(TRIM(p_carrier)),
                             'tracking_number', v_tracking,
                             'cost', NULLIF(TRIM(COALESCE(p_cost, '')), ''),
                             'items', p_items)
          || CASE WHEN cardinality(v_ids) > 1
                  THEN jsonb_build_object('with_order_ids', to_jsonb(p_with_order_ids))
                  ELSE '{}'::jsonb END);

  RETURN QUERY SELECT v_id::text;
END
$function$;

-- ---------------------------------------------------------------------------
-- Writing an existing box: every order it carries is locked
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.adjust_shipment_item_recorded(p_shipment_id bigint, p_order_item_id bigint, p_new_qty numeric, p_reason text, p_actor text)
 RETURNS TABLE(o_shipment_id bigint, o_order_item_id bigint, o_old_qty numeric, o_new_qty numeric, o_sku_code text, o_items_left integer)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order_id bigint;
  v_line_order bigint;
  v_carrier text;
  v_tracking text;
  v_old numeric;
  v_effective numeric;
  v_attributed numeric;
  v_removed boolean;
  v_digital boolean;
  v_sku text;
BEGIN
  IF p_new_qty IS NULL OR p_new_qty < 0 OR p_new_qty <> round(p_new_qty, 2) THEN
    RETURN;
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RETURN;
  END IF;

  -- every order the box carries (1790109100); the lead comes back
  v_order_id := public.lock_shipment_orders(p_shipment_id);
  IF v_order_id IS NULL THEN RETURN; END IF;

  SELECT s.carrier, s.tracking_number INTO v_carrier, v_tracking
  FROM shipments s
  WHERE s.id = p_shipment_id
    AND s.finalized_at IS NOT NULL
    AND COALESCE(s.refund_status, '') <> 'SUCCESS'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- a line of any order the box carries
  SELECT CASE WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty) ELSE 0 END,
         oi.removed_at IS NOT NULL,
         p.digital, p.sku_code, oi.order_id
    INTO v_effective, v_removed, v_digital, v_sku, v_line_order
  FROM order_items oi
  JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
  JOIN products p ON p.id = gbp.product_id
  WHERE oi.id = p_order_item_id
    AND oi.order_id IN (SELECT so.order_id FROM shipment_orders so WHERE so.shipment_id = p_shipment_id)
  FOR UPDATE OF oi;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT COALESCE(si.qty, 0) INTO v_old
  FROM shipment_items si
  WHERE si.shipment_id = p_shipment_id AND si.order_item_id = p_order_item_id;
  v_old := COALESCE(v_old, 0);
  IF p_new_qty = v_old THEN RETURN; END IF;

  IF p_new_qty > v_old THEN
    IF v_removed OR v_digital THEN RETURN; END IF;
    SELECT COALESCE(sum(si.qty), 0) INTO v_attributed
    FROM shipment_items si
    JOIN shipments sh ON sh.id = si.shipment_id
    WHERE si.order_item_id = p_order_item_id
      AND COALESCE(sh.refund_status, '') <> 'SUCCESS';
    IF (p_new_qty - v_old) > GREATEST(v_effective - v_attributed, 0) THEN
      RETURN;
    END IF;
  END IF;

  IF p_new_qty = 0 THEN
    DELETE FROM shipment_items si
    WHERE si.shipment_id = p_shipment_id AND si.order_item_id = p_order_item_id;
  ELSE
    INSERT INTO shipment_items (shipment_id, order_item_id, qty)
    VALUES (p_shipment_id, p_order_item_id, p_new_qty)
    ON CONFLICT (shipment_id, order_item_id) DO UPDATE SET qty = EXCLUDED.qty;
  END IF;

  UPDATE shipments s SET b44_pushed_at = NULL WHERE s.id = p_shipment_id;

  INSERT INTO audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES (
    'shipment_items',
    p_shipment_id || ':' || p_order_item_id,
    'shipment_item_recorded_adjust',
    p_actor,
    jsonb_build_object('qty', v_old, 'order_id', v_line_order, 'sku', v_sku,
                       'carrier', v_carrier, 'tracking_number', v_tracking)
    || CASE WHEN v_line_order <> v_order_id THEN jsonb_build_object('box_order_id', v_order_id) ELSE '{}'::jsonb END,
    jsonb_build_object('qty', p_new_qty, 'reason', btrim(p_reason))
  );

  RETURN QUERY
  SELECT p_shipment_id, p_order_item_id, v_old, p_new_qty, v_sku,
         (SELECT count(*)::int FROM shipment_items si2 WHERE si2.shipment_id = p_shipment_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_finalized_shipment(p_shipment_id bigint, p_reason text, p_actor text)
 RETURNS TABLE(o_shipment_id bigint, o_order_id bigint, o_items jsonb, o_was_pushed boolean)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order_id bigint;
  v_row shipments%ROWTYPE;
  v_items jsonb;
  v_box_orders jsonb;
BEGIN
  IF p_reason IS NULL OR btrim(p_reason) = '' OR p_actor IS NULL OR btrim(p_actor) = '' THEN
    RETURN;
  END IF;

  -- every order the box carries (1790109100); the lead comes back
  v_order_id := public.lock_shipment_orders(p_shipment_id);
  IF v_order_id IS NULL THEN RETURN; END IF;

  SELECT s.* INTO v_row
  FROM shipments s
  WHERE s.id = p_shipment_id
    AND s.finalized_at IS NOT NULL
    AND COALESCE(s.refund_status, '') <> 'SUCCESS'
    AND s.cancelled_at IS NULL
    AND COALESCE(s.carrier, '') <> 'upstream'
    -- the carrier has had it, or the operator recorded it delivered /
    -- reshipped: it went out, so it is a return, not a cancel
    AND COALESCE(s.tracking_status, '') NOT IN ('TRANSIT', 'DELIVERED', 'RETURNED', 'FAILURE')
    AND s.status NOT IN ('delivered', 'reshipped')
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- a write to an ordering-app record of any order the box carries is being
  -- prepared or its sent PUT is unresolved: either could land after the reset
  IF EXISTS (SELECT 1 FROM order_upstream_leases l
             WHERE l.order_id IN (SELECT so.order_id FROM shipment_orders so WHERE so.shipment_id = p_shipment_id)
               AND (l.claimed_at >= now() - interval '10 minutes'
                    OR l.dispatched_at >= now() - interval '10 minutes')) THEN
    RETURN;
  END IF;

  -- what the box recorded, with the ordering-app product id in its
  -- campaign (the reset clears ship dates by it)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'order_item_id', si.order_item_id,
           'qty', si.qty,
           'sku_code', p.sku_code,
           'product_id', p.id,
           'product_external_id', cpl.external_id) ORDER BY p.sku_code), '[]'::jsonb)
    INTO v_items
  FROM shipment_items si
  JOIN order_items oi ON oi.id = si.order_item_id
  JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
  JOIN products p ON p.id = gbp.product_id
  LEFT JOIN campaign_product_links cpl
    ON cpl.group_buy_id = gbp.group_buy_id AND cpl.product_id = p.id
  WHERE si.shipment_id = p_shipment_id;

  SELECT jsonb_agg(so.order_id ORDER BY so.order_id) INTO v_box_orders
  FROM shipment_orders so WHERE so.shipment_id = p_shipment_id AND so.order_id <> v_order_id;

  DELETE FROM shipment_items si WHERE si.shipment_id = p_shipment_id;

  PERFORM set_config('snd.cancel_shipment', p_shipment_id::text, true);
  UPDATE shipments s
  SET cancelled_at = now(),
      cancelled_by = btrim(p_actor),
      cancel_reason = btrim(p_reason),
      cancelled_items = v_items,
      push_epoch = s.push_epoch + 1
  WHERE s.id = p_shipment_id;
  PERFORM set_config('snd.cancel_shipment', '', true);

  INSERT INTO audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES (
    'shipments', p_shipment_id::text, 'shipment_cancelled', btrim(p_actor),
    jsonb_build_object('order_id', v_order_id, 'items', v_items, 'status', v_row.status,
                       'carrier', v_row.carrier, 'tracking_number', v_row.tracking_number,
                       'shippo_transaction_id', v_row.shippo_transaction_id,
                       'refund_status', v_row.refund_status, 'label_cost_usd', v_row.label_cost_usd,
                       'finalized_at', v_row.finalized_at, 'b44_pushed_at', v_row.b44_pushed_at)
    || CASE WHEN v_box_orders IS NOT NULL THEN jsonb_build_object('with_order_ids', v_box_orders) ELSE '{}'::jsonb END,
    jsonb_build_object('order_id', v_order_id, 'reason', btrim(p_reason))
  );

  RETURN QUERY SELECT p_shipment_id, v_order_id, v_items, v_row.b44_pushed_at IS NOT NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_shipment_draft(p_shipment_id bigint, p_actor text)
 RETURNS TABLE(id bigint)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_order_id bigint;
  v_shipment shipments%ROWTYPE;
  v_items    jsonb;
  v_photos   bigint;
  v_box_orders jsonb;
BEGIN
  -- every order the box carries (1790109100); the lead comes back
  v_order_id := public.lock_shipment_orders(p_shipment_id);
  IF v_order_id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_shipment FROM shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_shipment.finalized_at IS NOT NULL
     OR (v_shipment.purchase_started_at IS NOT NULL
         AND v_shipment.purchase_started_at >= now() - interval '10 minutes')
     OR (v_shipment.purchase_attempted_at IS NOT NULL
         AND v_shipment.attempt_verified_no_label_at IS NULL) THEN
    RETURN;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('order_item_id', i.order_item_id, 'qty', i.qty)), '[]'::jsonb)
  INTO v_items
  FROM shipment_items i WHERE i.shipment_id = p_shipment_id;

  SELECT jsonb_agg(so.order_id ORDER BY so.order_id) INTO v_box_orders
  FROM shipment_orders so WHERE so.shipment_id = p_shipment_id AND so.order_id <> v_order_id;

  INSERT INTO audit_log (table_name, row_pk, action, actor, old_data)
  SELECT 'shipment_photos', sp.id::text, 'shipment_photo_deleted', p_actor,
         jsonb_build_object('shipment_id', sp.shipment_id,
                            'bytes', length(sp.image_data),
                            'image_sha256', encode(sha256(convert_to(sp.image_data, 'UTF8')), 'hex'),
                            'thumb_data', sp.thumb_data,
                            'taken_at', sp.created_at, 'taken_by', sp.created_by,
                            'reason', 'draft_deleted')
  FROM shipment_photos sp WHERE sp.shipment_id = p_shipment_id;
  GET DIAGNOSTICS v_photos = ROW_COUNT;

  DELETE FROM shipments s WHERE s.id = p_shipment_id;

  INSERT INTO audit_log (table_name, row_pk, action, actor, old_data)
  VALUES ('shipments', p_shipment_id::text, 'shipment_draft_deleted', p_actor,
          jsonb_build_object('order_id', v_shipment.order_id,
                             'shippo_rate_id', v_shipment.shippo_rate_id,
                             'rate_amount', v_shipment.rate_amount,
                             'items', v_items,
                             'photos_deleted', v_photos)
          || CASE WHEN v_box_orders IS NOT NULL THEN jsonb_build_object('with_order_ids', v_box_orders) ELSE '{}'::jsonb END);

  RETURN QUERY SELECT p_shipment_id;
END;
$function$;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790109100_combined_shipping_box.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790109100_combined_shipping_box.sql');
