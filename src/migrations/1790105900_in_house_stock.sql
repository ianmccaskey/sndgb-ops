-- In-house stock: a campaign line can sell stock we already own.
--
-- Ian, 2026-11-30: a new group buy "will utilize stock on hand … since its
-- on hand and we own it there is no specific vendor for it and no cost. We
-- can enter in a cost of good so as to track what our internal cost is for
-- profit tracking." Until now every campaign line named a real vendor and
-- its unit cost was ALSO what that vendor was owed (v_product_profit
-- owed_to_vendor_usd → v_vendor_balances → the dashboard's "Owed to
-- Vendors", Financials wallet coverage, the Planner), so a cost of goods
-- typed on an on-hand line read as a debt nobody would ever pay.
--
-- So a vendor row can stand for OUR OWN STOCK:
--   * vendors.in_house — set when the vendor is added (Vendors → Add vendor,
--     "In-house stock") and never changed after (trigger): flipping it would
--     turn a cost of goods into a debt, or hide one.
--   * a line under an in-house vendor keeps its unit cost as the cost of
--     goods: v_product_profit still subtracts final count × unit cost (and
--     any testing / freight typed on the line) from the line's profit, so
--     v_group_buy_pnl and every payout read the real margin. Its
--     owed_to_vendor_usd is 0, and v_vendor_balances leaves in-house vendors
--     out, so nothing reads as owed, unpaid or overpaid.
--   * nothing pays it or buys from it: a vendor payment to an in-house
--     vendor, or attributed to a line under one, refuses; so does an
--     "Other" item bought from one and a stock-plan line for one. A line
--     moves to an in-house vendor only while it has no vendor payment and
--     no stock-plan line (the same guards, from the other side).
--   * v_moq_progress / v_product_profit carry vendor_in_house (appended, so
--     existing readers, the storefront's included, are unchanged).
--
-- Members still see the vendor's code on the line (p2collective.app's
-- campaign page shows v_moq_progress.vendor_code), so the in-house vendor's
-- code is what they read there, e.g. ON HAND.
--
-- Races: in_house never changes, so a check that reads it is stable. A
-- line's vendor CAN change, so the payment and stock-plan checks hold the
-- line FOR SHARE before reading its vendor, and the line's own check runs
-- in a BEFORE UPDATE trigger, which fires only once the row is locked: a
-- vendor change and a payment on the same line serialize, and whichever
-- waits re-reads what the other committed.

ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS in_house boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.vendors.in_house IS
  'Stock we already own (1790105900): its lines'' unit cost is our cost of goods, counted in profit, never owed or paid. Set at creation, never changed.';

-- 1. The flag is fixed once the vendor exists ---------------------------

CREATE OR REPLACE FUNCTION public.vendors_in_house_fixed()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW.in_house IS DISTINCT FROM OLD.in_house THEN
    RAISE EXCEPTION '% %, and that never changes. Add a new vendor code instead.',
      OLD.code,
      CASE WHEN OLD.in_house THEN 'is in-house stock' ELSE 'is a vendor, not in-house stock' END
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS vendors_in_house_fixed ON public.vendors;
CREATE TRIGGER vendors_in_house_fixed
  BEFORE UPDATE ON public.vendors
  FOR EACH ROW EXECUTE FUNCTION public.vendors_in_house_fixed();

-- 2. No vendor payment to in-house stock --------------------------------

CREATE OR REPLACE FUNCTION public.vendor_payments_not_in_house()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_code text;
BEGIN
  SELECT v.code INTO v_code
    FROM public.vendors v
   WHERE v.id = NEW.vendor_id AND v.in_house;

  IF v_code IS NULL AND NEW.group_buy_product_id IS NOT NULL THEN
    -- hold the line first: its vendor may be changing right now
    PERFORM 1 FROM public.group_buy_products gbp
     WHERE gbp.id = NEW.group_buy_product_id
       FOR SHARE;
    SELECT v.code INTO v_code
      FROM public.group_buy_products gbp
      JOIN public.vendors v ON v.id = gbp.vendor_id
     WHERE gbp.id = NEW.group_buy_product_id AND v.in_house;
  END IF;

  IF v_code IS NOT NULL THEN
    RAISE EXCEPTION '% is in-house stock: nothing is owed for it, so it takes no vendor payment.', v_code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS vendor_payments_not_in_house ON public.vendor_payments;
CREATE TRIGGER vendor_payments_not_in_house
  BEFORE INSERT OR UPDATE OF vendor_id, group_buy_product_id ON public.vendor_payments
  FOR EACH ROW EXECUTE FUNCTION public.vendor_payments_not_in_house();

-- 3. An "Other" item is bought from a vendor; in-house stock sells none.
--    A PREORDERED at-cost row says its kits were already bought from the
--    line's vendor, and reallocateAtCostAdjustment records that money as a
--    vendor payment if the sale falls through: never on an in-house line
--    (the payment would refuse and the receivable would be stranded). A
--    plain at-cost row (a sale at our cost, nothing bought) is fine. ------

CREATE OR REPLACE FUNCTION public.admin_adjustments_not_in_house()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_code text;
BEGIN
  IF NEW.group_buy_product_id IS NULL AND NEW.vendor_id IS NOT NULL THEN
    SELECT v.code INTO v_code
      FROM public.vendors v
     WHERE v.id = NEW.vendor_id AND v.in_house;
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION '% is in-house stock: an Other item is something bought from a vendor. Pick the vendor it comes from.', v_code
        USING ERRCODE = 'check_violation', HINT = 'field:vendor';
    END IF;
  ELSIF NEW.group_buy_product_id IS NOT NULL AND NEW.pricing = 'cost' AND NEW.preordered THEN
    -- hold the line first: its vendor may be changing right now
    PERFORM 1 FROM public.group_buy_products gbp
     WHERE gbp.id = NEW.group_buy_product_id
       FOR SHARE;
    SELECT v.code INTO v_code
      FROM public.group_buy_products gbp
      JOIN public.vendors v ON v.id = gbp.vendor_id
     WHERE gbp.id = NEW.group_buy_product_id AND v.in_house;
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'That product is % (in-house stock): nothing was bought from a vendor, so it can''t be marked preordered.', v_code
        USING ERRCODE = 'check_violation', HINT = 'field:preordered';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS admin_adjustments_not_in_house ON public.admin_adjustments;
CREATE TRIGGER admin_adjustments_not_in_house
  BEFORE INSERT OR UPDATE OF vendor_id, group_buy_product_id, pricing, preordered ON public.admin_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.admin_adjustments_not_in_house();

-- 4. The stock planner buys kits; on-hand stock is not bought ------------

CREATE OR REPLACE FUNCTION public.stock_plan_items_not_in_house()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_code text;
BEGIN
  PERFORM 1 FROM public.group_buy_products gbp
   WHERE gbp.id = NEW.group_buy_product_id
     FOR SHARE;
  SELECT v.code INTO v_code
    FROM public.group_buy_products gbp
    JOIN public.vendors v ON v.id = gbp.vendor_id
   WHERE gbp.id = NEW.group_buy_product_id AND v.in_house;
  IF v_code IS NOT NULL THEN
    RAISE EXCEPTION 'That product is % (in-house stock): we already own it, so the planner has nothing to buy.', v_code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS stock_plan_items_not_in_house ON public.stock_plan_items;
CREATE TRIGGER stock_plan_items_not_in_house
  BEFORE INSERT OR UPDATE OF group_buy_product_id ON public.stock_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.stock_plan_items_not_in_house();

-- 5. A line moves to in-house stock only with nothing bought for it -----
--
-- ...and an in-house line never carries ordered_from_vendor_at ("Mark
-- placed"): there is no vendor order to place, the Products page shows
-- "on hand" instead of that control, and deleteAdjustment refuses to remove
-- an unreceived at-cost row while the flag is set — a flag nobody can see
-- or clear would lock those rows. So moving a line that is marked placed
-- refuses (clear it first), and stamping an in-house line refuses.

CREATE OR REPLACE FUNCTION public.group_buy_products_in_house_move()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_code text;
BEGIN
  SELECT v.code INTO v_code
    FROM public.vendors v
   WHERE v.id = NEW.vendor_id AND v.in_house;
  IF v_code IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.ordered_from_vendor_at IS NOT NULL THEN
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
      RAISE EXCEPTION 'This line is marked placed with its vendor, so it can''t move to % (in-house stock). Click "placed" on its row to clear that first.', v_code
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:vendor';
    END IF;
    RAISE EXCEPTION '% is in-house stock: there is no vendor order to mark placed.', v_code
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    IF EXISTS (SELECT 1 FROM public.vendor_payments vp WHERE vp.group_buy_product_id = NEW.id) THEN
      RAISE EXCEPTION 'This line has vendor payments, so it can''t move to % (in-house stock). Remove the payments on the Vendors page first.', v_code
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:vendor';
    END IF;
    IF EXISTS (SELECT 1 FROM public.stock_plan_items spi WHERE spi.group_buy_product_id = NEW.id) THEN
      RAISE EXCEPTION 'This line is in the stock plan, so it can''t move to % (in-house stock). Remove it from the Planner first.', v_code
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:vendor';
    END IF;
    IF EXISTS (SELECT 1 FROM public.admin_adjustments a
                WHERE a.group_buy_product_id = NEW.id AND a.pricing = 'cost' AND a.preordered) THEN
      RAISE EXCEPTION 'This line has preordered at-cost kits (already bought from its vendor), so it can''t move to % (in-house stock).', v_code
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:vendor';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS group_buy_products_in_house_move ON public.group_buy_products;
CREATE TRIGGER group_buy_products_in_house_move
  BEFORE UPDATE OF vendor_id, ordered_from_vendor_at ON public.group_buy_products
  FOR EACH ROW EXECUTE FUNCTION public.group_buy_products_in_house_move();

-- 6. Views: the flag rides along; in-house cost is never owed -----------

CREATE OR REPLACE VIEW public.v_moq_progress AS
 SELECT gbp.id AS group_buy_product_id,
    gbp.group_buy_id,
    gb.name AS group_buy_name,
    p.sku_code,
    p.name AS product_name,
    p.mass_label,
    v.code AS vendor_code,
    gbp.unit_cost_usd,
    gbp.gb_price_usd,
    gbp.target_moq,
    COALESCE(d.demand_qty, 0::numeric) AS demand_qty,
    COALESCE(a.adjustment_qty, 0::numeric) AS adjustment_qty,
    COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric) AS final_count,
    COALESCE(d.demand_qty, 0::numeric) >= gbp.target_moq::numeric AS moq_met,
        CASE
            WHEN gbp.cost_tier_qty IS NOT NULL AND gbp.cost_tier_price IS NOT NULL THEN round(gbp.cost_tier_price * ceil((COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric)) / gbp.cost_tier_qty::numeric), 2)
            ELSE round(
            CASE
                WHEN (COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric)) > 0::numeric THEN ceil(COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric))
                ELSE COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric)
            END * gbp.unit_cost_usd, 2)
        END AS vendor_order_value_usd,
    gbp.ordered_from_vendor_at,
    gbp.status,
        CASE
            WHEN (COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric)) > 0::numeric THEN ceil(COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric))
            ELSE COALESCE(d.demand_qty, 0::numeric) + COALESCE(a.adjustment_qty, 0::numeric)
        END AS ordered_kits,
    v.in_house AS vendor_in_house
   FROM group_buy_products gbp
     JOIN group_buys gb ON gb.id = gbp.group_buy_id
     JOIN products p ON p.id = gbp.product_id
     JOIN vendors v ON v.id = gbp.vendor_id
     LEFT JOIN ( SELECT oi.group_buy_product_id,
            sum(
                CASE
                    WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty)
                    ELSE 0::numeric
                END) AS demand_qty
           FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
          WHERE o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])
          GROUP BY oi.group_buy_product_id) d ON d.group_buy_product_id = gbp.id
     LEFT JOIN ( SELECT admin_adjustments.group_buy_product_id,
            sum(admin_adjustments.qty) AS adjustment_qty
           FROM admin_adjustments
          WHERE NOT (admin_adjustments.pricing = 'cost'::text AND admin_adjustments.preordered)
          GROUP BY admin_adjustments.group_buy_product_id) a ON a.group_buy_product_id = gbp.id;

