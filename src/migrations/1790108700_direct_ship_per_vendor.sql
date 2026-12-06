-- 1790108700: the whole-order direct-ship size counts each vendor's direct
-- lines on their own.
--
-- Ian, 2026-12-06, on 1790107700: "I need to make sure this applies to items
-- that are from the same vendor. most products in this buy are from the same
-- vendor except for T100 which will be from another vendor and doesnt count
-- towards the 50. We dont want direct shipping on that at all".
--
-- 1790107700 counted every physical kit of the order, whichever vendor, so a
-- line the vendor doesn't ship direct (T100, freight 0) still counted toward
-- the size. Now, on a campaign with public.group_buys.direct_ship_over_kits =
-- N, the kits that count are a vendor's DIRECT lines only (physical, and
-- group_buy_products.direct_freight_usd above 0), per vendor: a vendor's lines
-- may ship direct only when the order holds MORE than N kits of that vendor's
-- direct lines. The order still makes one choice: when it ships anything
-- direct, every direct line of every vendor over the size ships direct, and
-- nothing else does (a vendor under the size, a line without direct ship and
-- a COA report all ship from us). With one direct-ship vendor in a buy this
-- is exactly "more than N of that vendor's kits".
--
-- Only storefront.assert_direct_ship_order changes (same signature, same key
-- taken first: 'ship_box_orders', 42060, before it reads the size, the order
-- and its lines). The triggers that call it, the mode guard and
-- v_direct_freight (already one box group per order and vendor) are as
-- 1790107700 left them. No campaign has a size yet (checked when applied), so
-- no order changes standing. p2collective.app counts the same way
-- (lib/pricing.ts directVendors); an older build that counts every physical
-- kit is refused at commit when the two disagree, never the reverse.

CREATE OR REPLACE FUNCTION storefront.assert_direct_ship_order(p_order_id bigint) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_over integer;
  v_status text;
  v_number text;
  v_direct boolean;
  v_mismatch boolean;
  v_short_vendor text;
  v_short_kits numeric;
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
  WITH line AS (
    SELECT i.direct_ship, i.qty, gbp.vendor_id,
           -- both columns are NOT NULL; read exactly as the storefront does (a null would be physical, no freight)
           (NOT COALESCE(p.digital, false) AND COALESCE(gbp.direct_freight_usd, 0) > 0) AS direct_line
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
         -- the line ships direct exactly when it is a direct line of a vendor over the size
         COALESCE(bool_or(l.direct_ship IS DISTINCT FROM (l.direct_line AND pv.kits > v_over)), false),
         -- a direct line of a vendor at the size or under: name that vendor and its kits
         (array_agg(v.code ORDER BY pv.kits) FILTER (WHERE l.direct_ship AND l.direct_line AND pv.kits <= v_over))[1],
         (array_agg(pv.kits ORDER BY pv.kits) FILTER (WHERE l.direct_ship AND l.direct_line AND pv.kits <= v_over))[1]
    INTO v_direct, v_mismatch, v_short_vendor, v_short_kits
  FROM line l
  JOIN per_vendor pv ON pv.vendor_id = l.vendor_id
  JOIN public.vendors v ON v.id = l.vendor_id;
  IF NOT v_direct THEN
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

COMMENT ON COLUMN public.group_buys.direct_ship_over_kits IS
  'NULL = direct ship is chosen per line. A number N = one choice for the whole order: a vendor''s direct-ship lines (physical, direct freight above 0) go direct when the order holds MORE than N kits of them, and nothing else does (1790107700, counted per vendor since 1790108700).';

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790108700_direct_ship_per_vendor.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790108700_direct_ship_per_vendor.sql');
