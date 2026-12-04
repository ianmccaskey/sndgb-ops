-- 1790107100: a group-buy order may pay for UPS 2nd Day Air or Next Day Air.
--
-- Ian, 2026-12-04: "add an expedited shipping option. +$20 for 2nd day air
-- UPS. +$50 for next day air UPS. This needs to be highlighted in
-- fulfillment so that the person fulfilling the order cannot miss it".
--
-- The offer is the CAMPAIGN's: public.group_buys.ups_second_day_air_usd and
-- ups_next_day_air_usd are what each upgrade costs on top of the order's
-- shipping, NULL = not offered. Every campaign starts at Ian's $20 / $50;
-- Campaign Setup changes or turns either off per campaign.
--
-- The choice is the ORDER's: storefront.orders.ship_speed is 'standard'
-- (the default, and every order that exists today), 'ups_second_day_air' or
-- 'ups_next_day_air', the Shippo service tokens of the label it pays for.
-- expedite_fee_usd is what the member paid for it, snapshotted when chosen.
-- Like the remote surcharge of 1790107000, the fee is ALSO inside
-- shipping_fee_usd: the column exists so the member sees it as its own
-- line. Ops imports shipping_fee_usd and total_usd as stated, as it always
-- has, so its money, reconciliation and P&L need no change; the expedite
-- fee is shipping revenue that pays for the dearer label.
--
-- Rules, for every writer:
--   * CHECK orders_ship_speed_shape: a known speed; no fee on standard, a
--     fee above 0 on an upgrade; the fee and the remote surcharge fit
--     inside shipping_fee_usd.
--   * orders_ship_speed_offered (BEFORE INSERT OR UPDATE OF ship_speed,
--     expedite_fee_usd, shipping_fee_usd): when the speed or its fee changes,
--     the campaign must offer that speed and the fee must be its price now.
--     A price the organizers change later reaches new choices and repriced
--     edits, never an order whose speed and fee stay as they were. And an
--     upgraded order's shipping, speed or fee is written only by a
--     transaction that set storefront.ship_speed = 'expedite-1' (the
--     storefront's loadFreshInputs): an older build mid-deploy or after a
--     rollback would re-price an edit without the upgrade, so it is refused.
--     The same holds for a write that takes an upgrade AWAY (OLD upgraded),
--     so no writer can drop the speed and keep the charge.
--   * storefront.assert_ship_speed_box(order, mode), run at commit by
--     deferred constraint triggers on storefront.orders, storefront.order_items
--     (a line deleted, made direct-ship or moved, the order row untouched) and
--     public.products (a product turning digital), under advisory keys only
--     (one-bigint, seed 42060: one for every order check, one per product,
--     and one for all product checks; never a row lock, so no writer's own
--     row-lock order is inverted) so concurrent changes are checked one after the other: an
--     upgraded live order holds at least one line WE ship. A COA report
--     (digital) and a vendor-direct line never go in our box, so an order of
--     only those cannot pay for a faster one.
--
-- Applies after 1790107000, whose storefront.orders.remote_shipping_usd the
-- shape CHECK reads.
--
-- Ops reads the speed live from storefront.orders (Fulfillment's queue, the
-- Ship dialog, the order sheet) through the order number and campaign the
-- registry proves, so no import, view or server change is needed for it to
-- show. A paid order can no longer be edited, so what Fulfillment reads is
-- what the member paid for.

ALTER TABLE public.group_buys
  ADD COLUMN IF NOT EXISTS ups_second_day_air_usd numeric(12,2) DEFAULT 20.00,
  ADD COLUMN IF NOT EXISTS ups_next_day_air_usd numeric(12,2) DEFAULT 50.00;

ALTER TABLE public.group_buys DROP CONSTRAINT IF EXISTS group_buys_expedite_prices;
ALTER TABLE public.group_buys ADD CONSTRAINT group_buys_expedite_prices CHECK (
  (ups_second_day_air_usd IS NULL OR (ups_second_day_air_usd > 0 AND ups_second_day_air_usd <= 1000))
  AND (ups_next_day_air_usd IS NULL OR (ups_next_day_air_usd > 0 AND ups_next_day_air_usd <= 1000))
);

COMMENT ON COLUMN public.group_buys.ups_second_day_air_usd IS
  'What UPS 2nd Day Air costs a member on top of the order''s shipping (1790107100); NULL = not offered.';
COMMENT ON COLUMN public.group_buys.ups_next_day_air_usd IS
  'What UPS Next Day Air costs a member on top of the order''s shipping (1790107100); NULL = not offered.';

ALTER TABLE storefront.orders
  ADD COLUMN IF NOT EXISTS ship_speed text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS expedite_fee_usd numeric(12,2) NOT NULL DEFAULT 0;

ALTER TABLE storefront.orders DROP CONSTRAINT IF EXISTS orders_ship_speed_shape;
ALTER TABLE storefront.orders ADD CONSTRAINT orders_ship_speed_shape CHECK (
  ship_speed IN ('standard', 'ups_second_day_air', 'ups_next_day_air')
  AND (ship_speed = 'standard') = (expedite_fee_usd = 0)
  AND expedite_fee_usd >= 0
  AND expedite_fee_usd + remote_shipping_usd <= shipping_fee_usd
);

COMMENT ON COLUMN storefront.orders.ship_speed IS
  'standard, ups_second_day_air or ups_next_day_air: the label the member paid for (1790107100). Ops Fulfillment flags every upgraded order.';
COMMENT ON COLUMN storefront.orders.expedite_fee_usd IS
  'What the member paid for ship_speed (1790107100), snapshotted when chosen; it is also inside shipping_fee_usd and kept only to show as its own line.';

CREATE OR REPLACE FUNCTION storefront.orders_ship_speed_offered() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_price numeric;
  v_label text;
BEGIN
  -- rollback floor: only a writer that knows the upgrade may write the
  -- shipping, speed or fee of an order that has one, or had one before this
  -- write (a downgrade is a write of the upgrade too). An older storefront
  -- build re-pricing an edit would write shipping without the upgrade and
  -- leave ship_speed / expedite_fee_usd as they were, so Fulfillment would buy
  -- a label the member no longer pays for; a writer that only cleared the
  -- speed would leave the member paying for a label Fulfillment never sees.
  -- The storefront's loadFreshInputs sets this mark; a pricing change an older
  -- build can't honour bumps the value here and there together.
  IF (NEW.ship_speed IS DISTINCT FROM 'standard' OR (TG_OP = 'UPDATE' AND OLD.ship_speed IS DISTINCT FROM 'standard'))
     AND (TG_OP = 'INSERT' OR NEW.shipping_fee_usd IS DISTINCT FROM OLD.shipping_fee_usd
          OR NEW.ship_speed IS DISTINCT FROM OLD.ship_speed OR NEW.expedite_fee_usd IS DISTINCT FROM OLD.expedite_fee_usd)
     AND current_setting('storefront.ship_speed', true) IS DISTINCT FROM 'expedite-1' THEN
    RAISE EXCEPTION 'This order has faster shipping, which this page doesn''t know about. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:shipSpeed';
  END IF;
  -- standard needs no offer; an unknown speed is the shape CHECK's to refuse
  IF NEW.ship_speed NOT IN ('ups_second_day_air', 'ups_next_day_air') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.ship_speed = OLD.ship_speed AND NEW.expedite_fee_usd = OLD.expedite_fee_usd THEN
    RETURN NEW;
  END IF;
  SELECT CASE NEW.ship_speed WHEN 'ups_second_day_air' THEN gb.ups_second_day_air_usd
                             WHEN 'ups_next_day_air' THEN gb.ups_next_day_air_usd END
    INTO v_price
  FROM public.group_buys gb WHERE gb.id = NEW.group_buy_id;
  v_label := CASE NEW.ship_speed WHEN 'ups_second_day_air' THEN 'UPS 2nd Day Air' ELSE 'UPS Next Day Air' END;
  IF v_price IS NULL THEN
    RAISE EXCEPTION 'This group buy doesn''t offer % shipping.', v_label
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:shipSpeed';
  END IF;
  IF NEW.expedite_fee_usd <> v_price THEN
    RAISE EXCEPTION '% now costs $% on this group buy. Refresh the page and check your total.', v_label, to_char(v_price, 'FM999990.00')
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:shipSpeed';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS orders_ship_speed_offered ON storefront.orders;
CREATE TRIGGER orders_ship_speed_offered
  BEFORE INSERT OR UPDATE OF ship_speed, expedite_fee_usd, shipping_fee_usd ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_ship_speed_offered();

-- The one box rule: an upgraded, live order holds a line WE ship (not
-- direct_ship, not a digital product). It judges the order as it stands when
-- called, so the deferred triggers below, which run at commit, see what the
-- whole transaction left, whichever table it changed.
--
-- Locks, so two transactions can never both pass on each other's uncommitted
-- change (each lock is taken BEFORE the read it protects, and every read below
-- is its own statement, so under read committed it sees what the transaction
-- it waited for committed):
--   * ONE advisory key for every order and line check, one-bigint
--     hashtextextended('ship_box_orders', 42060), exclusive: two transactions
--     that change one order's lines, or one changing its lines while another
--     upgrades it, are checked one after the other. One key, not one per
--     order: a transaction's deferred checks run in the order its row events
--     were queued, so per-order keys could be taken in opposite orders by two
--     transactions that touch two orders, and deadlock. It is an advisory
--     key, not the order's row lock, because these checks run at commit,
--     after the writer already holds item row locks: a row lock taken here
--     would invert the storefront edit's order (order row, then items). The
--     key is held only by these checks, which take no row lock after it, and
--     each check is a few indexed reads, so holding it to commit costs a
--     commit at most that long. A line check always takes it (p_mode 'lines':
--     a concurrent upgrade may not be visible yet); an order-row check only
--     once its own row shows an upgrade (p_mode 'order': a standard order's
--     status or payment change cannot break the rule, and the upgrade's own
--     check takes the key);
--   * a per-product advisory key, one-bigint
--     hashtextextended('ship_box_product_' || product_id, 42060): the order
--     and line checks hold it SHARED for every product of the order's lines
--     (ascending id), a product turning digital takes it EXCLUSIVE before it
--     looks for orders. Whichever comes second sees the first: a product
--     check that runs after an order committed finds that order; an order
--     check that runs after a product committed reads it digital. The product
--     path takes no 'ship_box_orders' (p_mode 'product'), so the paths never
--     wait on each other in a cycle;
--   * one key for all product checks, 'ship_box_products' (same seed), taken
--     exclusive before the per-product key by every product turning digital:
--     two products of one order turning digital at once are checked one
--     after the other. Order and line checks never take it.
DROP FUNCTION IF EXISTS storefront.assert_ship_speed_box(bigint);
DROP FUNCTION IF EXISTS storefront.assert_ship_speed_box(bigint, boolean);
CREATE OR REPLACE FUNCTION storefront.assert_ship_speed_box(p_order_id bigint, p_mode text) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_speed text;
  v_status text;
  v_number text;
  v_product bigint;
BEGIN
  IF p_mode = 'order' THEN
    -- this transaction's own row: standard or cancelled needs nothing
    SELECT o.ship_speed, o.status::text INTO v_speed, v_status FROM storefront.orders o WHERE o.id = p_order_id;
    IF NOT FOUND OR v_speed = 'standard' OR v_status = 'cancelled' THEN
      RETURN;
    END IF;
  END IF;
  IF p_mode IN ('order', 'lines') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_orders', 42060));
  END IF;
  -- a new statement after the key: what the transaction it waited for committed
  SELECT o.ship_speed, o.status::text, o.order_number INTO v_speed, v_status, v_number
  FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND OR v_speed = 'standard' OR v_status = 'cancelled' THEN
    RETURN;
  END IF;
  IF p_mode IN ('order', 'lines') THEN
    FOR v_product IN
      SELECT DISTINCT gbp.product_id
      FROM storefront.order_items i
      JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
      WHERE i.order_id = p_order_id
      ORDER BY gbp.product_id
    LOOP
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('ship_box_product_' || v_product, 42060));
    END LOOP;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM storefront.order_items i
    JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
    JOIN public.products p ON p.id = gbp.product_id
    WHERE i.order_id = p_order_id AND NOT i.direct_ship AND NOT p.digital
  ) THEN
    RAISE EXCEPTION 'Faster shipping is for the box we ship, and order % would have nothing in it: COA reports are digital, and the vendor ships direct-ship lines.', v_number
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:shipSpeed';
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.orders_ship_speed_needs_box() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM storefront.assert_ship_speed_box(NEW.id, 'order');
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_ship_speed_needs_box ON storefront.orders;
CREATE CONSTRAINT TRIGGER orders_ship_speed_needs_box
  AFTER INSERT OR UPDATE ON storefront.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_ship_speed_needs_box();

