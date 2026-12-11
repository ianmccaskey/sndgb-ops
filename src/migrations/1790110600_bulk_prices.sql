-- Bulk prices on a campaign line: an order (with its add-ons) holding at
-- least N kits of a product pays a lower price for every kit of it.
--
-- Ian, 2026-12-11, for Elora & More 2.0 (campaign 30), mid-buy: "If I wanted
-- to introduce tiered pricing would that be possible on this mid buy?", then
-- "this would only be on certain items" — 10+ Klowverine at $170, 10+ Elora
-- at $195, 15+ GHK/KPV at $70, 25+ NAD+ 1000 at $50, 10+ T100 at $125 — and
-- "Yes, build it" to the whole-order design: the kits a member already paid
-- for at the list price count toward the minimum and get the difference back.
--
-- 1) group_buy_products.bulk_min_kits / bulk_price_usd: both NULL (no bulk
--    price) or both set, the minimum 2 to 1000 whole kits, the price below
--    the line's own price. Set in Ops (Products / Campaign Setup line form).
--    Once any order line was priced at it, or any credit was given for it,
--    the pair is fixed (a price changed later would re-judge orders already
--    written); the line can still be closed like any other.
--
-- 2) The ORDER is the member's order to one address with its add-ons
--    (1790109200: the lead and every live part naming it). p2collective.app
--    prices a payment's line at the bulk price when that product's kits
--    across the order's live parts, this payment's included, reach the
--    minimum (half kits count half), and marks it
--    (storefront.order_items.bulk_price). Paid parts never re-price.
--
-- 3) Kits of the order already written at a higher price (parts paid before
--    the order reached the minimum, or before the bulk price existed) are
--    owed the difference: storefront.bulk_credit_owed. It is given as the
--    member's account credit (1790107400 ledger), 'given' / 'taken_back'
--    rows that name the order's first part, written only by
--    storefront.bulk_credit_settle, which keeps the running figure per order
--    and product in storefront.bulk_price_credits. The storefront settles in
--    the same transaction as the payment it writes and applies the credit to
--    that payment as usual (Ops imports it as the order's member credit);
--    what that payment can't absorb stays on the member's balance. Kits that
--    fall under the minimum again (an unpaid part edited down or cancelled)
--    take it back. Ops credits orders that qualified before any new payment
--    was written (public.credit_bulk_prices, a click in Products), the only
--    bulk credit that is emailed.
--
-- 4) Every writer is held to it at commit (deferred triggers, like the
--    direct-ship check): a line written in a transaction is at the bulk price
--    exactly when its order's kits reach the minimum; no live line stays at
--    the bulk price under it; and an order whose lines or live parts changed
--    has its bulk credit settled. An older storefront build therefore fails
--    instead of charging the list price over the minimum.
--
-- 5) Ops' product revenue counts what each order line was charged
--    (v_product_profit: kits x the line price, plus the difference of every
--    live line imported at another price), so P&L and payouts follow the bulk
--    price. Today no imported line in any campaign differs from its line's
--    price, so no existing figure moves. The credit given for earlier kits is
--    booked, when spent on the buy, as the member credit it is (Customer
--    credits).
--
-- Locks: settle takes 42010 (the campaign, as placement does; re-entrant for
-- the storefront that already holds it) then 42080 (the member's credit).
-- A change of a line's bulk pair takes 42010 too, so a placement in flight
-- finishes with the pair it read. The commit-time check takes no lock: every
-- writer of these lines holds 42010.

-- ---------------------------------------------------------------------------
-- 1) The bulk price of a line
-- ---------------------------------------------------------------------------

ALTER TABLE public.group_buy_products ADD COLUMN IF NOT EXISTS bulk_min_kits integer;
ALTER TABLE public.group_buy_products ADD COLUMN IF NOT EXISTS bulk_price_usd numeric(12,2);

COMMENT ON COLUMN public.group_buy_products.bulk_min_kits IS
  'Bulk price (1790110600): an order with its add-ons holding at least this many kits of the line pays bulk_price_usd for every one. NULL with bulk_price_usd = none. Fixed once used.';
