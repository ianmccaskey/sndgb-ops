-- 1790109900: a member may ship an order on its own, paying its own shipping.
--
-- Ian, 2026-12-09: "Some customers place multiple orders to the same address
-- but want them to be shipped individually rather than a cumulative order ...
-- It should be that the orders are amended into one single fulfillment to the
-- same address but the option to allow individual shipments. This will incur
-- a separate ship charge if selected." Asked whether the choice is made once
-- at checkout or can be switched later: "Checkout only".
--
-- Combining stays the default: p2collective.app still merges a member's new
-- kits into their unpaid order to the same address (one order) or adds them
-- to their paid one as a separate payment priced with it (1790109200), and
-- Ops packs the member's paid orders to one name and address in one box
-- (1790109100). The member's order form now also offers, when the cart would
-- join an order to that address, "Ship this order on its own": the order is
-- placed as an order of its own and priced alone (its own shipping step, its
-- own outside-the-lower-48 surcharge, its own faster UPS label if it buys one),
-- and never shares a box.
--
-- 1) storefront.orders.ships_alone, written when the order is placed and never
--    changed (trigger orders_ships_alone_guard), never on an addition (CHECK
--    orders_ships_alone_unlinked), and no addition names such an order as the
--    order it joins (the same trigger). So such an order is never linked, and
--    every rule that groups an order's parts (adds_to_order_id: shipping once,
--    the surcharge once, the group's direct ship of 1790109800) already treats
--    it as an order alone. The storefront also leaves it out of the orders a
--    later cart may merge into or add to (lib/orders/merge.ts, additions.ts),
--    so a later order to the address starts or joins the combined order, never
--    this one.
-- 2) public.order_box_key is NULL for the Ops copy of a ships-alone order
--    (read live from storefront.orders by number and campaign, as the
--    Fulfillment queue reads the speed). Every box rule already goes through
--    the key: shipment_orders_guard and ship_box_refusal refuse to put the
--    order in another order's box or another order in its box, the purchase
--    claim and finalize re-prove it, and the Ship dialog's list of orders to
--    pack together (listShipBoxOrders), the queue's "one box with N more" and
--    the order sheet's "same box" leave it out. The key now reads a table, so
--    it is STABLE instead of IMMUTABLE (no index or generated column uses it).
--
-- 3) Rollback floor: a line written into a ships-alone order (its placement,
--    the member's own edit) comes only from a transaction that set
--    storefront.ships_alone = 'alone-1' (the storefront's loadFreshInputs,
--    beside its other writer marks), so an older build, which would merge a
--    later cart into such an order, is refused instead (trigger
--    order_items_ships_alone_writer, on INSERT: a merge or an edit rewrites
--    the lines; a direct-ship switch only updates them and is not affected).
--    Its additions to one are refused by the guard in 1).
--
-- p2collective-app needs this file before its build that offers the choice
-- (REQUIRED_MIGRATIONS).

-- ---------------------------------------------------------------------------
-- 1) The order's choice
-- ---------------------------------------------------------------------------

ALTER TABLE storefront.orders
  ADD COLUMN IF NOT EXISTS ships_alone boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN storefront.orders.ships_alone IS
  'The member chose at checkout to ship this order on its own (1790109900): priced alone, never linked to another order, never in another order''s box. Set at insert, never changed.';

ALTER TABLE storefront.orders DROP CONSTRAINT IF EXISTS orders_ships_alone_unlinked;
ALTER TABLE storefront.orders
  ADD CONSTRAINT orders_ships_alone_unlinked CHECK (NOT (ships_alone AND adds_to_order_id IS NOT NULL));

CREATE OR REPLACE FUNCTION storefront.orders_ships_alone_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.ships_alone IS DISTINCT FROM OLD.ships_alone THEN
      RAISE EXCEPTION 'Whether an order ships on its own is chosen when it is placed and never changes. Cancel it and place it again to choose otherwise.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'ships-alone',
              DETAIL = format('order %s: ships_alone %s -> %s', NEW.order_number, OLD.ships_alone, NEW.ships_alone);
    END IF;
    RETURN NEW;
  END IF;
  -- an addition joins its lead's shipping and box: never a lead that ships on its own
  IF NEW.adds_to_order_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM storefront.orders l WHERE l.id = NEW.adds_to_order_id AND l.ships_alone) THEN
    RAISE EXCEPTION 'That order ships on its own, so nothing can be added to it. Reload the page and place these kits again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'order-group',
            DETAIL = format('order %s adds to ships-alone order %s', COALESCE(NEW.order_number, '?'), NEW.adds_to_order_id);
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS orders_ships_alone_guard ON storefront.orders;
CREATE TRIGGER orders_ships_alone_guard
  BEFORE INSERT OR UPDATE OF ships_alone ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_ships_alone_guard();

-- ---------------------------------------------------------------------------
-- 3) Rollback floor: only a build that knows the choice writes such an order's lines
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_items_ships_alone_writer()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('storefront.ships_alone', true) IS NOT DISTINCT FROM 'alone-1' THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM storefront.orders o WHERE o.id = NEW.order_id AND o.ships_alone) THEN
    RAISE EXCEPTION 'That order ships on its own, which this page doesn''t know about. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'ships-alone',
            DETAIL = format('order item for ships-alone order %s from a writer without the mark', NEW.order_id);
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS order_items_ships_alone_writer ON storefront.order_items;
CREATE TRIGGER order_items_ships_alone_writer
  BEFORE INSERT ON storefront.order_items
  FOR EACH ROW EXECUTE FUNCTION storefront.order_items_ships_alone_writer();

-- ---------------------------------------------------------------------------
-- 2) Ops' box key: a ships-alone order shares no box
-- ---------------------------------------------------------------------------

-- NULL for an order that never shares a box; else campaign, customer, name
-- and address. Two orders may share a box exactly when their keys are equal.
CREATE OR REPLACE FUNCTION public.order_box_key(o public.orders)
RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE
    WHEN o.external_id IS NULL
     AND COALESCE(o.raw_import->>'source', '') = 'storefront'
     AND o.customer_id IS NOT NULL
     AND btrim(COALESCE(o.address_line1, '')) <> ''
     AND NOT EXISTS (SELECT 1 FROM storefront.orders so
                      WHERE so.order_number = o.order_number
                        AND so.group_buy_id = o.group_buy_id
                        AND so.ships_alone)
    THEN jsonb_build_array(o.group_buy_id, o.customer_id, public.order_ship_to_key(o))::text
  END
$$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109900_order_ships_alone.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109900_order_ships_alone.sql');
