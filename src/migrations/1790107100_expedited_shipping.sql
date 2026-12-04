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
--   * orders_ship_speed_needs_box (deferred to commit, so the items written
--     in the same transaction count): an upgraded live order holds at least
--     one line WE ship. A COA report (digital) and a vendor-direct line never
--     go in our box, so an order of only those cannot pay for a faster one.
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
  -- standard needs no offer; an unknown speed is the shape CHECK's to refuse
  IF NEW.ship_speed NOT IN ('ups_second_day_air', 'ups_next_day_air') THEN
    RETURN NEW;
  END IF;
  -- rollback floor: only a writer that knows the upgrade may set an upgraded
  -- order's shipping. An older storefront build re-pricing an edit would write
  -- shipping without the upgrade and leave ship_speed / expedite_fee_usd as
  -- they were, so Fulfillment would buy a label the member no longer pays for.
  -- The storefront's loadFreshInputs sets this mark; a pricing change an older
  -- build can't honour bumps the value here and there together.
  IF (TG_OP = 'INSERT' OR NEW.shipping_fee_usd IS DISTINCT FROM OLD.shipping_fee_usd
      OR NEW.ship_speed IS DISTINCT FROM OLD.ship_speed OR NEW.expedite_fee_usd IS DISTINCT FROM OLD.expedite_fee_usd)
     AND current_setting('storefront.ship_speed', true) IS DISTINCT FROM 'expedite-1' THEN
    RAISE EXCEPTION 'This order has faster shipping, which this page doesn''t know about. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:shipSpeed';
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

CREATE OR REPLACE FUNCTION storefront.orders_ship_speed_needs_box() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_speed text;
  v_status text;
BEGIN
  -- a deferred check runs at commit with NEW as it was at ITS event: judge the
  -- row as it stands now (a later statement may have cancelled it or gone back
  -- to standard)
  SELECT o.ship_speed, o.status::text INTO v_speed, v_status FROM storefront.orders o WHERE o.id = NEW.id;
  IF NOT FOUND OR v_speed = 'standard' OR v_status = 'cancelled' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM storefront.order_items i
    JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
    JOIN public.products p ON p.id = gbp.product_id
    WHERE i.order_id = NEW.id AND NOT i.direct_ship AND NOT p.digital
  ) THEN
    RAISE EXCEPTION 'Faster shipping is for the box we ship: this order has nothing in it (COA reports are digital, and the vendor ships direct-ship lines).'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:shipSpeed';
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_ship_speed_needs_box ON storefront.orders;
CREATE CONSTRAINT TRIGGER orders_ship_speed_needs_box
  AFTER INSERT OR UPDATE ON storefront.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_ship_speed_needs_box();

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790107100_expedited_shipping.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790107100_expedited_shipping.sql');
