-- 1790109700: a line ships direct because the vendor does, not because it
-- charges freight; and a campaign may hold direct ship to a product over a size.
--
-- Ian, 2026-12-09, on Elora & More 2.0 (campaign 30, "Whole order, over kits"
-- 49): nobody could pick direct ship, because a line counted as one the vendor
-- ships direct only when group_buy_products.direct_freight_usd was above 0, and
-- YUAN-TAI charges nothing. "there is no freight charge from vendor, why does it
-- have to be set above 0", then "yes build it, but the vendor ships direct in
-- this case is enabled if the total quantity of the order is 50 or above. in
-- other campaigns it might be only if one product is above a certain amount like
-- 30"; asked what may go direct then, he chose "Only that product".
--
-- 1) group_buy_products.vendor_ships_direct: the line is one the vendor ships
--    straight to the member (Ops' line form, "Vendor ships direct"). It replaces
--    "direct freight above 0" everywhere that decided whether a line may go
--    direct: p2collective.app's offer and pricing (lib/campaigns/queries.ts,
--    lib/orders/place.ts), Ops' Add order (MemberOrderDialog) and the order check
--    below. direct_freight_usd stays what it always was, the vendor's charge per
--    box, and may be 0. Every line that had freight above 0 (and is not a COA
--    report) is ticked here, so nothing offered today stops being offered. A COA
--    report or another digital product is never ticked (trigger below). The flag
--    routes nothing on Ops' own copy: v_direct_freight, Fulfillment and the
--    order sheet's "Direct ship from vendor" read order_items.direct_ship, and
--    base44 campaigns take each line's choice from base44.
--
-- 2) group_buys.direct_ship_line_over_kits: NULL keeps direct ship a choice per
--    line on any ticked line, at any quantity. A number N (0 to 999) lets a
--    ticked line go direct only when the order holds MORE than N kits of THAT
--    product (half kits half); each line is judged on its own, and the member
--    still chooses. It is the per-line twin of direct_ship_over_kits (the whole
--    order, per vendor, 1790107700 / 1790108700), and a campaign uses at most
--    one of the two (CHECK group_buys_direct_ship_one_size). Set in Campaign
--    Setup → Campaign ("Each product, over kits") by updateGroupBuy, under the
--    storefront's campaign lock 42010 and compare-and-set like the other size.
--    Changing it, like the other size, reaches orders written after it only, and
--    it takes the commit-time order checks' key first (group_buys_direct_ship_mode)
--    so a check and a change are judged one after the other. Per line with or
--    without a minimum is ONE mode for the vendor freight (each line boxed on its
--    own), so moving between them is never refused; moving to or from the whole
--    order stays refused once an order has a direct line (1790107700).
--
-- storefront.assert_direct_ship_order (same signature, same key taken first,
-- the same triggers call it) now judges every campaign, not only whole-order
-- ones: per line, a line that ships direct must be ticked "Vendor ships direct"
-- and not a COA report, and over the per-product size when the campaign sets
-- one; whole order, as 1790108700 with the tick in place of the freight. No
-- storefront order has a direct line today (checked when written), so no order
-- changes standing. An older storefront build (freight > 0 = offered) offers
-- nothing on a ticked $0-freight line, and a direct line it would still send on
-- an unticked or too-small line is refused at commit: it can fail, never place
-- the wrong order. An older Ops release keeps saving lines through its own
-- upsert, which neither sets nor clears the tick.

ALTER TABLE public.group_buy_products
  ADD COLUMN IF NOT EXISTS vendor_ships_direct boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.group_buy_products.vendor_ships_direct IS
  'The vendor ships this line straight to the member: members may choose direct ship on it (p2collective.app, Ops Add order), under the campaign''s size if it has one. Never on a COA report or other digital product. Freight (direct_freight_usd) is separate and may be 0 (1790109700).';

-- every line that offered direct ship until now (freight above 0, a physical product) keeps offering it
UPDATE public.group_buy_products gbp
   SET vendor_ships_direct = true
  FROM public.products p
 WHERE p.id = gbp.product_id
   AND gbp.direct_freight_usd > 0
   AND NOT p.digital
   AND NOT public.is_coa_sku(p.sku_code)
   AND NOT gbp.vendor_ships_direct;