COMMENT ON COLUMN public.group_buy_products.bulk_price_usd IS
  'Bulk price (1790110600): the price per kit at or over bulk_min_kits, below gb_price_usd. Fixed once used.';

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'group_buy_products_bulk_price' AND conrelid = 'public.group_buy_products'::regclass) THEN
    ALTER TABLE public.group_buy_products ADD CONSTRAINT group_buy_products_bulk_price CHECK (
      (bulk_min_kits IS NULL AND bulk_price_usd IS NULL)
      OR (bulk_min_kits BETWEEN 2 AND 1000 AND bulk_price_usd >= 0 AND bulk_price_usd < gb_price_usd));
  END IF;
END
$do$;

ALTER TABLE storefront.order_items ADD COLUMN IF NOT EXISTS bulk_price boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN storefront.order_items.bulk_price IS
  'The line was priced at its product''s bulk price (1790110600): the order''s kits of it, add-ons included, reached the minimum when it was written.';

-- the pair in plain sentences, and fixed once used
CREATE OR REPLACE FUNCTION public.group_buy_products_bulk_price() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_name text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.bulk_min_kits IS NOT DISTINCT FROM OLD.bulk_min_kits
     AND NEW.bulk_price_usd IS NOT DISTINCT FROM OLD.bulk_price_usd
     AND (NEW.bulk_price_usd IS NULL OR NEW.unit_cost_usd + NEW.margin_usd > NEW.bulk_price_usd) THEN
    RETURN NEW;
  END IF;
  SELECT p.name || COALESCE(' ' || p.mass_label, '') INTO v_name FROM public.products p WHERE p.id = NEW.product_id;
  IF (NEW.bulk_min_kits IS NULL) <> (NEW.bulk_price_usd IS NULL) THEN
    RAISE EXCEPTION 'Give both the minimum kits and the bulk price, or leave both empty.'
      USING ERRCODE = 'invalid_parameter_value', HINT = CASE WHEN NEW.bulk_min_kits IS NULL THEN 'field:bulk_min_kits' ELSE 'field:bulk_price_usd' END;
  END IF;
  IF NEW.bulk_min_kits IS NOT NULL AND NEW.bulk_min_kits NOT BETWEEN 2 AND 1000 THEN
    RAISE EXCEPTION 'The bulk minimum is a whole number of kits from 2 to 1000.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:bulk_min_kits';
  END IF;
  IF NEW.bulk_price_usd IS NOT NULL AND (NEW.bulk_price_usd < 0 OR NEW.bulk_price_usd >= NEW.unit_cost_usd + NEW.margin_usd) THEN
    RAISE EXCEPTION 'The bulk price of % must be below its price of $%.', COALESCE(v_name, 'this line'), NEW.unit_cost_usd + NEW.margin_usd
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:bulk_price_usd';
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.bulk_min_kits IS DISTINCT FROM OLD.bulk_min_kits OR NEW.bulk_price_usd IS DISTINCT FROM OLD.bulk_price_usd) THEN
    -- a placement in flight read the old pair under the campaign lock: it finishes first, and its lines count below
    PERFORM pg_advisory_xact_lock(42010, OLD.group_buy_id::int);
    IF EXISTS (SELECT 1 FROM storefront.order_items i WHERE i.group_buy_product_id = OLD.id AND i.bulk_price)
       -- any credit ever moved for it, even one taken back since (Codex round 1): its row stays
       OR EXISTS (SELECT 1 FROM storefront.bulk_price_credits c WHERE c.group_buy_product_id = OLD.id) THEN
      RAISE EXCEPTION 'The bulk price of % can''t change now: orders were priced or credited with it. Close the line instead if it should stop selling.', COALESCE(v_name, 'this line')
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:bulk_price_usd';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS group_buy_products_bulk_price ON public.group_buy_products;
CREATE TRIGGER group_buy_products_bulk_price
  BEFORE INSERT OR UPDATE OF bulk_min_kits, bulk_price_usd, unit_cost_usd, margin_usd ON public.group_buy_products
  FOR EACH ROW EXECUTE FUNCTION public.group_buy_products_bulk_price();

-- ---------------------------------------------------------------------------
-- 2) The credit owed to an order's earlier kits
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS storefront.bulk_price_credits (
  lead_order_id        bigint NOT NULL REFERENCES storefront.orders(id),
  group_buy_product_id bigint NOT NULL REFERENCES public.group_buy_products(id),
  auth_user_id         uuid NOT NULL,
  credited_usd         numeric(12,2) NOT NULL CHECK (credited_usd >= 0),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_order_id, group_buy_product_id)
);
CREATE INDEX IF NOT EXISTS bulk_price_credits_line_idx ON storefront.bulk_price_credits (group_buy_product_id);
COMMENT ON TABLE storefront.bulk_price_credits IS
  'Bulk price (1790110600): the account credit given for an order''s kits written above its product''s bulk price, per order (its first part) and line. Written only by storefront.bulk_credit_settle; the ledger rows are the history.';

