-- 1790110400: a p2collective.app order with no payment of its own there
-- reconciles on the rail of the payment verified in Ops.
--
-- Ian 2026-12-11, order 2026-E2-236: the member picked ETH, paid on Solana,
-- and the hash was added in Ops (the site takes no Solana hash on an ETH
-- order). The payment verified on SOL while the order stayed on the ETH rail,
-- so the ETH card counted $545.07 that sits in the Solana wallet: "so is this
-- still being incorrectly attributed to Eth?" Three orders paid in cash or by
-- Venmo sat on the ETH card the same way. Told it changes the rule that only
-- the member's own payment on the site sets a storefront order's rail: "Yes,
-- make the change".
--
-- The rail of a storefront order (orders.payment_rail) was set by the import
-- alone: the mapper (src/lib/mapStorefrontOrder.ts) takes it from the live
-- claims on p2collective.app, else from the option picked at checkout. That
-- stays. What is new is the "else":
--
--   * a live claim there (not rejected, with a hash or a receipt): the mapper's
--     rail, untouched;
--   * none: the rail the order's verified money in Ops sits on. The rail picked
--     at checkout when any of it is there; else the one network its on-chain
--     money sits on (a cash top-up beside it changes nothing); else the cash
--     rail for cash, Venmo, Zelle and PayPal. 'other' names no rail and says
--     nothing;
--   * none, and no such money, or on-chain money on several networks, none of
--     them the one picked: the option picked at checkout, as before.
--
-- An order with a refund recorded keeps the rail it has: a refund is recorded
-- on the order's own rail (addOrderRefund), so moving the order afterwards
-- would take the refund off one card and its wallet's outflow off another
-- (Codex round 1). Removing the refund reads the rail again. A live claim still
-- decides through the import, as before; none can be made on such an order,
-- because only an overpaid order is refunded and p2collective.app takes no
-- payment on a paid one (lib/payments/submit.ts).
--
-- Only VERIFIED money with an amount counts. A pending hash or an unpriced
-- native coin (mismatch) moves nothing.
--
-- It is enforced for every writer, where the two facts change:
--   * on public.payments: whatever lands, rejects, re-points or removes a
--     payment re-reads the order's rail in the same transaction (every such
--     writer already holds the order's 42001 lock), and so does removing a
--     refund;
--   * on public.orders: an import writing the mapper's rail gets the same
--     answer, so the next pull never puts the checkout rail back.
-- A claim made or rejected on p2collective.app makes the order due for import
-- (its digest covers the claims), and that import settles the rail again.
--
-- Every change of a storefront order's rail, the import's own included, now
-- leaves an audit row (storefront_order_rail_changed, from and to).
--
-- base44, pasted and manual orders are not touched: their rail is corrected
-- with updateOrderRail, which also pushes it to the ordering app. Nothing here
-- changes what an order is billed or has received.

-- What the rail of a storefront order is, when the rule has an answer; NULL
-- when it has none (not a storefront copy, or a live claim decides). p_current
-- is the rail the order has now.
CREATE OR REPLACE FUNCTION public.storefront_order_rail(p_order_id bigint, p_order_number text, p_group_buy_id bigint, p_raw jsonb, p_current public.payment_rail)
RETURNS public.payment_rail
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN EXISTS (
             -- the mapper's own test of a live claim
             SELECT 1 FROM storefront.payments sp
             WHERE sp.gb_order_id = so.id
               AND sp.status <> 'rejected'
               AND (COALESCE(sp.tx_hash, '') <> '' OR COALESCE(sp.receipt_ref, '') <> '')
           ) THEN NULL
           WHEN EXISTS (SELECT 1 FROM public.order_refunds rf WHERE rf.order_id = p_order_id) THEN p_current
           WHEN m.rails IS NULL OR so.payment_rail::text = ANY (m.rails) THEN so.payment_rail
           WHEN cardinality(array_remove(m.rails, 'cash')) = 1 THEN (array_remove(m.rails, 'cash'))[1]::public.payment_rail
           WHEN m.rails = ARRAY['cash'] THEN 'cash'::public.payment_rail
           ELSE so.payment_rail
         END
  FROM storefront.orders so
  CROSS JOIN LATERAL (
    -- the rails the order's verified money in Ops sits on; NULL when none
    SELECT array_agg(DISTINCT CASE WHEN p.method::text IN ('eth', 'sol', 'base') THEN p.method::text ELSE 'cash' END) AS rails
    FROM public.payments p
    WHERE p.order_id = p_order_id
      AND p.status = 'verified'
      AND p.amount_usd > 0
      AND p.method::text IN ('eth', 'sol', 'base', 'cash', 'venmo', 'zelle', 'paypal')
  ) m
  WHERE p_raw->>'source' = 'storefront'
    AND so.id::text = p_raw->>'storefront_order_id'
    AND so.order_number = p_order_number
    AND so.group_buy_id = p_group_buy_id
