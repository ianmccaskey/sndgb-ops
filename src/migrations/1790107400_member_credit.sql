-- Member account credit: the organizers give a member credit to spend on
-- group buys and in the P² shop.
--
-- Ian, 2026-12-06: "I need the ability to add a credit to a customer's
-- account. Like Give them a $100 credit to spend in the group buy or the P2
-- store. It cant be spent on PRT or seller stores." His answers the same
-- day: a spent credit comes out of the SALE it is spent on (a group buy's
-- "Customer credits" line in Ops, a discount on the P² sale), checkout
-- applies it automatically (the member can untick it), it never expires,
-- and the member is emailed when credit is given.
--
-- storefront.member_credit_entries — the ledger, one row per movement:
--   given      the organizers gave credit (a request carried out: member_credit_carry_out)
--   taken_back the organizers took unspent credit back (the same)
--   spent      an order took credit (its credit_usd went up)
--   returned   an order gave credit back (its credit_usd went down, or it
--              was cancelled)
-- A member's balance is given + returned − taken_back − spent
-- (member_credit_balance) and never goes below zero: every movement takes
-- lock 42080 on the member and the balance is checked after it, inside the
-- same transaction. Rows never change or go away; the one exception is
-- notified_at on a 'given' row, stamped once when the storefront worker has
-- emailed the member. A row's writer is enforced: 'given' / 'taken_back'
-- only inside the two functions below, 'spent' / 'returned' only by the
-- order triggers, so the ledger cannot disagree with the orders.
--
-- credit_usd on storefront.orders (group buys) and storefront.store_orders:
-- what credit pays of that order. The ORDER is where a writer sets it; the
-- AFTER trigger records the difference as 'spent' / 'returned'. It changes
-- only while the order is unpaid, and cancelling an order returns all of it
-- (the BEFORE trigger zeroes it, so every cancel path hands it back).
--   * group buy: total_usd stays the price, as Ops imports it (Ops books
--     revenue from the lines and fees, not the total). The member pays
--     total_usd − credit_usd. The cash processor gross-up is worked out on
--     what is left after credit, so credit_usd ≤ total_usd − processor_fee_usd
--     (CHECK). A no-account order (Ops 1790107300) takes none.
--   * store order: only the P² house shop takes credit (never PRT, never a
--     member's shop: trigger). total_usd is what the buyer pays, AFTER credit
--     (every payment lane, the P² quote's total and the paid check already
--     read it as that), so a credited order holds
--     total_usd = subtotal_usd + shipping_fee_usd − credit_usd (CHECK). An
--     order credit pays in full (total 0) is paid with no payment rail.
--
-- Ops: the credit a storefront group-buy order carries arrives as ONE
-- public.order_credits row with source 'member_credit', written only by
-- sync_storefront_member_credit (the import calls it for every storefront
-- order it writes), which reads the amount from the storefront order the
-- import proves is this order's copy. So recon reads the order as
-- due = billed − credits (matched at $0 when credit paid it all) and P&L
-- books it as "Customer credits" against that buy. An operator cannot add,
-- change or remove that row by hand (trigger; deleteOrderCredit skips it).
-- v_storefront_import_rows carries credit_usd so a change makes the row due
-- again; a credit of 0 is left out of the digest, so no existing row turns
-- due because of this file. A live row whose copy here does not carry its
-- credit stays due too, so an import that skipped the sync (the Ops server
-- bundle until it is redeployed) is settled by the next one that runs it.
--
-- A give or take-back is a REQUEST recorded in this database before it is
-- carried out (member_credit_start / _carry_out / _cancel, one open request
-- per member, 15 minutes to live): a lost answer, a closed dialog or a second
-- tab all see the same open request, carrying it out twice replays the first
-- result, and nothing about it lives only in a browser (Codex review).
--
-- Ops' copy of a group-buy order's credit only ever errs high on due: when
-- an order's credit goes DOWN (an edit, a cancel), the order trigger lowers
-- the Ops member-credit row in the same transaction, so Ops never reads an
-- order as more paid than it is, even while an importer that does not run
-- the sync (an Ops server bundle from before this file) is still importing.
-- A credit that goes UP reaches Ops at the next import (Ops reads the order
-- short until then).
--
-- Lock 42080 (two-int, hashtext(member uuid)): a member's credit. Taken by
-- the request functions and the order triggers, and by the storefront right
-- before it reads a balance to price an order (after its own placement
-- lock and the order row), never before an order lock.
--
-- Owner-only. The P2 Seller Portal role gets nothing here.

-- ── the ledger ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS storefront.member_credit_entries (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auth_user_id   UUID NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('given', 'taken_back', 'spent', 'returned')),
  amount_usd     NUMERIC(12,2) NOT NULL CHECK (amount_usd > 0),
  gb_order_id    BIGINT REFERENCES storefront.orders(id),
  store_order_id BIGINT REFERENCES storefront.store_orders(id),
  reason         TEXT,
  actor          TEXT NOT NULL CHECK (btrim(actor) <> ''),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  notified_at    TIMESTAMPTZ,
  -- the request this movement carried out (member_credit_requests.token): a retry replays it
  op_token       UUID,
  CONSTRAINT member_credit_entries_shape CHECK (
    (kind IN ('given', 'taken_back') AND gb_order_id IS NULL AND store_order_id IS NULL
      AND reason IS NOT NULL AND btrim(reason) <> '' AND char_length(reason) <= 500)
    OR (kind IN ('spent', 'returned') AND num_nonnulls(gb_order_id, store_order_id) = 1 AND reason IS NULL)),
  CONSTRAINT member_credit_entries_notified CHECK (notified_at IS NULL OR kind = 'given'),
  CONSTRAINT member_credit_entries_op_token CHECK (op_token IS NULL OR kind IN ('given', 'taken_back'))
);
CREATE UNIQUE INDEX IF NOT EXISTS member_credit_entries_op_token_uniq ON storefront.member_credit_entries (op_token) WHERE op_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS member_credit_entries_member_idx ON storefront.member_credit_entries (auth_user_id, id);
CREATE INDEX IF NOT EXISTS member_credit_entries_gb_order_idx ON storefront.member_credit_entries (gb_order_id) WHERE gb_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS member_credit_entries_store_order_idx ON storefront.member_credit_entries (store_order_id) WHERE store_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS member_credit_entries_unsent_idx ON storefront.member_credit_entries (created_at) WHERE kind = 'given' AND notified_at IS NULL;

