-- 1790107000: orders ship only to US addresses, and an order shipped outside
-- the lower 48 states pays $10 more shipping, shown as its own line.
--
-- Ian, 2026-12-04: "enforce shipping location rules for participation. Only
-- US addresses (including US territories such as puerto rico) can
-- participate. Any shipments outside the continuous 48 states (such as
-- alaska and hawaii) incur an additional $10 shipping fee that is noted as
-- such for the customer." Asked where, he chose group buys AND the store
-- (the $10 goes to whoever ships the order, inside its shipping), and no
-- military addresses (AA / AE / AP stay out).
--
-- A US ship-to is a state code: the 50 states, DC, and the five inhabited
-- territories (PR, GU, VI, AS, MP). storefront.ship_state_ok(code) is that
-- list. CHECKs bind it on group-buy orders, store orders and member profiles
-- (a profile may still have no state yet). Every existing row holds one of
-- them (2026-12-04), so the CHECKs validate in place.
--
-- Remote = outside the contiguous 48 states and DC: AK, HI and the five
-- territories. storefront.remote_shipping_usd(code) is the surcharge: 10.00
-- for those, 0 for the rest. storefront.orders (group buys) and
-- storefront.store_orders gain remote_shipping_usd, the part of
-- shipping_fee_usd that is the surcharge, which the buyer sees on its own
-- line. shipping_fee_usd stays the whole shipping the order pays, so every
-- reader that sums money carries the surcharge with no change: Ops' import
-- (which takes an order's shipping fee as stated and recomputes nothing),
-- seller payouts and the collective's fee, the P² quote's
-- customer_shipping_charge_usd and the PRT order (both written from the
-- store order's shipping), and the order webhook's "shipping paid".
--
-- The trigger storefront.orders_remote_shipping (on both tables: BEFORE
-- INSERT, and BEFORE UPDATE OF state_code, shipping_fee_usd,
-- remote_shipping_usd) refuses a row whose surcharge is not its state's, or
-- is more than its shipping: every writer prices it and none can drop it.
-- A status, payment or note update never re-checks it. On a group-buy order
-- to a remote state it also refuses any such write unless the transaction
-- set storefront.ship_region = 'remote-10' (the storefront's pricing
-- transaction does): an older build editing that order would otherwise keep
-- remote_shipping_usd at $10 while rewriting shipping and the total without
-- it. This is the surcharge's own rollback floor, beside 1790106900's
-- storefront.pricing mark for shipping steps; a later change an older build
-- can't honour bumps 'remote-10' here and in the storefront together.
--
-- Order of release: this file first, then p2collective-app (which lists it in
-- REQUIRED_MIGRATIONS). Between the two, the running storefront still writes
-- remote_shipping_usd = 0 and no mark, so an order to a remote state is
-- refused with a plain sentence until the new build is live; the contiguous
-- states are unaffected. Idempotent.

CREATE OR REPLACE FUNCTION storefront.ship_state_ok(p_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_code IN (
    'AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME',
    'MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI',
    'SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY',
    'PR','GU','VI','AS','MP')
$$;
COMMENT ON FUNCTION storefront.ship_state_ok(text) IS
  'A US ship-to state code: the 50 states, DC and the inhabited territories (PR, GU, VI, AS, MP); no military codes (1790107000). p2collective-app lib/customers/ship-region.ts US_STATES is the same list.';

CREATE OR REPLACE FUNCTION storefront.remote_shipping_usd(p_code text) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_code IN ('AK','HI','PR','GU','VI','AS','MP') THEN 10.00 ELSE 0.00 END::numeric(12,2)
$$;
COMMENT ON FUNCTION storefront.remote_shipping_usd(text) IS
  'The shipping surcharge of an order shipped outside the contiguous 48 states and DC: 10.00 for AK, HI and the territories, else 0 (1790107000). p2collective-app lib/customers/ship-region.ts remoteShippingCents is the same rule.';

ALTER TABLE storefront.orders ADD COLUMN IF NOT EXISTS remote_shipping_usd numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE storefront.store_orders ADD COLUMN IF NOT EXISTS remote_shipping_usd numeric(12,2) NOT NULL DEFAULT 0;
COMMENT ON COLUMN storefront.orders.remote_shipping_usd IS
  'The part of shipping_fee_usd that is the outside-the-lower-48 surcharge (storefront.remote_shipping_usd(state_code)); shown to the member as its own line (1790107000).';
COMMENT ON COLUMN storefront.store_orders.remote_shipping_usd IS
  'The part of shipping_fee_usd that is the outside-the-lower-48 surcharge (storefront.remote_shipping_usd(state_code)); shown to the buyer as its own line (1790107000).';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_ship_state_us' AND conrelid = 'storefront.orders'::regclass) THEN
    ALTER TABLE storefront.orders ADD CONSTRAINT orders_ship_state_us CHECK (storefront.ship_state_ok(state_code));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_orders_ship_state_us' AND conrelid = 'storefront.store_orders'::regclass) THEN
    ALTER TABLE storefront.store_orders ADD CONSTRAINT store_orders_ship_state_us CHECK (storefront.ship_state_ok(state_code));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_profiles_ship_state_us' AND conrelid = 'storefront.customer_profiles'::regclass) THEN
    ALTER TABLE storefront.customer_profiles ADD CONSTRAINT customer_profiles_ship_state_us CHECK (state_code IS NULL OR storefront.ship_state_ok(state_code));
  END IF;
END
$$;

-- An UNPAID order already shipping to a remote state would go on to be paid at
-- a total without the surcharge (the trigger below checks only writes of the
-- shipping). There are none when this file is written (no group-buy order
-- exists yet, and no store order ships outside the lower 48); if one appears
-- before it is applied, applying refuses and names it, for the organizers to
-- settle by hand first. Paid, shipped and cancelled orders keep what they
-- were charged.
DO $$
DECLARE v_list text;
BEGIN
  SELECT string_agg(order_number, ', ' ORDER BY order_number) INTO v_list FROM (
    SELECT order_number FROM storefront.orders
     WHERE status = 'unpaid' AND storefront.remote_shipping_usd(state_code) > 0 AND remote_shipping_usd = 0
    UNION ALL
    SELECT order_number FROM storefront.store_orders
     WHERE status = 'unpaid' AND storefront.remote_shipping_usd(state_code) > 0 AND remote_shipping_usd = 0
  ) unpaid_remote;
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION '1790107000: unpaid orders ship outside the lower 48 without the $10 surcharge: %. Cancel or settle them first.', v_list;
  END IF;
END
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

DROP TRIGGER IF EXISTS orders_remote_shipping ON storefront.orders;
CREATE TRIGGER orders_remote_shipping
  BEFORE INSERT OR UPDATE OF state_code, shipping_fee_usd, remote_shipping_usd ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_remote_shipping_check();

DROP TRIGGER IF EXISTS store_orders_remote_shipping ON storefront.store_orders;
CREATE TRIGGER store_orders_remote_shipping
  BEFORE INSERT OR UPDATE OF state_code, shipping_fee_usd, remote_shipping_usd ON storefront.store_orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_remote_shipping_check();

INSERT INTO claude_migrations_applied (filename)
SELECT '1790107000_us_ship_to_remote_surcharge.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790107000_us_ship_to_remote_surcharge.sql');
