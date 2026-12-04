-- 1790106900: a campaign's shipping fee steps up with the kits we ship.
--
-- Ian, 2026-12-04: "Create a tiered shipping fee in the campaign setup such
-- as 0-30 kits is $10, 31-60 is $20 etc". He chose which kits count: the
-- kits WE ship. A COA report (digital) and a line the vendor ships direct to
-- the member never go in our box, so they never count. Half kits count as
-- half.
--
-- group_buys.shipping_fee_usd stays what it was: the fee of every order up
-- to the first step. group_buys.shipping_tiers lists the steps above it,
--   [{"over_kits": 30, "fee_usd": 20}, {"over_kits": 60, "fee_usd": 30}]
-- An order whose shipped kits are MORE than a step's over_kits pays that
-- step's fee; the highest step it passes wins. So 30 kits pays the base
-- fee, 30.5 pays $20, 61 pays $30. [] (the default, and every campaign that
-- exists today) is the flat fee as before. A later step may be cheaper
-- (free shipping over N kits).
--
-- p2collective.app prices it (lib/pricing.ts) at placement and on every
-- edit, inside the campaign lock, from the row as it stands then; the
-- trigger below refuses a writer that does not (an older build). Ops
-- imports each order's shipping fee as the storefront stated it, as it
-- always has, and recomputes nothing: a step changed later reaches new
-- orders and edits, never an order already placed.
--
-- One shape for every writer, by CHECK group_buys_shipping_tiers_valid over
-- public.shipping_tiers_valid(): a JSON array of at most 10 objects, each
-- exactly {over_kits, fee_usd}; over_kits a positive number in half-kit
-- steps, at most 100000, strictly increasing down the list; fee_usd 0 or
-- more, whole cents, at most 100000.

CREATE OR REPLACE FUNCTION public.shipping_tiers_valid(t jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e jsonb;
  prev numeric := 0;
  k numeric;
  f numeric;
BEGIN
  IF t IS NULL OR jsonb_typeof(t) <> 'array' OR jsonb_array_length(t) > 10 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(t) LOOP
    IF jsonb_typeof(e) <> 'object'
       OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(e) AS key) IS DISTINCT FROM ARRAY['fee_usd', 'over_kits']
       OR jsonb_typeof(e -> 'over_kits') <> 'number'
       OR jsonb_typeof(e -> 'fee_usd') <> 'number' THEN
      RETURN false;
    END IF;
    k := (e ->> 'over_kits')::numeric;
    f := (e ->> 'fee_usd')::numeric;
    IF k <= prev OR k > 100000 OR k * 2 <> trunc(k * 2)
       OR f < 0 OR f > 100000 OR f * 100 <> trunc(f * 100) THEN
      RETURN false;
    END IF;
    prev := k;
  END LOOP;
  RETURN true;
END
$$;

COMMENT ON FUNCTION public.shipping_tiers_valid(jsonb) IS
  'The one shape of group_buys.shipping_tiers (1790106900): at most 10 {over_kits, fee_usd}, over_kits > 0 in half-kit steps and strictly increasing, fee_usd >= 0 in whole cents.';

ALTER TABLE public.group_buys
  ADD COLUMN IF NOT EXISTS shipping_tiers jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.group_buys
  DROP CONSTRAINT IF EXISTS group_buys_shipping_tiers_valid;
ALTER TABLE public.group_buys
  ADD CONSTRAINT group_buys_shipping_tiers_valid CHECK (public.shipping_tiers_valid(shipping_tiers));

-- Only a writer that prices by the steps may set a stepped campaign's
-- shipping. The storefront build that does says so inside its placement and
-- edit transactions (set_config('storefront.pricing', 'shipping-steps-1',
-- true), lib/orders/place.ts loadFreshInputs). An older build, still
-- serving during a rolling deploy or brought back by a rollback, never does,
-- so its order or edit for a campaign WITH steps is refused instead of
-- charging the flat fee; a campaign with none ([]) is not checked, so every
-- campaign keeps taking orders through a deploy. It fires only where
-- shipping is set: an insert, or an update that names shipping_fee_usd
-- (status, payment and cancel updates never do). A later pricing change an
-- older build cannot honour bumps the value here and in place.ts together.
CREATE OR REPLACE FUNCTION storefront.orders_shipping_steps_writer() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('storefront.pricing', true) IS DISTINCT FROM 'shipping-steps-1'
     AND EXISTS (SELECT 1 FROM public.group_buys gb
                  WHERE gb.id = NEW.group_buy_id AND gb.shipping_tiers <> '[]'::jsonb) THEN
    RAISE EXCEPTION 'This group buy''s shipping now depends on how many kits you order. Reload the page and try again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'shipping-steps';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS orders_shipping_steps_writer ON storefront.orders;
CREATE TRIGGER orders_shipping_steps_writer
  BEFORE INSERT OR UPDATE OF shipping_fee_usd ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_shipping_steps_writer();

COMMENT ON COLUMN public.group_buys.shipping_tiers IS
  'Shipping steps above shipping_fee_usd (1790106900): an order whose shipped kits (not COA reports, not vendor-direct lines; half kits count half) are more than over_kits pays fee_usd, the highest step it passes. [] = the flat fee.';

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790106900_campaign_shipping_tiers.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790106900_campaign_shipping_tiers.sql');