-- an order's lines changing alone (a line deleted, made direct-ship, moved)
CREATE OR REPLACE FUNCTION storefront.order_items_ship_speed_needs_box() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM storefront.assert_ship_speed_box(NEW.order_id, 'lines');
  ELSIF TG_OP = 'DELETE' OR NEW.order_id = OLD.order_id THEN
    PERFORM storefront.assert_ship_speed_box(OLD.order_id, 'lines');
  ELSE
    -- a line moved between orders: both checked (under the one orders key)
    PERFORM storefront.assert_ship_speed_box(LEAST(OLD.order_id, NEW.order_id), 'lines');
    PERFORM storefront.assert_ship_speed_box(GREATEST(OLD.order_id, NEW.order_id), 'lines');
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS order_items_ship_speed_needs_box ON storefront.order_items;
CREATE CONSTRAINT TRIGGER order_items_ship_speed_needs_box
  AFTER INSERT OR UPDATE OR DELETE ON storefront.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION storefront.order_items_ship_speed_needs_box();

-- a product turning digital (Ops' digital flag; a COA is digital from its
-- insert, 1790102000): every upgraded order holding it must keep a box
CREATE OR REPLACE FUNCTION storefront.products_ship_speed_needs_box() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_order bigint;
BEGIN
  -- two products turning digital at once (each the last other line we ship
  -- of one order) are checked one after the other: every product check holds
  -- this one key first, so the second reads the first's product digital.
  -- Order checks never take it, so it adds no cycle with them.
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_products', 42060));
  -- then this product's key exclusive, BEFORE the order search: an order check
  -- holding it shared finishes (and commits) first, so the search below, a new
  -- statement, finds the order it committed; one that comes later waits and
  -- reads the product digital (see assert_ship_speed_box)
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_product_' || NEW.id, 42060));
  FOR v_order IN
    SELECT DISTINCT i.order_id
    FROM storefront.order_items i
    JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
    JOIN storefront.orders o ON o.id = i.order_id
    WHERE gbp.product_id = NEW.id AND o.ship_speed <> 'standard' AND o.status::text <> 'cancelled'
    ORDER BY i.order_id
  LOOP
    PERFORM storefront.assert_ship_speed_box(v_order, 'product');
  END LOOP;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS products_ship_speed_needs_box ON public.products;
CREATE CONSTRAINT TRIGGER products_ship_speed_needs_box
  AFTER UPDATE OF digital ON public.products
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.digital AND NOT OLD.digital)
  EXECUTE FUNCTION storefront.products_ship_speed_needs_box();

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790107100_expedited_shipping.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790107100_expedited_shipping.sql');