COMMENT ON TABLE storefront.member_credit_entries IS
  'Member account credit (Ops 1790107400): given / taken_back by the organizers (requests carried out by member_credit_carry_out), spent / returned by an order''s credit_usd (triggers). Balance = given + returned - taken_back - spent, never below 0. Rows never change; notified_at is stamped once on a given row.';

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
  IF NEW.notified_at IS NOT NULL THEN
    RAISE EXCEPTION 'A new credit row is not emailed yet.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind IN ('given', 'taken_back') AND v_writer <> 'organizers' THEN
    RAISE EXCEPTION 'Credit is given or taken back only by carrying out a request (storefront.member_credit_carry_out).' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind IN ('spent', 'returned') AND v_writer <> 'order' THEN
    RAISE EXCEPTION 'Credit is spent or returned only by setting an order''s credit_usd.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS member_credit_entries_guard ON storefront.member_credit_entries;
CREATE TRIGGER member_credit_entries_guard
  BEFORE INSERT OR UPDATE OR DELETE ON storefront.member_credit_entries
  FOR EACH ROW EXECUTE FUNCTION storefront.member_credit_entries_guard();

CREATE OR REPLACE FUNCTION storefront.member_credit_balance(p_member uuid)
RETURNS numeric LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(SUM(CASE WHEN e.kind IN ('given', 'returned') THEN e.amount_usd ELSE -e.amount_usd END), 0)::numeric(12,2)
  FROM storefront.member_credit_entries e
  WHERE e.auth_user_id = p_member
$fn$;

-- ── credit on orders ────────────────────────────────────────────────────

