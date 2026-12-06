-- 1790109200: a member adds kits to a paid group-buy order as a separate,
-- linked order, and the whole order pays shipping once.
--
-- Ian 2026-12-06: "The customer needs to be able to add to their order after
-- they have placed an initial order. Even though each is a separate payment it
-- needs to appear like they are adding to their cumulative order for the buy.
-- This only applies if they are placing it to the same address." Asked how an
-- addition's shipping is charged, he chose "Once for the whole order" (an
-- addition pays only what the whole order's shipping goes up by; the Alaska /
-- Hawaii / territories $10 and a faster UPS label are paid once) over each
-- payment paying its own shipping. The case that raised it: one member placed
-- nine orders to one address in campaign 30, paying each before placing the
-- next, and paid $10 shipping nine times for one box.
--
-- p2collective.app already ADDS a member's new kits to their open (unpaid,
-- changeable) order at the same address. An order that is paid, or has money
-- on its way, takes nothing; the new kits are their own order. Since this file
-- that order is an ADDITION: its own row, number, payment and reconciliation
-- in Ops, as before, plus
--  * storefront.orders.adds_to_order_id: the FIRST order of the member's
--    order to that address (its lead), set when the addition is placed and
--    never changed. Flat: a lead never names one, and an addition names the
--    lead, never another addition. Trigger orders_addition_guard holds every
--    writer to it: the same campaign, the same member (an account, never a
--    no-account order), the same recipient name and address as the lead
--    (storefront.order_ship_to_key, the comparison Ops' shared boxes use,
--    1790109100 public.order_ship_to_key), and a lead whose order still has a
--    live part. While a linked order can still be paid (unpaid or
--    payment_submitted), its name and address keep that key: a ship-to change
--    on p2collective.app refuses it first, in a plain sentence. (A lead whose
--    additions were all cancelled is an order on its own again.)
--  * the parts of one order pay shipping once between them. The storefront
--    prices every part (lib/orders/addition-rules.ts) under the campaign lock
--    42010: its shipping step is what the whole order's step comes to with
--    its kits, less what its other live parts that are not in an Ops box yet
--    already carry, never below zero; the $10 surcharge for Alaska, Hawaii and
--    the territories is carried by one part; a faster UPS label is paid by the
--    part that chose it and the others ride in its box. Cancelling a part
--    moves what the rest now owe onto the earliest part that can still
--    change, as the once-per-buy organizer fee moves. Ops imports every
--    part's shipping as stated, as always.
--  * storefront.orders_remote_shipping_check: a part of an order may carry
--    $0 surcharge while another live part of the same order carries it. Every
--    other row still carries exactly its state's surcharge.
--  * rollback floor: triggers orders_group_writer / orders_group_cancel
--    refuse, from a transaction that did not set storefront.order_group =
--    'additions-1' (the storefront's loadFreshInputs and cancel), the insert
--    of an addition and, on an order with more than one part, any statement
--    that names its shipping, surcharge, speed or upgrade fee (even at the
--    same value), or its cancel. An older build would re-price a part as if it
--    were alone, or cancel one without moving the shipping it carried.
--  * backfill: a member's live orders in one buy to one name and address
--    that Ops has not put in a box (today: the nine above) are linked to the
--    oldest. Nothing they were charged changes; the next write of a part
--    prices by the new rule.
--
-- Nothing in Ops reads the link: each part is an order of its own there, and
-- Fulfillment already offers a member's paid orders to one name and address
-- in one box (1790109100), ticked. A part that is in an Ops box (draft or
-- shipped) closes the order to more additions on the storefront.
--
-- p2collective-app: branch add-to-order (lib/orders/addition-rules.ts,
-- lib/orders/additions.ts, place.ts, the order form, the order page and the
-- Orders list); its readiness list requires this file.

-- ---------------------------------------------------------------------------
-- The link
-- ---------------------------------------------------------------------------

ALTER TABLE storefront.orders ADD COLUMN IF NOT EXISTS adds_to_order_id bigint REFERENCES storefront.orders(id);
CREATE INDEX IF NOT EXISTS orders_adds_to_order_idx ON storefront.orders (adds_to_order_id) WHERE adds_to_order_id IS NOT NULL;
COMMENT ON COLUMN storefront.orders.adds_to_order_id IS
  'The first order (lead) of the member''s order to this address that this order adds kits to, paid apart (1790109200). NULL = a lead or an order of its own. Set at insert only; never changes.';

-- the recipient name and address a label would carry, as Ops' shared boxes compare it (1790109100
-- public.order_ship_to_key): equal = the same name at the same door
CREATE OR REPLACE FUNCTION storefront.order_ship_to_key(p_name text, p_line1 text, p_line2 text, p_city text, p_state text, p_postal text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT jsonb_build_array(
           public.ship_box_text(p_name),
           public.ship_box_text(p_line1),
           public.ship_box_text(p_line2),
           public.ship_box_text(p_city),
           upper(btrim(COALESCE(p_state, ''))),
           left(regexp_replace(COALESCE(p_postal, ''), '\D', '', 'g'), 5))::text
$$;
COMMENT ON FUNCTION storefront.order_ship_to_key(text, text, text, text, text, text) IS
  'A storefront order''s recipient name and address as one comparable key, the comparison public.order_ship_to_key makes for Ops'' shared boxes (1790109200).';

-- ---------------------------------------------------------------------------
-- Backfill: a member's live orders in one buy to one name and address
-- ---------------------------------------------------------------------------

WITH k AS (
  SELECT o.id, o.group_buy_id, o.auth_user_id, o.placed_at,
         storefront.order_ship_to_key(o.contact_name, o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code) AS key
    FROM storefront.orders o
   WHERE o.status <> 'cancelled' AND o.auth_user_id IS NOT NULL AND o.adds_to_order_id IS NULL
     -- an order Ops already put in a box (a draft or a box sent) went, or goes, on its own: it isn't linked
     AND NOT EXISTS (SELECT 1 FROM public.orders po
                       JOIN public.shipment_orders so ON so.order_id = po.id
                       JOIN public.shipments s ON s.id = so.shipment_id
                      WHERE po.order_number = o.order_number AND po.group_buy_id = o.group_buy_id
                        AND s.cancelled_at IS NULL AND COALESCE(s.refund_status, '') <> 'SUCCESS')
), lead AS (
  SELECT DISTINCT ON (group_buy_id, auth_user_id, key) group_buy_id, auth_user_id, key, id AS lead_id
    FROM k
   ORDER BY group_buy_id, auth_user_id, key, placed_at, id
)
UPDATE storefront.orders o
   SET adds_to_order_id = l.lead_id
  FROM k JOIN lead l USING (group_buy_id, auth_user_id, key)
 WHERE o.id = k.id AND k.id <> l.lead_id
   -- a lead is never linked itself, and no addition exists yet whose lead this would make an addition
   AND NOT EXISTS (SELECT 1 FROM storefront.orders a WHERE a.adds_to_order_id = o.id);

-- ---------------------------------------------------------------------------
-- Who may be linked, for every writer
-- ---------------------------------------------------------------------------

-- whether an order is part of an order paid in parts: it adds to another, or a live order adds to it (a lead
-- whose additions were all cancelled is an order on its own again)
CREATE OR REPLACE FUNCTION storefront.order_has_parts(p_id bigint, p_adds_to bigint)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT p_adds_to IS NOT NULL
      OR EXISTS (SELECT 1 FROM storefront.orders a WHERE a.adds_to_order_id = p_id AND a.status <> 'cancelled')
$$;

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

DROP TRIGGER IF EXISTS orders_addition_guard ON storefront.orders;
CREATE TRIGGER orders_addition_guard
  BEFORE INSERT OR UPDATE OF adds_to_order_id, contact_name, address_line1, address_line2, city, state_code, postal_code ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_addition_guard();

-- ---------------------------------------------------------------------------
-- Rollback floor: only a build that prices parts together writes them
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.orders_group_writer()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('storefront.order_group', true) IS NOT DISTINCT FROM 'additions-1' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.adds_to_order_id IS NOT NULL THEN
      RAISE EXCEPTION 'These kits are being added to an order this page doesn''t know about. Reload the page and try again.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'order-group';
    END IF;
    RETURN NEW;
  END IF;
  -- TG_ARGV[0] 'shipping': the statement NAMES the shipping, surcharge, upgrade fee or speed of an order in parts.
  -- Refused whatever the values: an older build's edit writes them all, and the same $10 it would write for the
  -- part alone can be the wrong share once its kits move the whole order's step.
  -- 'status': a cancel, which must move the shipping the part carried
  IF (TG_ARGV[0] = 'shipping' OR (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled'))
     AND storefront.order_has_parts(NEW.id, NEW.adds_to_order_id) THEN
    RAISE EXCEPTION 'This order is part of a bigger order to the same address, which this page doesn''t know about. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'order-group';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS orders_group_writer ON storefront.orders;
CREATE TRIGGER orders_group_writer
  BEFORE INSERT OR UPDATE OF shipping_fee_usd, remote_shipping_usd, expedite_fee_usd, ship_speed ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_group_writer('shipping');

DROP TRIGGER IF EXISTS orders_group_cancel ON storefront.orders;
CREATE TRIGGER orders_group_cancel
  BEFORE UPDATE OF status ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_group_writer('status');

-- ---------------------------------------------------------------------------
-- The surcharge is carried once per order
-- ---------------------------------------------------------------------------

-- whether another live part of the order that `p_lead` leads carries the outside-the-lower-48 surcharge
CREATE OR REPLACE FUNCTION storefront.order_part_remote_carried(p_id bigint, p_lead bigint)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (SELECT 1 FROM storefront.orders o
                  WHERE (o.id = p_lead OR o.adds_to_order_id = p_lead)
                    AND o.id <> p_id AND o.status <> 'cancelled' AND o.remote_shipping_usd > 0)
$$;

CREATE OR REPLACE FUNCTION storefront.orders_remote_shipping_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_due numeric(12,2) := storefront.remote_shipping_usd(NEW.state_code);
BEGIN
  -- the rollback floor for an EDIT: an older storefront build that rewrites a remote group-buy order's
  -- shipping would leave remote_shipping_usd at $10 while dropping it from shipping_fee_usd and the total.
  -- Only a build that charges the surcharge marks its pricing transaction (p2collective-app loadFreshInputs),
  -- so any other write of such an order's shipping is refused. Store orders are written once, at placement,
  -- where an older build's $0 is refused below.
  IF TG_TABLE_NAME = 'orders' AND v_due > 0
     AND current_setting('storefront.ship_region', true) IS DISTINCT FROM 'remote-10' THEN
    RAISE EXCEPTION 'Orders shipped to Alaska, Hawaii or a US territory now add $10 shipping. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'ship-region';
  END IF;
  IF NEW.remote_shipping_usd IS DISTINCT FROM v_due THEN
    -- a group-buy order in parts (1790109200) pays the surcharge once: a part may carry none while another
    -- live part of the same order carries it (its own statement: store_orders has no adds_to_order_id)
    IF TG_TABLE_NAME = 'orders' AND v_due > 0 AND NEW.remote_shipping_usd = 0 THEN
      IF storefront.order_part_remote_carried(NEW.id, COALESCE(NEW.adds_to_order_id, NEW.id)) THEN
        RETURN NEW;
      END IF;
    END IF;
    IF v_due > 0 THEN
      RAISE EXCEPTION 'Orders shipped to Alaska, Hawaii or a US territory add $10 shipping, and this one was priced without it. Reload the page and place it again.'
        USING ERRCODE = 'check_violation', HINT = 'field:remote_shipping',
              DETAIL = format('%s %s: state %s takes %s, the row has %s', TG_TABLE_NAME, COALESCE(NEW.order_number, '?'), NEW.state_code, v_due, NEW.remote_shipping_usd);
    END IF;
    RAISE EXCEPTION 'This order ships inside the lower 48 states, so it takes no Alaska, Hawaii or US territories shipping. Reload the page and place it again.'
      USING ERRCODE = 'check_violation', HINT = 'field:remote_shipping',
            DETAIL = format('%s %s: state %s takes %s, the row has %s', TG_TABLE_NAME, COALESCE(NEW.order_number, '?'), NEW.state_code, v_due, NEW.remote_shipping_usd);
  END IF;
  IF NEW.remote_shipping_usd > NEW.shipping_fee_usd THEN
    RAISE EXCEPTION 'The order''s shipping must include its $10 Alaska, Hawaii and US territories surcharge.'
      USING ERRCODE = 'check_violation', HINT = 'field:remote_shipping',
            DETAIL = format('%s %s: shipping %s, surcharge %s', TG_TABLE_NAME, COALESCE(NEW.order_number, '?'), NEW.shipping_fee_usd, NEW.remote_shipping_usd);
  END IF;
  RETURN NEW;
END
$$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109200_order_additions.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109200_order_additions.sql');