CREATE OR REPLACE FUNCTION storefront.bulk_price_credits_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF coalesce(current_setting('storefront.credit_writer', true), '') <> 'bulk' THEN
    RAISE EXCEPTION 'Bulk price credit is written only by storefront.bulk_credit_settle.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Bulk price credit records are never deleted.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS bulk_price_credits_guard ON storefront.bulk_price_credits;
CREATE TRIGGER bulk_price_credits_guard
  BEFORE INSERT OR UPDATE OR DELETE ON storefront.bulk_price_credits
  FOR EACH ROW EXECUTE FUNCTION storefront.bulk_price_credits_guard();

-- The order (first part) an order belongs to: itself, or the part it adds to (1790109200, one level).
CREATE OR REPLACE FUNCTION storefront.order_group_lead(p_order_id bigint) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(o.adds_to_order_id, o.id) FROM storefront.orders o WHERE o.id = p_order_id
$$;

-- What an order's kits of one line are owed: nothing under the minimum (or with no bulk price); at or over it,
-- every live line NOT priced at the bulk price gets the difference to it, half kits half, rounded per line.
CREATE OR REPLACE FUNCTION storefront.bulk_credit_owed(p_lead bigint, p_gbp bigint) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN g.bulk_min_kits IS NULL OR COALESCE(k.kits, 0) < g.bulk_min_kits THEN 0::numeric
              ELSE COALESCE(k.owed, 0) END
  FROM public.group_buy_products g
  LEFT JOIN LATERAL (
    SELECT sum(i.qty) AS kits,
           sum(round(i.qty * GREATEST(i.unit_price_usd - g.bulk_price_usd, 0), 2)) FILTER (WHERE NOT i.bulk_price) AS owed
    FROM storefront.orders o
    JOIN storefront.order_items i ON i.order_id = o.id
    WHERE (o.id = p_lead OR o.adds_to_order_id = p_lead)
      AND o.status::text <> 'cancelled'
      AND i.group_buy_product_id = g.id
  ) k ON true
  WHERE g.id = p_gbp
$$;

-- For pricing one payment before it is written (p2collective.app, under the campaign lock, and its order forms
-- for display): per line of the buy with a bulk price, the kits the order's OTHER live parts hold, what their
-- kits would be owed once the order reaches the minimum, and what was already given. p_any_part is any part of
-- the order (or NULL: a new order on its own, nothing returned); p_exclude the payment being written (NULL: new).
CREATE OR REPLACE FUNCTION storefront.bulk_credit_context(p_any_part bigint, p_exclude bigint)
RETURNS TABLE (group_buy_product_id bigint, min_kits integer, bulk_price_usd numeric, other_kits numeric, owed_if_over_usd numeric, credited_usd numeric)
LANGUAGE sql STABLE AS $$
  WITH lead AS (
    SELECT COALESCE(o.adds_to_order_id, o.id) AS id, o.group_buy_id FROM storefront.orders o WHERE o.id = p_any_part
  ), lines AS (
    SELECT i.group_buy_product_id, i.qty, i.unit_price_usd, i.bulk_price
    FROM storefront.orders o
    JOIN lead ON (o.id = lead.id OR o.adds_to_order_id = lead.id)
    JOIN storefront.order_items i ON i.order_id = o.id
    WHERE o.status::text <> 'cancelled' AND o.id IS DISTINCT FROM p_exclude
  )
  SELECT g.id, g.bulk_min_kits, g.bulk_price_usd,
         COALESCE(sum(l.qty), 0),
         COALESCE(sum(round(l.qty * GREATEST(l.unit_price_usd - g.bulk_price_usd, 0), 2)) FILTER (WHERE NOT l.bulk_price), 0),
         COALESCE(max(c.credited_usd), 0)
  FROM public.group_buy_products g
  JOIN lead ON lead.group_buy_id = g.group_buy_id
  LEFT JOIN lines l ON l.group_buy_product_id = g.id
  LEFT JOIN storefront.bulk_price_credits c ON c.lead_order_id = lead.id AND c.group_buy_product_id = g.id
  WHERE g.bulk_min_kits IS NOT NULL
  GROUP BY g.id, g.bulk_min_kits, g.bulk_price_usd