$$;

COMMENT ON FUNCTION public.storefront_order_rail(bigint, text, bigint, jsonb, public.payment_rail) IS
  'The rail a p2collective.app order reconciles on when no live claim there decides it: the rail its verified Ops money sits on (the one picked at checkout if any is there, else its one network, else cash for cash, venmo, zelle, paypal; other says nothing), else the rail picked at checkout; an order with a refund keeps the rail it has. NULL when the import''s mapper decides (a live claim) or the order is not a storefront copy. 1790110400.';

REVOKE ALL ON FUNCTION public.storefront_order_rail(bigint, text, bigint, jsonb, public.payment_rail) FROM PUBLIC;

-- An import (or anything else) writing a storefront order's rail.
CREATE OR REPLACE FUNCTION public.orders_storefront_rail() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.payment_rail := COALESCE(
    public.storefront_order_rail(NEW.id, NEW.order_number, NEW.group_buy_id, NEW.raw_import, OLD.payment_rail),
    NEW.payment_rail);
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.orders_storefront_rail() FROM PUBLIC;

-- the tables in one order, ahead of the triggers: a write in flight finishes first
LOCK TABLE public.orders, public.payments, public.order_refunds IN SHARE ROW EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS orders_storefront_rail ON public.orders;
DROP TRIGGER IF EXISTS orders_storefront_rail_audit ON public.orders;
DROP TRIGGER IF EXISTS payments_storefront_rail ON public.payments;
DROP TRIGGER IF EXISTS order_refunds_storefront_rail ON public.order_refunds;

CREATE TRIGGER orders_storefront_rail
  BEFORE UPDATE OF payment_rail ON public.orders
  FOR EACH ROW
  WHEN (NEW.raw_import->>'source' = 'storefront')
  EXECUTE FUNCTION public.orders_storefront_rail();

CREATE OR REPLACE FUNCTION public.orders_storefront_rail_audit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('orders', NEW.id::text, 'storefront_order_rail_changed', 'trigger',
          jsonb_build_object('payment_rail', OLD.payment_rail),
          jsonb_build_object('order_id', NEW.id, 'payment_rail', NEW.payment_rail));
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.orders_storefront_rail_audit() FROM PUBLIC;

CREATE TRIGGER orders_storefront_rail_audit
  AFTER UPDATE OF payment_rail ON public.orders
  FOR EACH ROW
  WHEN (NEW.raw_import->>'source' = 'storefront' AND OLD.payment_rail IS DISTINCT FROM NEW.payment_rail)
  EXECUTE FUNCTION public.orders_storefront_rail_audit();

-- A payment in Ops landed, changed or went, or a refund went: the order's rail
-- is read again.
CREATE OR REPLACE FUNCTION public.payments_storefront_rail() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.orders o
  SET payment_rail = r.rail
  FROM (
    SELECT x.id, public.storefront_order_rail(x.id, x.order_number, x.group_buy_id, x.raw_import, x.payment_rail) AS rail
    FROM public.orders x
    WHERE x.id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.order_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.order_id END)
      AND x.raw_import->>'source' = 'storefront'
  ) r
  WHERE o.id = r.id
    AND r.rail IS NOT NULL
    AND o.payment_rail IS DISTINCT FROM r.rail;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.payments_storefront_rail() FROM PUBLIC;

CREATE TRIGGER payments_storefront_rail
  AFTER INSERT OR DELETE OR UPDATE OF status, method, amount_usd, order_id ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_storefront_rail();

-- the refund was what kept the order on its rail
CREATE TRIGGER order_refunds_storefront_rail
  AFTER DELETE ON public.order_refunds
  FOR EACH ROW EXECUTE FUNCTION public.payments_storefront_rail();

-- The orders already on the wrong card.
UPDATE public.orders o
SET payment_rail = r.rail
FROM (
  SELECT x.id, public.storefront_order_rail(x.id, x.order_number, x.group_buy_id, x.raw_import, x.payment_rail) AS rail
  FROM public.orders x
  WHERE x.raw_import->>'source' = 'storefront'
) r
WHERE o.id = r.id
  AND r.rail IS NOT NULL
  AND o.payment_rail IS DISTINCT FROM r.rail;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110400_rail_follows_ops_payment.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110400_rail_follows_ops_payment.sql');
