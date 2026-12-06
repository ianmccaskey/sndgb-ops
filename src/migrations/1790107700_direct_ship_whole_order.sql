-- 1790107700: a campaign may make direct ship ONE choice for the whole order,
-- open only to an order holding more than a set number of physical kits.
--
-- Ian, 2026-12-06: "In most buys we allow direct shipping of a single item if
-- its more than a minimum number. For this upcoming buy we allow direct ship
-- if the total of physical products (not COA, they dont count) exceeds 30",
-- then "build it but make the whole order minimum number a setting in
-- campaign setup", with the defaults he was offered: one choice for the whole
-- order; an edit or cancel that brings the order back to the number or under
-- returns it to our box; the vendor's freight counted per order and vendor,
-- not per line; an order that ships wholly direct still pays the campaign's
-- shipping fee (as every direct line does today).
--
-- public.group_buys.direct_ship_over_kits: NULL (every campaign today) keeps
-- direct ship as it was, a choice per line on any line whose
-- group_buy_products.direct_freight_usd is above 0. A number N (0 to 999)
-- makes it the order's choice: a live storefront order of that campaign that
-- ships anything direct holds MORE than N physical kits (lines whose product
-- is not digital, so never a COA report; half kits count half), and then
-- every line the vendor can ship direct (physical, direct_freight_usd above 0)
-- ships direct and no other line does. It is set in Campaign Setup →
-- Campaign (updateGroupBuy, under the storefront's campaign lock 42010, so a
-- placement in flight finishes with the number it read).
--
-- p2collective.app prices and offers it (lib/pricing.ts, the order builder,
-- placement and edits under 42010), and Ops' "Add order" for a member sends
-- through the same placement. The rule is also bound here for every writer:
-- storefront.assert_direct_ship_order(order), run at commit by deferred
-- constraint triggers when a line of storefront.order_items is added, removed
-- or changes quantity, product, order or direct flag, and when an order is
-- brought back from cancelled or moved to another campaign (any other order
-- change, a payment or a cancel, is not judged). It judges the order as the
-- transaction leaves it, with the campaign's number and lines as they stand
-- then; a number, a line's freight or a product's digital flag changed later
-- reaches the orders written after it, never an order nobody edits (like the
-- shipping steps of 1790106900). An older storefront build, which offers a
-- choice per line, is refused at commit on such a campaign instead of placing
-- a mixed order, so no writer mark is needed.
--
-- The MODE (per line, or whole order) cannot switch once any order of the
-- campaign has a direct line, here or in Ops' imported copy, whatever its
-- status: a cancelled or refunded order may come back, and its vendor freight
-- would then be counted under the other rule (group_buys_direct_ship_mode).
-- The number itself may change while the mode stays.
--
-- Lock: the commit-time order checks share ONE advisory key, the one-bigint
-- hashtextextended('ship_box_orders', 42060) of 1790107100's box rule, which
-- every line write already takes at commit. The check takes it exclusive
-- FIRST and only then reads the campaign's number, the order and its lines,
-- each a new statement, so it sees what the transaction it waited for
-- committed; a change of a campaign's number takes the same key before it
-- looks for direct orders. So an order check and a number change are judged
-- one after the other: the later one sees the earlier. One key, not one per
-- order or campaign, for the reason 1790107100 gives (a transaction's deferred
-- checks run in the order its row events were queued), and the same key as
-- the box rule, so the two commit-time checks can never take two keys in
-- opposite orders. No row lock is taken at commit.
--
-- v_direct_freight (Ops' own copy, public.order_items, as imported): on a
-- campaign with a number, the direct lines of one order that one vendor ships
-- at one rate and box size pack together, so the boxes are
-- CEIL(those kits / box size) for the group, not one count per line. The
-- view keeps one row per campaign line and its columns: a group's boxes and
-- freight sit on its first physical line (lowest campaign line id), which
-- every reader sums per vendor and campaign anyway. Campaigns without a
-- number are counted per line exactly as before, and since the mode can't
-- switch once any order has a direct line, no order's freight is ever
-- repacked, a cancelled one brought back included.

ALTER TABLE public.group_buys
  ADD COLUMN IF NOT EXISTS direct_ship_over_kits integer;

ALTER TABLE public.group_buys DROP CONSTRAINT IF EXISTS group_buys_direct_ship_over_kits;
ALTER TABLE public.group_buys ADD CONSTRAINT group_buys_direct_ship_over_kits CHECK (
  direct_ship_over_kits IS NULL OR direct_ship_over_kits BETWEEN 0 AND 999
);

COMMENT ON COLUMN public.group_buys.direct_ship_over_kits IS
  'NULL = direct ship is chosen per line. A number N = one choice for the whole order, open to an order of MORE than N physical kits (COA reports never count), and then every line the vendor ships direct does (1790107700).';

-- The one whole-order rule. Called at commit by the trigger below.
CREATE OR REPLACE FUNCTION storefront.assert_direct_ship_order(p_order_id bigint) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_over integer;
  v_status text;
  v_number text;
  v_direct boolean;
  v_kits numeric;
  v_mismatch boolean;
BEGIN
  -- the key first: every read below is a new statement after it
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_orders', 42060));
  SELECT gb.direct_ship_over_kits, o.status::text, o.order_number INTO v_over, v_status, v_number
  FROM storefront.orders o JOIN public.group_buys gb ON gb.id = o.group_buy_id
  WHERE o.id = p_order_id;
  -- no order (deleted with its lines), direct ship chosen per line, or a cancelled order
  IF NOT FOUND OR v_over IS NULL OR v_status = 'cancelled' THEN
    RETURN;
  END IF;
  SELECT COALESCE(bool_or(i.direct_ship), false),
         COALESCE(SUM(i.qty) FILTER (WHERE NOT p.digital), 0),
         COALESCE(bool_or(i.direct_ship IS DISTINCT FROM (NOT p.digital AND gbp.direct_freight_usd > 0)), false)
    INTO v_direct, v_kits, v_mismatch
  FROM storefront.order_items i
  JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
  JOIN public.products p ON p.id = gbp.product_id
  WHERE i.order_id = p_order_id;
  IF NOT v_direct THEN
    RETURN;
  END IF;
  IF v_kits <= v_over THEN
    RAISE EXCEPTION 'Direct ship from the vendor is for orders of more than % kits on this group buy (COA reports don''t count), and order % has %. It ships from us instead.',
      v_over, v_number, trim_scale(v_kits)
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
  IF v_mismatch THEN
    RAISE EXCEPTION 'On this group buy direct ship is one choice for the whole order: every line the vendor ships direct goes direct, and nothing else does. Order % mixes the two.',
      v_number
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.order_items_direct_ship_whole_order() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM storefront.assert_direct_ship_order(NEW.order_id);
  ELSIF TG_OP = 'DELETE' OR NEW.order_id = OLD.order_id THEN
    PERFORM storefront.assert_direct_ship_order(OLD.order_id);
  ELSE
    -- a line moved between orders: both checked, under the one key
    PERFORM storefront.assert_direct_ship_order(LEAST(OLD.order_id, NEW.order_id));
    PERFORM storefront.assert_direct_ship_order(GREATEST(OLD.order_id, NEW.order_id));
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS order_items_direct_ship_whole_order ON storefront.order_items;
CREATE CONSTRAINT TRIGGER order_items_direct_ship_whole_order
  AFTER INSERT OR DELETE OR UPDATE OF qty, direct_ship, group_buy_product_id, order_id ON storefront.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION storefront.order_items_direct_ship_whole_order();

-- an order brought back from cancelled, or moved to another campaign, is judged
-- like a line write (no other order change is: a payment never re-judges it)
CREATE OR REPLACE FUNCTION storefront.orders_direct_ship_whole_order() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM storefront.assert_direct_ship_order(NEW.id);
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_direct_ship_whole_order ON storefront.orders;
CREATE CONSTRAINT TRIGGER orders_direct_ship_whole_order
  AFTER UPDATE OF status, group_buy_id ON storefront.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN ((OLD.status::text = 'cancelled' AND NEW.status::text <> 'cancelled') OR OLD.group_buy_id IS DISTINCT FROM NEW.group_buy_id)
  EXECUTE FUNCTION storefront.orders_direct_ship_whole_order();

-- A campaign's number: taken under the order checks' key, and the mode (per
-- line or whole order) fixed once any order of the campaign, in any status,
-- has a direct line, on the storefront or in Ops' imported copy.
CREATE OR REPLACE FUNCTION public.group_buys_direct_ship_mode() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.direct_ship_over_kits IS NOT DISTINCT FROM OLD.direct_ship_over_kits THEN
    RETURN NEW;
  END IF;
  -- an order check in flight commits first, and this number reaches the orders written after it;
  -- one that runs later reads this number
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_orders', 42060));
  IF (OLD.direct_ship_over_kits IS NULL) <> (NEW.direct_ship_over_kits IS NULL)
     -- every status and every line, removed ones too: what is cancelled, refunded or removed may come back
     AND (EXISTS (SELECT 1
                  FROM storefront.order_items i
                  JOIN storefront.orders o ON o.id = i.order_id
                  WHERE o.group_buy_id = NEW.id AND i.direct_ship)
          OR EXISTS (SELECT 1
                     FROM public.order_items oi
                     JOIN public.group_buy_products gbp ON gbp.id = oi.group_buy_product_id
                     WHERE gbp.group_buy_id = NEW.id AND oi.direct_ship)) THEN
    IF OLD.direct_ship_over_kits IS NULL THEN
      RAISE EXCEPTION 'Orders on this group buy already have direct-ship lines chosen line by line (cancelled ones count: they can come back), so direct ship can''t become one choice per order now: their vendor freight would be counted again. Leave the size blank.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:directShipOverKits';
    ELSE
      RAISE EXCEPTION 'Orders on this group buy already ship direct as whole orders (cancelled ones count: they can come back), so direct ship can''t go back to a choice per line now. Change the size instead of clearing it.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:directShipOverKits';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS group_buys_direct_ship_mode ON public.group_buys;
CREATE TRIGGER group_buys_direct_ship_mode
  BEFORE UPDATE OF direct_ship_over_kits ON public.group_buys
  FOR EACH ROW EXECUTE FUNCTION public.group_buys_direct_ship_mode();

-- Freight: per box group (see the header). Same columns, same types, same
-- grain (one row per campaign line), so v_vendor_balances, v_group_buy_pnl and
-- the actions that read it need no change.
CREATE OR REPLACE VIEW public.v_direct_freight AS
WITH direct_lines AS (
  SELECT oi.id AS order_item_id,
         oi.order_id,
         gbp.id AS gbp_id,
         gbp.vendor_id,
         gbp.direct_freight_usd AS rate,
         gbp.direct_box_kits AS box_kits,
         p.digital,
         COALESCE(oi.qty_override, oi.qty) AS qty,
         CASE WHEN gb.direct_ship_over_kits IS NOT NULL
              -- whole-order campaign: one order's lines from one vendor at one rate and box size pack together
              THEN 'o' || oi.order_id || ':' || gbp.vendor_id || ':' || gbp.direct_freight_usd || ':' || gbp.direct_box_kits
              -- every other campaign: each line packs on its own, as before
              ELSE 'l' || oi.id
         END AS box_group
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
  JOIN group_buys gb ON gb.id = gbp.group_buy_id
  JOIN products p ON p.id = gbp.product_id
  WHERE oi.direct_ship
    AND oi.removed_at IS NULL
    AND COALESCE(oi.qty_override, oi.qty) > 0
    AND o.status NOT IN ('cancelled', 'refunded')
    AND gbp.direct_freight_usd > 0
), boxed AS (
  SELECT d.gbp_id,
         CEIL(SUM(d.qty) OVER (PARTITION BY d.box_group) / d.box_kits::numeric) AS group_boxes,
         ROW_NUMBER() OVER (PARTITION BY d.box_group ORDER BY d.digital, d.gbp_id, d.order_item_id) AS rn
  FROM direct_lines d
)
SELECT gbp.id AS group_buy_product_id,
       gbp.group_buy_id,
       gbp.vendor_id,
       v.code AS vendor_code,
       p.sku_code,
       COUNT(*) AS direct_lines,
       SUM(CASE WHEN b.rn = 1 THEN b.group_boxes ELSE 0 END) AS boxes,
       SUM(CASE WHEN b.rn = 1 THEN b.group_boxes ELSE 0 END) * gbp.direct_freight_usd AS direct_freight_usd
FROM boxed b
JOIN group_buy_products gbp ON gbp.id = b.gbp_id
JOIN vendors v ON v.id = gbp.vendor_id
JOIN products p ON p.id = gbp.product_id
GROUP BY gbp.id, gbp.group_buy_id, gbp.vendor_id, v.code, p.sku_code, gbp.direct_freight_usd;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790107700_direct_ship_whole_order.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790107700_direct_ship_whole_order.sql');