$$;

-- The 1790107400 ledger takes bulk price credit too: 'given' / 'taken_back' rows that name the order (its first
-- part), written only under the writer mark 'bulk'; the organizers' own rows still name none. A bulk row given
-- with its payment is stamped as needing no email (the order page says it); Ops' catch-up credit is emailed.
ALTER TABLE storefront.member_credit_entries DROP CONSTRAINT IF EXISTS member_credit_entries_shape;
ALTER TABLE storefront.member_credit_entries ADD CONSTRAINT member_credit_entries_shape CHECK (
  (kind IN ('given', 'taken_back') AND store_order_id IS NULL
    AND reason IS NOT NULL AND btrim(reason) <> '' AND char_length(reason) <= 500)
  OR (kind IN ('spent', 'returned') AND num_nonnulls(gb_order_id, store_order_id) = 1 AND reason IS NULL));

CREATE OR REPLACE FUNCTION storefront.member_credit_entries_guard()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  v_writer text := coalesce(current_setting('storefront.credit_writer', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Credit history is never deleted.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- the one change: the storefront worker stamping, once, that the "credit given" email went out
    IF (to_jsonb(NEW) - 'notified_at') IS DISTINCT FROM (to_jsonb(OLD) - 'notified_at')
       OR OLD.notified_at IS NOT NULL OR NEW.notified_at IS NULL THEN
      RAISE EXCEPTION 'Credit history never changes; only the email stamp is set, once.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.notified_at IS NOT NULL AND v_writer <> 'bulk' THEN
    RAISE EXCEPTION 'A new credit row is not emailed yet.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind IN ('given', 'taken_back') THEN
    IF v_writer = 'organizers' AND NEW.gb_order_id IS NULL THEN
      RETURN NEW;
    END IF;
    IF v_writer = 'bulk' AND NEW.gb_order_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Credit is given or taken back only by carrying out a request (storefront.member_credit_carry_out) or by the bulk price (storefront.bulk_credit_settle).' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind IN ('spent', 'returned') AND v_writer <> 'order' THEN
    RAISE EXCEPTION 'Credit is spent or returned only by setting an order''s credit_usd.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;

-- Bring an order's bulk price credit to what its kits are owed now, for every line of the buy with a bulk price
-- that the order holds or was credited for. Returns the movement (+ given, - taken back). An order with no
-- account takes none (it is never part of a bigger order). p_email: whether a credit given here is emailed
-- (Ops' catch-up; the storefront's, given with a payment, is not).
CREATE OR REPLACE FUNCTION storefront.bulk_credit_settle(p_order_id bigint, p_actor text, p_email boolean DEFAULT false)
RETURNS numeric
LANGUAGE plpgsql AS $fn$
DECLARE
  v_lead    bigint;
  v_gb      bigint;
  v_member  uuid;
  v_number  text;
  v_total   numeric := 0;
  v_owed    numeric;
  v_had     numeric;
  v_delta   numeric;
  v_kits    numeric;
  r         record;
BEGIN
  IF p_actor IS NULL OR btrim(p_actor) = '' THEN
    RAISE EXCEPTION 'A bulk price credit names who settled it.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT COALESCE(o.adds_to_order_id, o.id), o.group_buy_id INTO v_lead, v_gb FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  SELECT o.auth_user_id, o.order_number INTO v_member, v_number FROM storefront.orders o WHERE o.id = v_lead;
  IF v_member IS NULL THEN
    RETURN 0;
  END IF;
  -- the campaign as placements take it, then the member's credit (1790107400's order)
  PERFORM pg_advisory_xact_lock(42010, v_gb::int);
  PERFORM pg_advisory_xact_lock(42080, hashtext(v_member::text));
  FOR r IN
    SELECT g.id AS gbp, p.name || COALESCE(' ' || p.mass_label, '') AS name, g.bulk_min_kits, g.bulk_price_usd
    FROM public.group_buy_products g
    JOIN public.products p ON p.id = g.product_id
    WHERE g.group_buy_id = v_gb
      AND (EXISTS (SELECT 1 FROM storefront.bulk_price_credits c WHERE c.lead_order_id = v_lead AND c.group_buy_product_id = g.id)
           OR (g.bulk_min_kits IS NOT NULL
               AND EXISTS (SELECT 1 FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
                            WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND i.group_buy_product_id = g.id)))
    ORDER BY g.id
  LOOP
    v_owed := storefront.bulk_credit_owed(v_lead, r.gbp);
    SELECT c.credited_usd INTO v_had FROM storefront.bulk_price_credits c
     WHERE c.lead_order_id = v_lead AND c.group_buy_product_id = r.gbp FOR UPDATE;
    v_had := COALESCE(v_had, 0);
    v_delta := v_owed - v_had;
    CONTINUE WHEN v_delta = 0;
    SELECT COALESCE(sum(i.qty), 0) INTO v_kits
      FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
     WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND o.status::text <> 'cancelled' AND i.group_buy_product_id = r.gbp;
    PERFORM set_config('storefront.credit_writer', 'bulk', true);
    INSERT INTO storefront.member_credit_entries (auth_user_id, kind, amount_usd, gb_order_id, reason, actor, notified_at)
    VALUES (v_member, CASE WHEN v_delta > 0 THEN 'given' ELSE 'taken_back' END, abs(v_delta), v_lead,
            left(CASE WHEN v_delta > 0
                      THEN format('Bulk price: order %s has %s kits of %s, at $%s each from %s; kits it paid more for get the difference.',
                                  v_number, trim_scale(v_kits), r.name, r.bulk_price_usd, r.bulk_min_kits)
                      ELSE format('Bulk price no longer applies: order %s has %s kits of %s, under the %s it takes.',
                                  v_number, trim_scale(v_kits), r.name, COALESCE(r.bulk_min_kits::text, 'minimum'))
                 END, 500),
            p_actor,
            CASE WHEN v_delta > 0 AND NOT p_email THEN now() END);
    INSERT INTO storefront.bulk_price_credits (lead_order_id, group_buy_product_id, auth_user_id, credited_usd)
    VALUES (v_lead, r.gbp, v_member, v_owed)
    ON CONFLICT (lead_order_id, group_buy_product_id) DO UPDATE SET credited_usd = EXCLUDED.credited_usd, updated_at = now();
    PERFORM set_config('storefront.credit_writer', '', true);
    v_total := v_total + v_delta;
  END LOOP;
  IF storefront.member_credit_balance(v_member) < 0 THEN
    RAISE EXCEPTION 'This takes back $% of bulk price credit, and it was already used on another order. Message the organizers to change it.', GREATEST(-v_total, 0)
      USING ERRCODE = 'check_violation', HINT = 'bulk-credit-spent';
  END IF;
  RETURN v_total;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Every writer, at commit
-- ---------------------------------------------------------------------------

-- p_lines: the order's lines were written in this transaction (they must be at the bulk price exactly when the
-- order's kits reach the minimum); always: no live line of the order is left at the bulk price under it, and
-- its bulk credit is settled.
CREATE OR REPLACE FUNCTION storefront.assert_bulk_prices(p_order_id bigint, p_lines boolean) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_lead   bigint;
  v_gb     bigint;
  v_status text;
  v_number text;
  v_member uuid;
  r        record;
BEGIN
  SELECT COALESCE(o.adds_to_order_id, o.id), o.group_buy_id, o.status::text
    INTO v_lead, v_gb, v_status
  FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- the number the member knows the order by: its first part
  SELECT o.order_number INTO v_number FROM storefront.orders o WHERE o.id = v_lead;
  -- no bulk price on this buy: nothing to judge (every campaign before this file)
  IF NOT EXISTS (SELECT 1 FROM public.group_buy_products g WHERE g.group_buy_id = v_gb AND g.bulk_min_kits IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM storefront.bulk_price_credits c WHERE c.lead_order_id = v_lead) THEN
    RETURN;
  END IF;
  FOR r IN
    WITH lines AS (
      SELECT o.id AS order_id, i.group_buy_product_id AS gbp, i.qty, i.unit_price_usd, i.bulk_price
      FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
      WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND o.status::text <> 'cancelled'
    ), kits AS (
      SELECT gbp, sum(qty) AS kits FROM lines GROUP BY gbp
    )
    SELECT l.order_id, l.bulk_price, l.unit_price_usd, k.kits, g.bulk_min_kits, g.bulk_price_usd,
           p.name || COALESCE(' ' || p.mass_label, '') AS name
    FROM lines l
    JOIN kits k ON k.gbp = l.gbp
    JOIN public.group_buy_products g ON g.id = l.gbp
    JOIN public.products p ON p.id = g.product_id
    WHERE l.bulk_price OR (p_lines AND l.order_id = p_order_id AND v_status <> 'cancelled')
  LOOP
    IF r.bulk_price AND (r.bulk_min_kits IS NULL OR r.kits < r.bulk_min_kits) THEN
      RAISE EXCEPTION '%: the bulk price is for an order with % kits or more (with its add-ons), and order % has % now. Reload the page and try again.',
        r.name, COALESCE(r.bulk_min_kits::text, 'enough'), v_number, trim_scale(r.kits)
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'bulk-price-under';
    END IF;
    IF r.bulk_price AND r.unit_price_usd <> r.bulk_price_usd THEN
      RAISE EXCEPTION '%: the bulk price is $% a kit. Reload the page and try again.', r.name, r.bulk_price_usd
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'bulk-price-under';
    END IF;
    IF NOT r.bulk_price AND r.order_id = p_order_id AND r.bulk_min_kits IS NOT NULL AND r.kits >= r.bulk_min_kits THEN
      RAISE EXCEPTION '%: order % (with its add-ons) has % kits, so they are at the bulk price of $% a kit. Reload the page and try again.',
        r.name, v_number, trim_scale(r.kits), r.bulk_price_usd
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'bulk-price-under';
    END IF;
  END LOOP;
  SELECT o.auth_user_id INTO v_member FROM storefront.orders o WHERE o.id = v_lead;
  IF v_member IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.group_buy_products g
       WHERE g.group_buy_id = v_gb
         AND (EXISTS (SELECT 1 FROM storefront.bulk_price_credits c WHERE c.lead_order_id = v_lead AND c.group_buy_product_id = g.id)
              OR (g.bulk_min_kits IS NOT NULL
                  AND EXISTS (SELECT 1 FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
                               WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND i.group_buy_product_id = g.id)))
         AND storefront.bulk_credit_owed(v_lead, g.id)
             <> COALESCE((SELECT c.credited_usd FROM storefront.bulk_price_credits c WHERE c.lead_order_id = v_lead AND c.group_buy_product_id = g.id), 0)) THEN
    RAISE EXCEPTION 'The bulk price credit of order % was not brought up to date with this change. Reload the page and try again.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'bulk-credit-unsettled';
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.order_items_bulk_prices() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM storefront.assert_bulk_prices(NEW.order_id, true);
  ELSIF TG_OP = 'DELETE' OR NEW.order_id = OLD.order_id THEN
    PERFORM storefront.assert_bulk_prices(OLD.order_id, true);
  ELSE
    PERFORM storefront.assert_bulk_prices(OLD.order_id, true);
    PERFORM storefront.assert_bulk_prices(NEW.order_id, true);
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS order_items_bulk_prices ON storefront.order_items;
CREATE CONSTRAINT TRIGGER order_items_bulk_prices
  AFTER INSERT OR DELETE OR UPDATE OF qty, unit_price_usd, bulk_price, group_buy_product_id, order_id ON storefront.order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION storefront.order_items_bulk_prices();