-- a COA report (or any digital product) is a file, not a box: no vendor ships it
CREATE OR REPLACE FUNCTION public.group_buy_products_vendor_ships_direct() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_sku text;
BEGIN
  IF NOT NEW.vendor_ships_direct THEN
    RETURN NEW;
  END IF;
  SELECT p.sku_code INTO v_sku
  FROM public.products p
  WHERE p.id = NEW.product_id AND (p.digital OR public.is_coa_sku(p.sku_code));
  IF FOUND THEN
    RAISE EXCEPTION '% is a COA report (digital): no vendor ships it direct. Untick "Vendor ships direct".', v_sku
      USING ERRCODE = 'check_violation', HINT = 'field:vendor_ships_direct';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS group_buy_products_vendor_ships_direct ON public.group_buy_products;
CREATE TRIGGER group_buy_products_vendor_ships_direct
  BEFORE INSERT OR UPDATE OF vendor_ships_direct, product_id ON public.group_buy_products
  FOR EACH ROW EXECUTE FUNCTION public.group_buy_products_vendor_ships_direct();

ALTER TABLE public.group_buys
  ADD COLUMN IF NOT EXISTS direct_ship_line_over_kits integer;

ALTER TABLE public.group_buys DROP CONSTRAINT IF EXISTS group_buys_direct_ship_line_over_kits;
ALTER TABLE public.group_buys ADD CONSTRAINT group_buys_direct_ship_line_over_kits CHECK (
  direct_ship_line_over_kits IS NULL OR direct_ship_line_over_kits BETWEEN 0 AND 999
);

-- one size or the other: a product size (per line) or a whole-order size (per vendor)
ALTER TABLE public.group_buys DROP CONSTRAINT IF EXISTS group_buys_direct_ship_one_size;
ALTER TABLE public.group_buys ADD CONSTRAINT group_buys_direct_ship_one_size CHECK (
  direct_ship_over_kits IS NULL OR direct_ship_line_over_kits IS NULL
);

COMMENT ON COLUMN public.group_buys.direct_ship_line_over_kits IS
  'NULL = a line ticked "Vendor ships direct" may go direct at any quantity. A number N = only when the order holds MORE than N kits of that product (half kits half); each line on its own. Never set with direct_ship_over_kits (1790109700).';

COMMENT ON COLUMN public.group_buys.direct_ship_over_kits IS
  'NULL = direct ship is chosen per line. A number N = one choice for the whole order: a vendor''s lines ticked "Vendor ships direct" (not COA reports) go direct when the order holds MORE than N kits of them, and nothing else does (1790107700, counted per vendor since 1790108700, by the tick since 1790109700).';

-- The one rule for every writer, run at commit by the triggers of 1790107700.
CREATE OR REPLACE FUNCTION storefront.assert_direct_ship_order(p_order_id bigint) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_over integer;
  v_line_over integer;
  v_status text;
  v_number text;
  v_direct boolean;
  v_mismatch boolean;
  v_short_vendor text;
  v_short_kits numeric;
  v_not_offered text;
  v_short_line text;
  v_short_line_kits numeric;