CREATE OR REPLACE VIEW public.v_product_profit AS
 SELECT m.group_buy_product_id,
    m.group_buy_id,
    m.group_buy_name,
    m.sku_code,
    m.product_name,
    m.mass_label,
    m.vendor_code,
    m.unit_cost_usd,
    m.gb_price_usd,
    m.target_moq,
    m.demand_qty,
    m.adjustment_qty,
    m.final_count,
    m.moq_met,
    m.vendor_order_value_usd,
    m.ordered_from_vendor_at,
    m.status,
    gbp.margin_usd,
    gbp.testing_cost_usd,
    gbp.freight_usd,
        CASE
            WHEN m.final_count > 0::numeric THEN round(gbp.testing_cost_usd / m.final_count, 4)
            ELSE 0::numeric
        END AS testing_per_unit_usd,
        CASE
            WHEN m.final_count > 0::numeric THEN gbp.freight_usd
            ELSE 0::numeric
        END AS freight_per_unit_usd,
        CASE
            WHEN m.final_count > 0::numeric THEN round((m.final_count * m.gb_price_usd - m.vendor_order_value_usd - COALESCE(pv.price_variance_usd, 0::numeric) - gbp.testing_cost_usd - gbp.freight_usd * m.ordered_kits) / m.final_count, 4)
            ELSE 0::numeric
        END AS net_profit_per_unit_usd,
        CASE
            WHEN m.final_count > 0::numeric THEN round(m.final_count * m.gb_price_usd - m.vendor_order_value_usd - COALESCE(pv.price_variance_usd, 0::numeric) - gbp.testing_cost_usd - gbp.freight_usd * m.ordered_kits, 2)
            ELSE 0::numeric
        END AS total_product_profit_usd,
        CASE
            -- in-house stock (1790105900): the cost is ours, owed to no one
            WHEN m.vendor_in_house THEN 0::numeric
            WHEN m.final_count > 0::numeric THEN m.vendor_order_value_usd + COALESCE(pv.price_variance_usd, 0::numeric)
            ELSE 0::numeric
        END AS owed_to_vendor_usd,
    round(m.final_count * m.gb_price_usd, 2) AS expected_revenue_usd,
    m.ordered_kits,
    COALESCE(pv.price_variance_usd, 0::numeric) AS price_variance_usd,
    m.vendor_in_house
   FROM v_moq_progress m
     JOIN group_buy_products gbp ON gbp.id = m.group_buy_product_id
     LEFT JOIN ( SELECT vp.group_buy_product_id,
            sum(vp.amount_usd - vp.list_value_usd) AS price_variance_usd
           FROM vendor_payments vp
          WHERE vp.list_value_usd IS NOT NULL
          GROUP BY vp.group_buy_product_id) pv ON pv.group_buy_product_id = m.group_buy_product_id;