-- an order cancelled or brought back changes what its other parts hold (a payment never does)
CREATE OR REPLACE FUNCTION storefront.orders_bulk_prices() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM storefront.assert_bulk_prices(NEW.id, false);
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_bulk_prices ON storefront.orders;
CREATE CONSTRAINT TRIGGER orders_bulk_prices
  AFTER UPDATE OF status ON storefront.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN ((OLD.status::text = 'cancelled') <> (NEW.status::text = 'cancelled'))
  EXECUTE FUNCTION storefront.orders_bulk_prices();

-- ---------------------------------------------------------------------------
-- 4) Ops: orders that qualified before anything new was written
-- ---------------------------------------------------------------------------

-- Every order of the buy whose bulk price credit is not what its kits are owed now (orders that reached a
-- minimum before the bulk price existed, or were paid at the list price before it): one row per order and line.
CREATE OR REPLACE FUNCTION public.bulk_price_credits_due(p_group_buy_id bigint)
RETURNS TABLE (lead_order_id bigint, lead_order_number text, member_name text, member_handle text, orders text,
               product text, kits numeric, bulk_min_kits integer, bulk_price_usd numeric,
               owed_usd numeric, credited_usd numeric, due_usd numeric, group_buy_product_id bigint)
LANGUAGE sql STABLE AS $$
  WITH leads AS (
    SELECT DISTINCT COALESCE(o.adds_to_order_id, o.id) AS lead_id
    FROM storefront.orders o
    WHERE o.group_buy_id = p_group_buy_id AND o.auth_user_id IS NOT NULL
  ), pairs AS (
    SELECT l.lead_id, g.id AS gbp, g.bulk_min_kits, g.bulk_price_usd,
           p.name || COALESCE(' ' || p.mass_label, '') AS product,
           storefront.bulk_credit_owed(l.lead_id, g.id) AS owed,
           COALESCE((SELECT c.credited_usd FROM storefront.bulk_price_credits c WHERE c.lead_order_id = l.lead_id AND c.group_buy_product_id = g.id), 0) AS credited
    FROM leads l
    JOIN public.group_buy_products g ON g.group_buy_id = p_group_buy_id
    JOIN public.products p ON p.id = g.product_id
    WHERE g.bulk_min_kits IS NOT NULL
       OR EXISTS (SELECT 1 FROM storefront.bulk_price_credits c WHERE c.lead_order_id = l.lead_id AND c.group_buy_product_id = g.id)
  )
  SELECT x.lead_id, lo.order_number, lo.contact_name,
         COALESCE('@' || NULLIF(lo.telegram_username, ''), NULLIF(lo.discord_username, '')),
         (SELECT string_agg(o.order_number, ', ' ORDER BY o.placed_at, o.id) FROM storefront.orders o
           WHERE (o.id = x.lead_id OR o.adds_to_order_id = x.lead_id) AND o.status::text <> 'cancelled'
             AND EXISTS (SELECT 1 FROM storefront.order_items i WHERE i.order_id = o.id AND i.group_buy_product_id = x.gbp)),
         x.product,
         (SELECT COALESCE(sum(i.qty), 0) FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
           WHERE (o.id = x.lead_id OR o.adds_to_order_id = x.lead_id) AND o.status::text <> 'cancelled' AND i.group_buy_product_id = x.gbp),
         x.bulk_min_kits, x.bulk_price_usd, x.owed, x.credited, x.owed - x.credited, x.gbp
  FROM pairs x
  JOIN storefront.orders lo ON lo.id = x.lead_id
  WHERE x.owed <> x.credited
  ORDER BY lo.order_number, x.product