ALTER TABLE storefront.orders ADD COLUMN IF NOT EXISTS credit_usd NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE storefront.store_orders ADD COLUMN IF NOT EXISTS credit_usd NUMERIC(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN storefront.orders.credit_usd IS
  'What the member''s account credit pays of this group-buy order (Ops 1790107400). total_usd stays the price; the member pays total_usd - credit_usd. Changes only while unpaid; a cancel returns it.';
COMMENT ON COLUMN storefront.store_orders.credit_usd IS
  'What the member''s account credit pays of this P² shop order (Ops 1790107400). total_usd is what is left to pay: subtotal + shipping - credit. Only the P² house takes credit.';

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_credit_within' AND conrelid = 'storefront.orders'::regclass) THEN
    ALTER TABLE storefront.orders ADD CONSTRAINT orders_credit_within
      CHECK (credit_usd >= 0 AND credit_usd <= total_usd - processor_fee_usd);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_credit_needs_member' AND conrelid = 'storefront.orders'::regclass) THEN
    ALTER TABLE storefront.orders ADD CONSTRAINT orders_credit_needs_member
      CHECK (credit_usd = 0 OR auth_user_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_orders_credit_within' AND conrelid = 'storefront.store_orders'::regclass) THEN
    ALTER TABLE storefront.store_orders ADD CONSTRAINT store_orders_credit_within
      CHECK (credit_usd >= 0 AND (credit_usd = 0 OR total_usd = subtotal_usd + shipping_fee_usd - credit_usd));
  END IF;
END
$do$;

-- an order credit pays in full owes nothing, so it is paid without a payment destination
ALTER TABLE storefront.store_orders DROP CONSTRAINT IF EXISTS store_orders_destination_before_money;
ALTER TABLE storefront.store_orders ADD CONSTRAINT store_orders_destination_before_money
  CHECK (payment_rail IS NOT NULL OR status IN ('unpaid', 'cancelled') OR (total_usd = 0 AND credit_usd > 0));

-- BEFORE: a cancel returns the credit; credit moves only while unpaid; a store order takes it only in the P² shop
CREATE OR REPLACE FUNCTION storefront.gb_order_credit_guard()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    NEW.credit_usd := 0;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.credit_usd > 0 AND NEW.status <> 'unpaid' THEN
      RAISE EXCEPTION 'An order takes credit only when it is placed unpaid.' USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  ELSIF NEW.credit_usd IS DISTINCT FROM OLD.credit_usd
        AND NOT (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
        AND (OLD.status <> 'unpaid' OR NEW.status <> 'unpaid') THEN
    RAISE EXCEPTION 'Credit on an order changes only while it is unpaid.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.store_order_credit_guard()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    -- the credit goes back to the member; total_usd keeps what the order asked for
    NEW.credit_usd := 0;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.credit_usd > 0 AND NEW.status <> 'unpaid' THEN
      RAISE EXCEPTION 'An order takes credit only when it is placed unpaid.' USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  ELSIF NEW.credit_usd IS DISTINCT FROM OLD.credit_usd
        AND NOT (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
        AND (OLD.status <> 'unpaid' OR NEW.status <> 'unpaid') THEN
    RAISE EXCEPTION 'Credit on an order changes only while it is unpaid.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NEW.credit_usd > 0
     AND (TG_OP = 'INSERT' OR NEW.credit_usd IS DISTINCT FROM OLD.credit_usd OR NEW.seller_id IS DISTINCT FROM OLD.seller_id)
     AND NOT EXISTS (SELECT 1 FROM storefront.sellers s WHERE s.id = NEW.seller_id AND s.kind = 'house' AND s.house_source = 'p2') THEN
    RAISE EXCEPTION 'Credit is spent only on group buys and in the P² shop.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- AFTER: the difference goes in the ledger under the member's lock, and the balance may not go below zero
CREATE OR REPLACE FUNCTION storefront.order_credit_ledger()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  v_delta  numeric := NEW.credit_usd - CASE WHEN TG_OP = 'INSERT' THEN 0 ELSE OLD.credit_usd END;
  v_member uuid;
  v_gb     bigint;
  v_store  bigint;
BEGIN
  IF v_delta = 0 THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'orders' THEN
    v_member := (to_jsonb(NEW) ->> 'auth_user_id')::uuid;
    v_gb := NEW.id;
  ELSE
    v_member := (to_jsonb(NEW) ->> 'buyer_auth_user_id')::uuid;
    v_store := NEW.id;
  END IF;
  IF v_member IS NULL THEN
    RAISE EXCEPTION 'Credit belongs to a member; this order has no account.' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(42080, hashtext(v_member::text));
  PERFORM set_config('storefront.credit_writer', 'order', true);
  INSERT INTO storefront.member_credit_entries (auth_user_id, kind, amount_usd, gb_order_id, store_order_id, actor)
  VALUES (v_member, CASE WHEN v_delta > 0 THEN 'spent' ELSE 'returned' END, abs(v_delta), v_gb, v_store,
          'order ' || NEW.order_number);
  PERFORM set_config('storefront.credit_writer', '', true);
  IF storefront.member_credit_balance(v_member) < 0 THEN
    RAISE EXCEPTION 'Your credit doesn''t cover that any more. Reload the page to see what is left, then try again.'
      USING ERRCODE = 'check_violation', HINT = 'member-credit-short';
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_credit_guard ON storefront.orders;
CREATE TRIGGER orders_credit_guard
  BEFORE INSERT OR UPDATE OF credit_usd, status ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.gb_order_credit_guard();
DROP TRIGGER IF EXISTS orders_credit_ledger ON storefront.orders;
CREATE TRIGGER orders_credit_ledger
  AFTER INSERT OR UPDATE OF credit_usd, status ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.order_credit_ledger();

DROP TRIGGER IF EXISTS store_orders_credit_guard ON storefront.store_orders;
CREATE TRIGGER store_orders_credit_guard
  BEFORE INSERT OR UPDATE OF credit_usd, status, seller_id ON storefront.store_orders
  FOR EACH ROW EXECUTE FUNCTION storefront.store_order_credit_guard();
DROP TRIGGER IF EXISTS store_orders_credit_ledger ON storefront.store_orders;
CREATE TRIGGER store_orders_credit_ledger
  AFTER INSERT OR UPDATE OF credit_usd, status ON storefront.store_orders
  FOR EACH ROW EXECUTE FUNCTION storefront.order_credit_ledger();

-- ── the organizers' requests (P2 Collective Orders → Members) ───────────
--
-- A give or take-back is a REQUEST recorded here first, then carried out:
--   member_credit_start(member, kind, amount, reason, actor, client key,
--     repeat ok) records it and returns its key. The form's client key makes
--     a retry (or a late copy) return the SAME request, open or closed; an
--     open request of the member's comes back instead of a new one (one open
--     request per member, decided under the member's credit lock); and the
--     same kind and amount carried out in the last 10 minutes comes back as
--     'repeat' until the organizer confirms, so two tabs or a stale screen
--     never repeat a movement silently;
--   member_credit_carry_out(member, key, actor) applies exactly the recorded
--     request (kind, amount, reason come from the row, never the caller) and
--     closes it; the same key again returns the first result (replayed); a
--     cancelled or expired request is refused;
--   member_credit_cancel(member, key, actor) closes an open request unused;
--     against carry_out it is decided under the same lock, so one of the two
--     wins and the other says so;
--   member_credit_open_request(member) is the open request every screen
--     shows, on any device: nothing about a request lives only in a browser,
--     so a lost answer, a closed dialog, a reload or a second tab all see the
--     same request to send or cancel (Codex review).
-- A request expires 15 minutes after it was started (the clock read after
-- the lock, in carry_out and in every "is it open" test), so a forgotten one
-- stops blocking and can never land late.

-- p_amount is text (UI Bakery params arrive as text): dollars with at most
-- two decimals, $0.01 to $5,000 at a time (a typo guard: give more in a
-- second entry). A refusal RAISEs a plain sentence with HINT field:<name>.
CREATE OR REPLACE FUNCTION storefront.member_credit_amount(p_amount text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
  v_txt text := replace(btrim(coalesce(p_amount, '')), '$', '');
  v_amt numeric;
BEGIN
  IF v_txt !~ '^[0-9]{1,7}(\.[0-9]{1,2})?$' THEN
    RAISE EXCEPTION 'Enter the amount in dollars, like 100 or 25.50.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:amount';
  END IF;
  v_amt := v_txt::numeric(12,2);
  IF v_amt <= 0 OR v_amt > 5000 THEN
    RAISE EXCEPTION 'Enter between $0.01 and $5,000 at a time.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:amount';
  END IF;
  RETURN v_amt;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.member_credit_member(p_member_id text)
RETURNS uuid LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_id uuid;
BEGIN
  SELECT u.id INTO v_id FROM neon_auth."user" u WHERE u.id::text = lower(btrim(coalesce(p_member_id, '')));
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'That member has no account on the app.' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_id;
END
$fn$;

-- A request key from the screen: a UUID, else "reload".
CREATE OR REPLACE FUNCTION storefront.member_credit_op_token(p_op_token text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE AS $fn$
BEGIN
  IF btrim(coalesce(p_op_token, '')) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Reload the page, then try again.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:op_token';
  END IF;
  RETURN btrim(p_op_token)::uuid;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.member_credit_request_ttl()
RETURNS interval LANGUAGE sql IMMUTABLE AS $fn$ SELECT interval '15 minutes' $fn$;

CREATE TABLE IF NOT EXISTS storefront.member_credit_requests (
  token        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('given', 'taken_back')),
  amount_usd   NUMERIC(12,2) NOT NULL CHECK (amount_usd > 0),
  reason       TEXT NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  opened_by    TEXT NOT NULL CHECK (btrim(opened_by) <> ''),
  -- the organizer's form mints it when it opens and sends it with every retry: one intent, one request
  client_key   UUID NOT NULL UNIQUE,
  opened_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  closed_how   TEXT CHECK (closed_how IN ('done', 'cancelled')),
  closed_at    TIMESTAMPTZ,
  closed_by    TEXT,
  entry_id     BIGINT UNIQUE REFERENCES storefront.member_credit_entries(id),
  CONSTRAINT member_credit_requests_closed CHECK (
    (closed_how IS NULL AND closed_at IS NULL AND closed_by IS NULL AND entry_id IS NULL)
    OR (closed_how = 'done' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND entry_id IS NOT NULL)
    OR (closed_how = 'cancelled' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND entry_id IS NULL))
);
CREATE INDEX IF NOT EXISTS member_credit_requests_member_idx ON storefront.member_credit_requests (auth_user_id, opened_at DESC);
COMMENT ON TABLE storefront.member_credit_requests IS
  'An organizer''s give / take back of member credit, recorded before it is carried out (Ops 1790107400): one open request per member, carried out once by its key (a retry replays), cancelled, or expired 15 minutes after it opened.';

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_credit_entries_request' AND conrelid = 'storefront.member_credit_entries'::regclass) THEN
    ALTER TABLE storefront.member_credit_entries ADD CONSTRAINT member_credit_entries_request
      FOREIGN KEY (op_token) REFERENCES storefront.member_credit_requests(token);
  END IF;
END
$do$;

-- Requests are written only by the functions below (the same writer mark as the ledger), never deleted, and
-- change only once: an open request is closed, with nothing else changed.
CREATE OR REPLACE FUNCTION storefront.member_credit_requests_guard()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Credit requests are never deleted.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(current_setting('storefront.credit_writer', true), '') <> 'organizers' THEN
    RAISE EXCEPTION 'Credit requests are written only through storefront.member_credit_start / _carry_out / _cancel.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.closed_how IS NOT NULL
      OR (to_jsonb(NEW) - 'closed_how' - 'closed_at' - 'closed_by' - 'entry_id') IS DISTINCT FROM (to_jsonb(OLD) - 'closed_how' - 'closed_at' - 'closed_by' - 'entry_id')) THEN
    RAISE EXCEPTION 'A credit request only closes, once.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS member_credit_requests_guard ON storefront.member_credit_requests;
CREATE TRIGGER member_credit_requests_guard
  BEFORE INSERT OR UPDATE OR DELETE ON storefront.member_credit_requests
  FOR EACH ROW EXECUTE FUNCTION storefront.member_credit_requests_guard();

-- The member's open request, if any: what every organizer screen shows, on any device. No lock (display only;
-- every write decides under the lock). Expired requests are not open.
CREATE OR REPLACE FUNCTION storefront.member_credit_open_request(p_member_id text)
RETURNS TABLE (op_token uuid, kind text, amount_usd numeric, reason text, opened_by text, opened_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE AS $fn$
  SELECT r.token, r.kind, r.amount_usd, r.reason, r.opened_by, r.opened_at, r.opened_at + storefront.member_credit_request_ttl()
  FROM storefront.member_credit_requests r
  WHERE r.auth_user_id = storefront.member_credit_member(p_member_id)
    AND r.closed_how IS NULL
    AND clock_timestamp() <= r.opened_at + storefront.member_credit_request_ttl()
  ORDER BY r.opened_at DESC
  LIMIT 1
$fn$;

-- p_kind: 'give' | 'take_back'. p_client_key: a UUID the organizer's form mints
-- when it opens and sends with every retry of this one intent. p_repeat_ok:
-- the organizer confirmed a second identical movement (see 'repeat').
-- outcome:
--   started    — recorded now; the caller carries it out
--   yours      — this client key already started a request (a retry whose
--                first answer was lost, or one that arrives late): THAT
--                request, open or closed (closed_how), never a second one
--   other_open — another request is open for the member: that one, for the
--                screen to show (carry out or cancel it first)
--   repeat     — the same kind and amount was carried out for this member in
--                the last 10 minutes (repeat_at): nothing recorded until the
--                organizer confirms with p_repeat_ok — two tabs or a stale
--                screen never repeat a movement silently
CREATE OR REPLACE FUNCTION storefront.member_credit_start(p_member_id text, p_kind text, p_amount text, p_reason text, p_actor text, p_client_key text, p_repeat_ok text)
RETURNS TABLE (outcome text, op_token uuid, kind text, amount_usd numeric, reason text, opened_by text, expires_at timestamptz, closed_how text, repeat_at timestamptz)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_id     uuid := storefront.member_credit_member(p_member_id);
  v_kind   text := CASE lower(btrim(coalesce(p_kind, ''))) WHEN 'give' THEN 'given' WHEN 'take_back' THEN 'taken_back' END;
  v_amount numeric := storefront.member_credit_amount(p_amount);
  v_key    uuid := storefront.member_credit_op_token(p_client_key);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_actor  text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_again  boolean := lower(btrim(coalesce(p_repeat_ok, ''))) = 'true';
  v_req    record;
  v_new    record;
  v_bal    numeric;
  v_last   timestamptz;
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'member_credit_start: kind is give or take_back, not %', p_kind;
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION '%', CASE WHEN v_kind = 'given' THEN 'Say why this member gets the credit. Only the organizers see it.' ELSE 'Say why the credit is taken back. Only the organizers see it.' END
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Keep the reason to 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  -- its own statement: everything below sees every request and movement committed before the lock was granted
  PERFORM pg_advisory_xact_lock(42080, hashtext(v_id::text));

  -- this intent already started a request: that one, whatever became of it
  SELECT r.token, r.auth_user_id, r.kind, r.amount_usd, r.reason, r.opened_by, r.opened_at, r.closed_how INTO v_req
  FROM storefront.member_credit_requests r WHERE r.client_key = v_key;
  IF FOUND THEN
    IF v_req.auth_user_id <> v_id THEN
      RAISE EXCEPTION 'Reload the page, then try again.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:client_key';
    END IF;
    RETURN QUERY SELECT 'yours'::text, v_req.token, v_req.kind, v_req.amount_usd, v_req.reason, v_req.opened_by,
                        v_req.opened_at + storefront.member_credit_request_ttl(), v_req.closed_how, NULL::timestamptz;
    RETURN;
  END IF;

  -- one open request per member
  SELECT r.token, r.kind, r.amount_usd, r.reason, r.opened_by, r.opened_at INTO v_req
  FROM storefront.member_credit_requests r
  WHERE r.auth_user_id = v_id AND r.closed_how IS NULL
    AND clock_timestamp() <= r.opened_at + storefront.member_credit_request_ttl()
  ORDER BY r.opened_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT 'other_open'::text, v_req.token, v_req.kind, v_req.amount_usd, v_req.reason, v_req.opened_by,
                        v_req.opened_at + storefront.member_credit_request_ttl(), NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  -- the same movement just went through: ask before doing it again
  IF NOT v_again THEN
    SELECT max(r.closed_at) INTO v_last
    FROM storefront.member_credit_requests r
    WHERE r.auth_user_id = v_id AND r.closed_how = 'done' AND r.kind = v_kind AND r.amount_usd = v_amount
      AND r.closed_at > clock_timestamp() - interval '10 minutes';
    IF v_last IS NOT NULL THEN
      RETURN QUERY SELECT 'repeat'::text, NULL::uuid, v_kind, v_amount, v_reason, v_actor, NULL::timestamptz, NULL::text, v_last;
      RETURN;
    END IF;
  END IF;

  IF v_kind = 'taken_back' THEN
    v_bal := storefront.member_credit_balance(v_id);
    IF v_amount > v_bal THEN
      RAISE EXCEPTION 'Only $% of this member''s credit is unspent, so that is the most you can take back.', to_char(v_bal, 'FM999999990.00')
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:amount';
    END IF;
  END IF;

  PERFORM set_config('storefront.credit_writer', 'organizers', true);
  INSERT INTO storefront.member_credit_requests (auth_user_id, kind, amount_usd, reason, opened_by, client_key)
  VALUES (v_id, v_kind, v_amount, v_reason, v_actor, v_key)
  RETURNING token, opened_at INTO v_new;
  PERFORM set_config('storefront.credit_writer', '', true);
  RETURN QUERY SELECT 'started'::text, v_new.token, v_kind, v_amount, v_reason, v_actor,
                      v_new.opened_at + storefront.member_credit_request_ttl(), NULL::text, NULL::timestamptz;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.member_credit_carry_out(p_member_id text, p_op_token text, p_actor text)
RETURNS TABLE (entry_id bigint, member_id text, kind text, amount_usd numeric, balance_usd numeric, replayed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_id    uuid := storefront.member_credit_member(p_member_id);
  v_token uuid := storefront.member_credit_op_token(p_op_token);
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_req   record;
  v_bal   numeric;
  v_entry bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(42080, hashtext(v_id::text));
  SELECT r.token, r.kind, r.amount_usd, r.reason, r.opened_at, r.closed_how, r.entry_id INTO v_req
  FROM storefront.member_credit_requests r
  WHERE r.token = v_token AND r.auth_user_id = v_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reload the page, then try again.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:op_token';
  END IF;
  IF v_req.closed_how = 'done' THEN
    -- carried out already (its answer was lost): nothing more is written
    RETURN QUERY SELECT v_req.entry_id::bigint, v_id::text, v_req.kind, v_req.amount_usd, storefront.member_credit_balance(v_id), true;
    RETURN;
  END IF;
  IF v_req.closed_how = 'cancelled' THEN
    RAISE EXCEPTION 'This request was cancelled, so nothing was changed.' USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'op_token-cancelled';
  END IF;
  -- the clock AFTER the lock: once any screen was told this request is no longer open, it can never land
  IF clock_timestamp() > v_req.opened_at + storefront.member_credit_request_ttl() THEN
    RAISE EXCEPTION 'This request is more than 15 minutes old, so it was not carried out. Start it again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'op_token-expired';
  END IF;
  IF v_req.kind = 'taken_back' THEN
    v_bal := storefront.member_credit_balance(v_id);
    IF v_req.amount_usd > v_bal THEN
      RAISE EXCEPTION 'Only $% of this member''s credit is unspent now, so this take-back can''t be carried out. Cancel it and start a new one.', to_char(v_bal, 'FM999999990.00')
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:amount';
    END IF;
  END IF;

  PERFORM set_config('storefront.credit_writer', 'organizers', true);
  INSERT INTO storefront.member_credit_entries (auth_user_id, kind, amount_usd, reason, actor, op_token)
  VALUES (v_id, v_req.kind, v_req.amount_usd, v_req.reason, v_actor, v_token)
  RETURNING id INTO v_entry;
  UPDATE storefront.member_credit_requests r
     SET closed_how = 'done', closed_at = clock_timestamp(), closed_by = v_actor, entry_id = v_entry
   WHERE r.token = v_token;
  PERFORM set_config('storefront.credit_writer', '', true);
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('storefront.member_credit_entries', v_entry::text,
          CASE WHEN v_req.kind = 'given' THEN 'member_credit_given' ELSE 'member_credit_taken_back' END, v_actor,
          jsonb_build_object('member', v_id, 'amount_usd', v_req.amount_usd, 'reason', v_req.reason, 'request', v_token)
            || CASE WHEN v_req.kind = 'taken_back' THEN jsonb_build_object('balance_before', v_bal) ELSE '{}'::jsonb END);
  RETURN QUERY SELECT v_entry, v_id::text, v_req.kind, v_req.amount_usd, storefront.member_credit_balance(v_id), false;
END
$fn$;

-- state: 'cancelled' (this call closed it), 'already_cancelled', 'done' (it was carried out before the cancel:
-- nothing to cancel) or 'expired' (closed as cancelled anyway, so it stops showing).
CREATE OR REPLACE FUNCTION storefront.member_credit_cancel(p_member_id text, p_op_token text, p_actor text)
RETURNS TABLE (op_token uuid, state text, entry_id bigint)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_id    uuid := storefront.member_credit_member(p_member_id);
  v_token uuid := storefront.member_credit_op_token(p_op_token);
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_req   record;
  v_state text;
BEGIN
  PERFORM pg_advisory_xact_lock(42080, hashtext(v_id::text));
  SELECT r.token, r.kind, r.amount_usd, r.opened_at, r.closed_how, r.entry_id INTO v_req
  FROM storefront.member_credit_requests r
  WHERE r.token = v_token AND r.auth_user_id = v_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reload the page, then try again.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:op_token';
  END IF;
  IF v_req.closed_how = 'done' THEN
    RETURN QUERY SELECT v_token, 'done'::text, v_req.entry_id::bigint;
    RETURN;
  END IF;
  IF v_req.closed_how = 'cancelled' THEN
    RETURN QUERY SELECT v_token, 'already_cancelled'::text, NULL::bigint;
    RETURN;
  END IF;
  v_state := CASE WHEN clock_timestamp() > v_req.opened_at + storefront.member_credit_request_ttl() THEN 'expired' ELSE 'cancelled' END;
  PERFORM set_config('storefront.credit_writer', 'organizers', true);
  UPDATE storefront.member_credit_requests r
     SET closed_how = 'cancelled', closed_at = clock_timestamp(), closed_by = v_actor
   WHERE r.token = v_token;
  PERFORM set_config('storefront.credit_writer', '', true);
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('storefront.member_credit_requests', v_token::text, 'member_credit_request_cancelled', v_actor,
          jsonb_build_object('member', v_id, 'kind', v_req.kind, 'amount_usd', v_req.amount_usd, 'state', v_state));
  RETURN QUERY SELECT v_token, v_state, NULL::bigint;
END
$fn$;

-- ── Ops: the spent credit as the order's one member-credit row ──────────

ALTER TABLE public.order_credits ADD COLUMN IF NOT EXISTS source TEXT;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_credits_source_known' AND conrelid = 'public.order_credits'::regclass) THEN
    ALTER TABLE public.order_credits ADD CONSTRAINT order_credits_source_known CHECK (source IS NULL OR source = 'member_credit');
  END IF;
END
$do$;
CREATE UNIQUE INDEX IF NOT EXISTS order_credits_one_member_credit ON public.order_credits (order_id) WHERE source = 'member_credit';
COMMENT ON COLUMN public.order_credits.source IS
  'NULL: an operator''s credit (addOrderCredit). member_credit: the member''s account credit spent on the storefront order, kept equal to it by sync_storefront_member_credit (Ops 1790107400); nobody else writes it.';

CREATE OR REPLACE FUNCTION public.order_credits_member_credit_guard()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF ((TG_OP <> 'INSERT' AND OLD.source IS NOT NULL) OR (TG_OP <> 'DELETE' AND NEW.source IS NOT NULL))
     AND coalesce(current_setting('snd.member_credit_sync', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A member''s account credit follows the storefront order; it changes only there.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$fn$;

DROP TRIGGER IF EXISTS order_credits_member_credit_guard ON public.order_credits;
CREATE TRIGGER order_credits_member_credit_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.order_credits
  FOR EACH ROW EXECUTE FUNCTION public.order_credits_member_credit_guard();

-- When a storefront order's credit goes DOWN (an edit, a cancel), Ops' copy
-- is lowered in the same transaction: Ops' due only ever errs high, so an
-- importer that does not run the sync can never leave an order reading more
-- paid than it is. The row is matched as the import proves it (raw_import's
-- storefront id, same campaign, same number) and locked; no 42001 here (an
-- Ops writer that holds 42001 never waits on a storefront order row while
-- it holds this credit row), and a write-off is left alone (it forgives
-- less of a larger due: still short, never paid). A credit that goes UP
-- reaches Ops at the next import.
CREATE OR REPLACE FUNCTION storefront.gb_order_credit_lower_ops()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  v_row record;
BEGIN
  IF NOT (NEW.credit_usd < OLD.credit_usd) THEN
    RETURN NULL;
  END IF;
  SELECT oc.id, oc.order_id, oc.amount_usd INTO v_row
  FROM public.orders lo
  JOIN public.order_credits oc ON oc.order_id = lo.id AND oc.source = 'member_credit'
  WHERE lo.group_buy_id = NEW.group_buy_id
    AND lo.order_number = NEW.order_number
    AND lo.raw_import->>'source' = 'storefront'
    AND lo.raw_import->>'storefront_order_id' = NEW.id::text
  FOR UPDATE OF oc;
  IF NOT FOUND OR v_row.amount_usd <= NEW.credit_usd THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('snd.member_credit_sync', 'on', true);
  IF NEW.credit_usd = 0 THEN
    DELETE FROM public.order_credits oc WHERE oc.id = v_row.id;
  ELSE
    UPDATE public.order_credits oc SET amount_usd = NEW.credit_usd WHERE oc.id = v_row.id;
  END IF;
  PERFORM set_config('snd.member_credit_sync', '', true);
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('order_credits', v_row.id::text, 'member_credit_lowered', 'storefront order ' || NEW.order_number,
          jsonb_build_object('order_id', v_row.order_id, 'amount_usd', v_row.amount_usd),
          jsonb_build_object('order_id', v_row.order_id, 'amount_usd', NEW.credit_usd, 'storefront_order_id', NEW.id));
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS orders_credit_lower_ops ON storefront.orders;
CREATE TRIGGER orders_credit_lower_ops
  AFTER UPDATE OF credit_usd, status ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.gb_order_credit_lower_ops();

-- sync_storefront_member_credit(order, actor): the order's member-credit row
-- set to what its storefront order's credit_usd says now. Lock 42001 on the
-- order as its own statement, then the storefront order found as the import
-- proves it (raw_import's storefront id, same campaign, same number). Not a
-- storefront order: no row back. Nothing to change: one row, changed false.
-- A change clears a standing write-off (it was worked out against the old
-- due), as addOrderCredit / deleteOrderCredit do, and is audited.
CREATE OR REPLACE FUNCTION public.sync_storefront_member_credit(p_order_id bigint, p_actor text)
RETURNS TABLE (order_id bigint, credit_usd numeric, changed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_actor  text := coalesce(nullif(btrim(p_actor), ''), 'import');
  v_number text;
  v_gb     bigint;
  v_sf_txt text;
  v_want   numeric;
  v_row_id bigint;
  v_have   numeric;
  v_new_id bigint;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(42001, p_order_id::int);

  SELECT o.order_number, o.group_buy_id, o.raw_import ->> 'storefront_order_id'
    INTO v_number, v_gb, v_sf_txt
  FROM public.orders o
  WHERE o.id = p_order_id AND o.raw_import ->> 'source' = 'storefront';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_sf_txt IS NULL OR v_sf_txt !~ '^[0-9]{1,18}$' THEN
    RAISE EXCEPTION 'Order % names no storefront order, so its member credit can''t be read.', v_number USING ERRCODE = 'no_data_found';
  END IF;
  -- FOR SHARE: a storefront write of the credit (an edit, a cancel) takes the
  -- row FOR UPDATE, so it either commits first (this read waits and sees the
  -- new figure, and its lowering trigger already moved the Ops row) or waits
  -- for this sync to commit (and then lowers what this wrote). Without it an
  -- edit could commit between this read and the write below, and the sync
  -- would put the stale, higher credit back (Codex review). Same order as
  -- every Ops writer: 42001, then the storefront order row.
  SELECT so.credit_usd INTO v_want
  FROM storefront.orders so
  WHERE so.id = v_sf_txt::bigint AND so.group_buy_id = v_gb AND so.order_number = v_number
  FOR SHARE OF so;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order %''s storefront order was not found in the same buy under the same number.', v_number USING ERRCODE = 'no_data_found';
  END IF;

  SELECT oc.id, oc.amount_usd INTO v_row_id, v_have
  FROM public.order_credits oc
  WHERE oc.order_id = p_order_id AND oc.source = 'member_credit';
  IF coalesce(v_have, 0) = v_want THEN
    RETURN QUERY SELECT p_order_id, v_want, false;
    RETURN;
  END IF;

  PERFORM set_config('snd.member_credit_sync', 'on', true);
  IF v_want = 0 THEN
    DELETE FROM public.order_credits oc WHERE oc.id = v_row_id;
  ELSIF v_row_id IS NULL THEN
    INSERT INTO public.order_credits (order_id, amount_usd, reason, created_by, source)
    VALUES (p_order_id, v_want, 'Member account credit, spent on p2collective.app', v_actor, 'member_credit')
    RETURNING id INTO v_new_id;
    v_row_id := v_new_id;
  ELSE
    UPDATE public.order_credits oc SET amount_usd = v_want WHERE oc.id = v_row_id;
  END IF;
  PERFORM set_config('snd.member_credit_sync', '', true);

  WITH wo AS (
    DELETE FROM public.order_writeoffs w WHERE w.order_id = p_order_id
    RETURNING w.id, w.order_id, w.amount_usd
  )
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  SELECT 'order_writeoffs', wo.id::text, 'writeoff_auto_cleared', v_actor,
         jsonb_build_object('order_id', wo.order_id, 'amount_usd', wo.amount_usd, 'trigger', 'member_credit_synced')
  FROM wo;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('order_credits', coalesce(v_row_id, 0)::text, 'member_credit_synced', v_actor,
          jsonb_build_object('order_id', p_order_id, 'amount_usd', coalesce(v_have, 0)),
          jsonb_build_object('order_id', p_order_id, 'amount_usd', v_want, 'storefront_order_id', v_sf_txt::bigint));
  RETURN QUERY SELECT p_order_id, v_want, true;
END
$fn$;

-- ── the import's read carries the credit ────────────────────────────────
-- The same view as 1790106200 with credit_usd after the payments. DROP +
-- CREATE because the new column sits before source_digest in r.*; nothing
-- depends on the view. A credit of 0 is left out of the digest, so every
-- digest recorded before this file still matches.

DROP VIEW IF EXISTS public.v_storefront_import_rows;
CREATE VIEW public.v_storefront_import_rows AS
SELECT r.*,
       d.digest AS imported_digest,
       (d.digest IS DISTINCT FROM r.source_digest
        -- a live order with no copy here
        OR (r.status <> 'cancelled' AND NOT EXISTS (
              SELECT 1 FROM public.orders lo
              WHERE lo.group_buy_id = r.group_buy_id
                AND lo.raw_import->>'source' = 'storefront'
                AND lo.raw_import->>'storefront_order_id' = r.id::text))
        -- a cancelled order whose copy here is not cancelled, or still holds
        -- a payment that is not rejected (a stale import wrote it after the
        -- cancellation settled): never left live, never left unseen
        OR (r.status = 'cancelled' AND EXISTS (
              SELECT 1 FROM public.orders lo
              WHERE lo.group_buy_id = r.group_buy_id
                AND lo.raw_import->>'source' = 'storefront'
                AND lo.raw_import->>'storefront_order_id' = r.id::text
                AND (lo.status::text <> 'cancelled'
                     OR EXISTS (SELECT 1 FROM public.payments lp
                                WHERE lp.order_id = lo.id AND lp.status <> 'rejected'))))
        -- a live order whose copy here does not carry the credit the member
        -- spent on it (1790107400): an import that wrote it without the sync
        -- (an Ops server bundle from before this file) leaves it due, so the
        -- next import with the sync settles it instead of the row reading short
        OR (r.status <> 'cancelled' AND r.credit_usd IS DISTINCT FROM COALESCE((
              SELECT SUM(oc.amount_usd)
              FROM public.orders lo
              JOIN public.order_credits oc ON oc.order_id = lo.id AND oc.source = 'member_credit'
              WHERE lo.group_buy_id = r.group_buy_id
                AND lo.raw_import->>'source' = 'storefront'
                AND lo.raw_import->>'storefront_order_id' = r.id::text), 0))) AS import_due
FROM (
  SELECT x.*,
         md5(((to_jsonb(x) - 'updated_at' - 'placed_at' - 'cancelled_at'
                - CASE WHEN x.credit_usd = 0 THEN 'credit_usd' ELSE '' END)
              || jsonb_build_object('placed_at', extract(epoch FROM x.placed_at),
                                    'cancelled_at', extract(epoch FROM x.cancelled_at)))::text) AS source_digest
  FROM (
    SELECT o.group_buy_id, o.id, o.order_number, o.status::text AS status, o.payment_rail::text AS payment_rail,
           o.contact_name, o.contact_email::text AS contact_email, o.contact_phone,
           o.telegram_username, o.discord_username,
           o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code,
           o.subtotal_usd, o.split_fees_usd, o.admin_fee_usd, o.shipping_fee_usd,
           o.insurance_usd, o.tip_usd, o.processor_fee_usd, o.total_usd,
           o.placed_at, o.cancelled_at, o.cancel_reason, o.customer_note, o.updated_at,
           COALESCE((
             SELECT json_agg(json_build_object(
                      'sku', p.sku_code, 'qty', i.qty, 'direct_ship', i.direct_ship, 'name', i.product_name_snapshot,
                      -- order-time snapshots: what the member was actually charged per unit and
                      -- as split fee, which must survive a later campaign price edit
                      'unit_price_usd', i.unit_price_usd, 'split_fee_usd', i.split_fee_usd)
                    ORDER BY i.id)
             FROM storefront.order_items i
             JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
             JOIN public.products p ON p.id = gbp.product_id
             WHERE i.order_id = o.id
           ), '[]'::json) AS items,
           COALESCE((
             SELECT json_agg(json_build_object(
                      'rail', pay.rail::text, 'method', pay.method::text, 'tx_hash', pay.tx_hash,
                      'receipt_ref', pay.receipt_ref, 'status', pay.status::text, 'verified_usd', pay.verified_usd,
                      'verify_error', pay.verify_error)
                    ORDER BY pay.id)
             FROM storefront.payments pay
             WHERE pay.gb_order_id = o.id
               -- EVERY claim, with its state; the mapper decides (1790106200)
           ), '[]'::json) AS payments,
           -- what the member's account credit pays (1790107400): Ops books it
           -- as the order's member-credit row (sync_storefront_member_credit)
           o.credit_usd
    FROM storefront.orders o
  ) x
) r
LEFT JOIN public.storefront_import_digests d ON d.storefront_order_id = r.id;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790107400_member_credit.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790107400_member_credit.sql');