CREATE OR REPLACE VIEW public.v_vendor_balances AS
 WITH keys AS (
         SELECT v_1.id AS vendor_id,
            pp.group_buy_id
           FROM v_product_profit pp
             JOIN vendors v_1 ON v_1.code = pp.vendor_code
        UNION
         SELECT a.vendor_id,
            a.group_buy_id
           FROM admin_adjustments a
          WHERE a.group_buy_product_id IS NULL
        UNION
         SELECT vp.vendor_id,
            vp.group_buy_id
           FROM vendor_payments vp
        ), prod AS (
         SELECT v_1.id AS vendor_id,
            pp.group_buy_id,
            sum(pp.owed_to_vendor_usd) AS product_owed_usd,
            sum(
                CASE
                    WHEN pp.final_count > 0::numeric THEN pp.freight_usd * pp.ordered_kits
                    ELSE 0::numeric
                END) AS product_freight_usd,
            sum(pp.ordered_kits) AS kits_demand
           FROM v_product_profit pp
             JOIN vendors v_1 ON v_1.code = pp.vendor_code
          GROUP BY v_1.id, pp.group_buy_id
        ), vp AS (
         SELECT vendor_payments.vendor_id,
            vendor_payments.group_buy_id,
            sum(vendor_payments.amount_usd) AS paid_usd,
            sum(COALESCE(vendor_payments.kits_qty, 0::numeric)) AS kits_paid,
            sum(COALESCE(vendor_payments.freight_usd, 0::numeric)) AS freight_paid_usd,
            sum(vendor_payments.amount_usd) FILTER (WHERE vendor_payments.group_buy_product_id IS NULL AND vendor_payments.freight_usd IS NULL) AS other_paid_usd
           FROM vendor_payments
          GROUP BY vendor_payments.vendor_id, vendor_payments.group_buy_id
        ), df AS (
         SELECT v_direct_freight.vendor_id,
            v_direct_freight.group_buy_id,
            sum(v_direct_freight.direct_freight_usd) AS direct_freight_usd
           FROM v_direct_freight
          GROUP BY v_direct_freight.vendor_id, v_direct_freight.group_buy_id
        ), oa AS (
         SELECT a.vendor_id,
            a.group_buy_id,
            sum(COALESCE(a.expected_usd, 0::numeric)) AS other_owed_usd
           FROM admin_adjustments a
          WHERE a.group_buy_product_id IS NULL
          GROUP BY a.vendor_id, a.group_buy_id
        ), t AS (
         SELECT k.vendor_id,
            k.group_buy_id,
            COALESCE(prod.product_owed_usd, 0::numeric) AS product_owed_usd,
            COALESCE(prod.product_freight_usd, 0::numeric) + COALESCE(df.direct_freight_usd, 0::numeric) AS freight_demand_usd,
            COALESCE(prod.kits_demand, 0::numeric) AS kits_demand,
            COALESCE(vp.paid_usd, 0::numeric) AS paid_usd,
            COALESCE(vp.kits_paid, 0::numeric) AS kits_paid,
            COALESCE(vp.freight_paid_usd, 0::numeric) AS freight_paid_usd,
            COALESCE(df.direct_freight_usd, 0::numeric) AS direct_freight_demand_usd,
            COALESCE(oa.other_owed_usd, 0::numeric) AS other_owed_usd,
            COALESCE(vp.other_paid_usd, 0::numeric) AS other_paid_usd
           FROM keys k
             LEFT JOIN prod ON prod.vendor_id = k.vendor_id AND prod.group_buy_id = k.group_buy_id
             LEFT JOIN vp ON vp.vendor_id = k.vendor_id AND vp.group_buy_id = k.group_buy_id
             LEFT JOIN df ON df.vendor_id = k.vendor_id AND df.group_buy_id = k.group_buy_id
             LEFT JOIN oa ON oa.vendor_id = k.vendor_id AND oa.group_buy_id = k.group_buy_id
        )
 SELECT t.vendor_id,
    v.code AS vendor_code,
    t.group_buy_id,
    gb.name AS group_buy_name,
    t.product_owed_usd + t.freight_demand_usd + t.other_owed_usd AS owed_usd,
    t.product_owed_usd,
    t.freight_demand_usd,
    t.kits_demand,
    t.paid_usd,
    t.kits_paid,
    t.freight_paid_usd,
    t.product_owed_usd + t.freight_demand_usd + t.other_owed_usd - t.paid_usd AS balance_usd,
        CASE
            WHEN t.paid_usd = 0::numeric THEN 'unpaid'::text
            WHEN t.paid_usd < (t.product_owed_usd + t.freight_demand_usd + t.other_owed_usd) THEN 'partial'::text
            WHEN t.paid_usd = (t.product_owed_usd + t.freight_demand_usd + t.other_owed_usd) THEN 'paid'::text
            ELSE 'OVERPAID'::text
        END AS pay_status,
    t.direct_freight_demand_usd,
    t.other_owed_usd,
    t.other_paid_usd
   FROM t
     JOIN vendors v ON v.id = t.vendor_id
     JOIN group_buys gb ON gb.id = t.group_buy_id
  -- in-house stock (1790105900) is owed nothing and takes no payment
  WHERE NOT v.in_house;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790105900_in_house_stock.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790105900_in_house_stock.sql');