$$;

-- The list as one value: every order, line and amount on it. What the operator saw is checked against it, so a
-- list whose total stays the same while its orders change is not credited unseen (Codex round 1).
CREATE OR REPLACE FUNCTION public.bulk_price_credits_digest(p_group_buy_id bigint) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(COALESCE(string_agg(d.lead_order_id || '/' || d.group_buy_product_id || '/' || d.due_usd::text, ',' ORDER BY d.lead_order_id, d.group_buy_product_id), ''))
  FROM public.bulk_price_credits_due(p_group_buy_id) d
$$;

-- Give every order on that list what it is owed now, exactly as the list showed it (p_expected_list: its digest
-- when the operator saw it; p_expected_usd: its total, for the message): any other list refuses, so a stale screen
-- or a second click moves nothing. Emailed like any credit the team gives. Returns how many orders moved and the total.
CREATE OR REPLACE FUNCTION public.credit_bulk_prices(p_group_buy_id bigint, p_expected_usd text, p_expected_list text, p_actor text)
RETURNS TABLE (orders_credited integer, credited_usd numeric)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_expected numeric;
  v_due      numeric;
  v_n        integer := 0;
  v_sum      numeric := 0;
  r          record;
BEGIN
  IF p_actor IS NULL OR btrim(p_actor) = '' THEN
    RAISE EXCEPTION 'Sign in to Ops first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  BEGIN
    v_expected := NULLIF(btrim(coalesce(p_expected_usd, '')), '')::numeric;
  EXCEPTION WHEN others THEN
    v_expected := NULL;
  END;
  IF v_expected IS NULL THEN
    RAISE EXCEPTION 'Reload the list, then credit it again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- the campaign first, as placements take it: no payment lands between the check and the credit
  PERFORM pg_advisory_xact_lock(42010, p_group_buy_id::int);
  SELECT COALESCE(sum(d.due_usd), 0) INTO v_due FROM public.bulk_price_credits_due(p_group_buy_id) d;
  IF round(v_due, 2) <> round(v_expected, 2)
     OR public.bulk_price_credits_digest(p_group_buy_id) IS DISTINCT FROM NULLIF(btrim(coalesce(p_expected_list, '')), '') THEN
    RAISE EXCEPTION 'The bulk price credit due changed since this list loaded ($% now). Reload it, then credit again.', round(v_due, 2)
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  FOR r IN SELECT DISTINCT d.lead_order_id FROM public.bulk_price_credits_due(p_group_buy_id) d ORDER BY d.lead_order_id LOOP
    v_sum := v_sum + storefront.bulk_credit_settle(r.lead_order_id, 'Bulk price (' || btrim(p_actor) || ')', true);
    v_n := v_n + 1;
  END LOOP;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('group_buys', p_group_buy_id::text, 'bulk_price_credited', btrim(p_actor),
          jsonb_build_object('orders', v_n, 'credited_usd', v_sum));
  RETURN QUERY SELECT v_n, v_sum;