BEGIN
  -- the key first: every read below is a new statement after it
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_orders', 42060));
  SELECT gb.direct_ship_over_kits, gb.direct_ship_line_over_kits, o.status::text, o.order_number
    INTO v_over, v_line_over, v_status, v_number
  FROM storefront.orders o JOIN public.group_buys gb ON gb.id = o.group_buy_id
  WHERE o.id = p_order_id;
  -- no order (deleted with its lines), or a cancelled order
  IF NOT FOUND OR v_status = 'cancelled' THEN
    RETURN;
  END IF;
  WITH line AS (
    SELECT i.direct_ship, i.qty, gbp.vendor_id,
           concat_ws(' ', p.name, p.mass_label) AS name,
           -- a line the vendor ships direct: ticked, and not a COA report (the storefront reads it the same way)
           (COALESCE(gbp.vendor_ships_direct, false) AND NOT COALESCE(p.digital, false)) AS direct_line
    FROM storefront.order_items i
    JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
    JOIN public.products p ON p.id = gbp.product_id
    WHERE i.order_id = p_order_id
  ), per_vendor AS (
    -- each vendor's direct kits: its direct lines only, half kits half
    SELECT vendor_id, COALESCE(SUM(qty) FILTER (WHERE direct_line), 0) AS kits
    FROM line GROUP BY vendor_id
  )
  SELECT COALESCE(bool_or(l.direct_ship), false),
         -- whole order: the line ships direct exactly when it is a direct line of a vendor over the size
         COALESCE(bool_or(l.direct_ship IS DISTINCT FROM (l.direct_line AND pv.kits > v_over)), false),
         -- whole order: a direct line of a vendor at the size or under, that vendor and its kits
         (array_agg(v.code ORDER BY pv.kits) FILTER (WHERE l.direct_ship AND l.direct_line AND pv.kits <= v_over))[1],
         (array_agg(pv.kits ORDER BY pv.kits) FILTER (WHERE l.direct_ship AND l.direct_line AND pv.kits <= v_over))[1],
         -- per line: a line sent direct that the vendor doesn't ship direct
         (array_agg(l.name ORDER BY l.name) FILTER (WHERE l.direct_ship AND NOT l.direct_line))[1],
         -- per line with a product size: a direct line at the size or under, and its kits
         (array_agg(l.name ORDER BY l.qty, l.name) FILTER (WHERE l.direct_ship AND l.direct_line AND l.qty <= v_line_over))[1],
         (array_agg(l.qty ORDER BY l.qty, l.name) FILTER (WHERE l.direct_ship AND l.direct_line AND l.qty <= v_line_over))[1]
    INTO v_direct, v_mismatch, v_short_vendor, v_short_kits, v_not_offered, v_short_line, v_short_line_kits
  FROM line l
  JOIN per_vendor pv ON pv.vendor_id = l.vendor_id
  JOIN public.vendors v ON v.id = l.vendor_id;
  IF NOT v_direct THEN
    RETURN;
  END IF;
  IF v_over IS NULL THEN
    -- direct ship chosen line by line
    IF v_not_offered IS NOT NULL THEN
      RAISE EXCEPTION '%: the vendor doesn''t ship this line direct on this group buy, so order % ships it from us.',
        v_not_offered, v_number
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
    END IF;
    IF v_short_line IS NOT NULL THEN
      RAISE EXCEPTION 'Direct ship from the vendor is for more than % kits of one product on this group buy, and order % has % of %. It ships from us instead.',
        v_line_over, v_number, trim_scale(v_short_line_kits), v_short_line
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
    END IF;
    RETURN;
  END IF;
  IF v_short_vendor IS NOT NULL THEN
    RAISE EXCEPTION 'Direct ship from the vendor is for more than % kits from one vendor on this group buy (COA reports and lines it doesn''t ship direct don''t count), and order % has % from %. It ships from us instead.',
      v_over, v_number, trim_scale(v_short_kits), v_short_vendor
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
  IF v_mismatch THEN
    RAISE EXCEPTION 'On this group buy direct ship is one choice for the whole order: every direct-ship line of a vendor over the size goes direct, and nothing else does. Order % mixes the two.',
      v_number
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
END
$fn$;

-- Either size: taken under the order checks' key. The MODE (per line, with or
-- without a product size, or whole order) is fixed once any order of the
-- campaign, in any status, has a direct line, as 1790107700 set it.
CREATE OR REPLACE FUNCTION public.group_buys_direct_ship_mode() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.direct_ship_over_kits IS NOT DISTINCT FROM OLD.direct_ship_over_kits
     AND NEW.direct_ship_line_over_kits IS NOT DISTINCT FROM OLD.direct_ship_line_over_kits THEN
    RETURN NEW;
  END IF;
  -- an order check in flight commits first, and this size reaches the orders written after it;
  -- one that runs later reads this size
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
      RAISE EXCEPTION 'Orders on this group buy already have direct-ship lines chosen line by line (cancelled ones count: they can come back), so direct ship can''t become one choice per order now: their vendor freight would be counted again. Leave the whole-order size blank.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:directShipOverKits';
    ELSE
      RAISE EXCEPTION 'Orders on this group buy already ship direct as whole orders (cancelled ones count: they can come back), so direct ship can''t go back to a choice per line now. Change the whole-order size instead of clearing it.'
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:directShipOverKits';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS group_buys_direct_ship_mode ON public.group_buys;
CREATE TRIGGER group_buys_direct_ship_mode
  BEFORE UPDATE OF direct_ship_over_kits, direct_ship_line_over_kits ON public.group_buys
  FOR EACH ROW EXECUTE FUNCTION public.group_buys_direct_ship_mode();

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790109700_vendor_ships_direct.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790109700_vendor_ships_direct.sql');