END
$fn$;

REVOKE EXECUTE ON FUNCTION storefront.bulk_credit_settle(bigint, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.credit_bulk_prices(bigint, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.bulk_price_credits_digest(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.bulk_price_credits_due(bigint) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 5) Product revenue at what each line was charged
-- ---------------------------------------------------------------------------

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
            WHEN m.final_count > 0::numeric THEN round((m.final_count * m.gb_price_usd + COALESCE(cd.charged_diff_usd, 0::numeric) - m.vendor_order_value_usd - COALESCE(pv.price_variance_usd, 0::numeric) - gbp.testing_cost_usd - gbp.freight_usd * m.ordered_kits) / m.final_count, 4)
            ELSE 0::numeric
        END AS net_profit_per_unit_usd,
        CASE
            WHEN m.final_count > 0::numeric THEN round(m.final_count * m.gb_price_usd + COALESCE(cd.charged_diff_usd, 0::numeric) - m.vendor_order_value_usd - COALESCE(pv.price_variance_usd, 0::numeric) - gbp.testing_cost_usd - gbp.freight_usd * m.ordered_kits, 2)
            ELSE 0::numeric
        END AS total_product_profit_usd,
        CASE
            -- in-house stock (1790105900): the cost is ours, owed to no one
            WHEN m.vendor_in_house THEN 0::numeric
            WHEN m.final_count > 0::numeric THEN m.vendor_order_value_usd + COALESCE(pv.price_variance_usd, 0::numeric)
            ELSE 0::numeric
        END AS owed_to_vendor_usd,
    -- what the kits were charged (1790110600): the line's price, plus the difference of every live order line
    -- imported at another price (a bulk price)
    round(m.final_count * m.gb_price_usd + COALESCE(cd.charged_diff_usd, 0::numeric), 2) AS expected_revenue_usd,
    m.ordered_kits,
    COALESCE(pv.price_variance_usd, 0::numeric) AS price_variance_usd,
    m.vendor_in_house,
    COALESCE(cd.charged_diff_usd, 0::numeric) AS charged_diff_usd
   FROM v_moq_progress m
     JOIN group_buy_products gbp ON gbp.id = m.group_buy_product_id
     LEFT JOIN ( SELECT vp.group_buy_product_id,
            sum(vp.amount_usd - vp.list_value_usd) AS price_variance_usd
           FROM vendor_payments vp
          WHERE vp.list_value_usd IS NOT NULL
          GROUP BY vp.group_buy_product_id) pv ON pv.group_buy_product_id = m.group_buy_product_id
     LEFT JOIN ( SELECT oi.group_buy_product_id,
            sum(COALESCE(oi.qty_override, oi.qty) * (oi.unit_price_usd - g.gb_price_usd)) AS charged_diff_usd
           FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             JOIN group_buy_products g ON g.id = oi.group_buy_product_id
          WHERE o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])
            AND oi.removed_at IS NULL
            AND oi.unit_price_usd IS NOT NULL
            AND oi.unit_price_usd <> g.gb_price_usd
          GROUP BY oi.group_buy_product_id) cd ON cd.group_buy_product_id = m.group_buy_product_id;

COMMENT ON VIEW public.v_product_profit IS
  'Per campaign product: demand, plan cost, and profit / owed-to-vendor with price_variance_usd (1790102800); revenue at what each order line was charged (charged_diff_usd, 1790110600: bulk prices).';

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110600_bulk_prices.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110600_bulk_prices.sql');
