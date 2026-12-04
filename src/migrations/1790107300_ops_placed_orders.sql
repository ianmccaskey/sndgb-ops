-- Group-buy orders placed from Ops for a p2collective.app member (Ian,
-- 2026-12-04: "I would like to be able to manually create orders for
-- customers in the SNDGB app. If they have an account on the p2 collective
-- app I would like the manual order to link to their account so they can see
-- the order confirmation in their orders history as if the customer placed
-- it normally through the front end"). His choices the same day: group buys
-- only (store orders stay with the shops and P2 Collective Orders); the order
-- starts unpaid until the member pays it on the app or an admin records the
-- payment (crypto or cash) on the Ops order sheet; the member gets the usual
-- "order received" email; and when no account uses the email, Ops says so,
-- with an override, confirmed by hand, that places an order with no account.
--
-- p2collective.app stays the only pricer of a storefront campaign's orders
-- (shipping steps, the remote surcharge, the UPS upgrades, the once-per-buy
-- organizer fee, the total cap, all under its campaign lock 42010), and a
-- storefront campaign still takes no Ops-only order (1790101100). So Ops
-- never writes storefront.orders: it asks the storefront to place the order,
-- with a ONE-TIME TICKET like the campaign images of 1790106700:
--   1. Ops (Orders → Add order) mints a ticket with ops_order_ticket(): the
--      campaign, the member (resolved HERE from the email on their account,
--      never from what the browser sends later) or "no account", the order
--      as the form filled it, and the Ops user's name. Only the token's
--      sha256 is kept; the plain token goes back to that page once and can
--      be claimed for 10 minutes.
--   2. The Ops page POSTs the token to p2collective.app
--      /api/ops/group-buy-orders. The storefront CLAIMS it
--      (ops_order_ticket_claim: one request per ticket), reads the member and
--      the order from the ticket (no session, no request body), and places
--      the order through the same placeOrder a member's form uses: the
--      member's own visibility and section switch, the caps, the pricing.
--   3. In the same transaction as the order insert it calls
--      ops_order_ticket_use(), which consumes the ticket for that order, and
--      the order row carries placed_by = the Ops user who minted it. The
--      storefront audits the placement under that name.
--
-- storefront.orders.placed_by: the Ops user who placed the order, NULL when
-- the member placed it themselves. auth_user_id becomes nullable for the
-- no-account override: such an order is priced, numbered, capped and
-- imported like any other, nobody sees it on the app, and no email goes out
-- (the storefront's senders skip it). Every writer is bound:
--   * orders_owner_or_ops: an order has an account or was placed from Ops;
--   * orders_ops_placed_ticket (deferred, at commit): an order with
--     placed_by exists only beside the used ticket that placed it, minted by
--     that same Ops user for that same member (or for no account);
--   * orders_owner_fixed: neither column changes once written, so an order
--     never moves between members or gains or loses its owner;
--   * orders_ops_client_token: an Ops form's client token belongs to ONE
--     Ops-placed order, so a retry of that form finds its order (a
--     no-account one included; members keep sf_orders_client_token_uniq),
--     and ops_order_ticket refuses a ticket that would reuse the token for
--     another customer or campaign (a form whose first answer was lost and
--     whose customer was then changed). A no-account customer is told apart
--     by the contact email Ops typed: the mint, the use and the commit check
--     all compare it, so two no-account customers never share an order.
--   * a no-account order is refused at commit when an account (a Neon Auth
--     user or a storefront profile) uses its email: the customer signed up
--     after the lookup, and the order belongs in their account. Neon Auth's
--     own sign-up cannot take a lock of ours, so a sign-up committing in the
--     same instant as the order is the one residual, and the storefront also
--     checks before it places. ops_order_ticket refuses both paths for an
--     account that has never opened the app (no profile yet: an order needs
--     one to be theirs), asking for one sign-in first.
-- A no-account order cannot be cancelled on the app by anyone, so Ops cancels
-- it the same way: ops_order_cancel_ticket() for that order only (a member
-- cancels their own, including one Ops placed for them), claimed and used
-- like a placing ticket once the storefront has cancelled it under its locks.
--
-- Ticket minting is owner-only (Ops connects as the owner); the claim and the
-- use run as their owner and are granted to the least-privilege storefront
-- role when it exists (1790101500), like the campaign image functions.

ALTER TABLE storefront.orders ADD COLUMN IF NOT EXISTS placed_by TEXT;
ALTER TABLE storefront.orders ALTER COLUMN auth_user_id DROP NOT NULL;

ALTER TABLE storefront.orders DROP CONSTRAINT IF EXISTS orders_placed_by_shape;
ALTER TABLE storefront.orders ADD CONSTRAINT orders_placed_by_shape
  CHECK (placed_by IS NULL OR (placed_by = btrim(placed_by) AND length(placed_by) BETWEEN 1 AND 120));
ALTER TABLE storefront.orders DROP CONSTRAINT IF EXISTS orders_owner_or_ops;
ALTER TABLE storefront.orders ADD CONSTRAINT orders_owner_or_ops
  CHECK (auth_user_id IS NOT NULL OR placed_by IS NOT NULL);

-- an Ops form's client token places ONE order: a retry of the form finds it
-- (a no-account order always has placed_by, CHECK orders_owner_or_ops)
CREATE UNIQUE INDEX IF NOT EXISTS orders_ops_client_token
  ON storefront.orders (client_token) WHERE placed_by IS NOT NULL;

CREATE OR REPLACE FUNCTION storefront.orders_owner_fixed()
RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id OR NEW.placed_by IS DISTINCT FROM OLD.placed_by THEN
    RAISE EXCEPTION 'An order keeps the member it was placed for and who placed it.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS orders_owner_fixed ON storefront.orders;
CREATE TRIGGER orders_owner_fixed
  BEFORE UPDATE OF auth_user_id, placed_by ON storefront.orders
  FOR EACH ROW EXECUTE FUNCTION storefront.orders_owner_fixed();

CREATE TABLE IF NOT EXISTS storefront.ops_order_tickets (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  kind TEXT NOT NULL CHECK (kind IN ('place', 'cancel')),
  group_buy_id BIGINT NOT NULL REFERENCES storefront.campaign_settings(group_buy_id) ON DELETE CASCADE,
  -- place: the member the order is for, NULL = no account (confirmed in Ops); cancel: NULL
  auth_user_id UUID REFERENCES storefront.customer_profiles(auth_user_id) ON DELETE CASCADE,
  -- place: the order it placed (set when used); cancel: the order it cancels (set when minted)
  order_id BIGINT REFERENCES storefront.orders(id) ON DELETE CASCADE,
  -- place: the order as the Ops form filled it (the storefront validates and prices it); cancel: {reason}
  request JSONB NOT NULL CHECK (jsonb_typeof(request) = 'object' AND pg_column_size(request) <= 16384),
  created_by TEXT NOT NULL CHECK (created_by = btrim(created_by) AND length(created_by) BETWEEN 1 AND 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the last moment the ticket can be CLAIMED
  expires_at TIMESTAMPTZ NOT NULL,
  -- the storefront took it for one request
  claimed_at TIMESTAMPTZ,
  used_at TIMESTAMPTZ,
  CONSTRAINT ops_order_tickets_cancel_shape CHECK (kind <> 'cancel' OR (order_id IS NOT NULL AND auth_user_id IS NULL)),
  CONSTRAINT ops_order_tickets_place_used CHECK (kind <> 'place' OR (used_at IS NULL) = (order_id IS NULL)),
  CONSTRAINT ops_order_tickets_used_after_claim CHECK (used_at IS NULL OR claimed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ops_order_tickets_order ON storefront.ops_order_tickets (order_id) WHERE order_id IS NOT NULL;

-- A placing ticket. p_email is the email on the member's p2collective.app
-- account, resolved here; p_no_account says Ops confirmed placing an order
-- with no account, which is refused when an account DOES use the email.
-- p_request is the order (lines, rail, payment option, ship-to, speed,
-- insurance, note, client token, contact for a no-account order); only its
-- outline is checked here, the storefront validates and prices it.
CREATE OR REPLACE FUNCTION storefront.ops_order_ticket(p_group_buy_id bigint, p_email text, p_no_account boolean, p_request jsonb, p_actor text)
RETURNS text
LANGUAGE plpgsql AS $fn$
DECLARE
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_actor  text := left(coalesce(nullif(btrim(p_actor), ''), 'Ops'), 120);
  v_member uuid;
  v_lines  int;
  v_token  text;
  v_prior  record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storefront.campaign_settings cs WHERE cs.group_buy_id = p_group_buy_id) THEN
    RAISE EXCEPTION 'This campaign is not set up on p2collective.app, so its orders are added as Ops orders.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Enter the email on the customer''s p2collective.app account.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:email';
  END IF;
  IF p_request IS NULL OR jsonb_typeof(p_request) <> 'object' THEN
    RAISE EXCEPTION 'The order is missing. Fill the form again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF coalesce(p_request->>'client_token', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'The order has no request token. Reload the page and fill it again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_lines := CASE WHEN jsonb_typeof(p_request->'lines') = 'array' THEN jsonb_array_length(p_request->'lines') ELSE 0 END;
  IF v_lines < 1 OR v_lines > 40 THEN
    RAISE EXCEPTION 'Add between 1 and 40 lines.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;

  -- deleted members' profiles carry a rewritten email, so they never match
  SELECT cp.auth_user_id INTO v_member FROM storefront.customer_profiles cp WHERE cp.email = v_email::public.citext;
  -- signed up but never opened the app: no profile yet, so an order can't be theirs, and it isn't "no account"
  IF v_member IS NULL AND EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.email = v_email) THEN
    RAISE EXCEPTION 'They have a p2collective.app account but haven''t opened the app since signing up. Ask them to sign in once, then look them up again.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'account-without-profile';
  END IF;
  IF coalesce(p_no_account, false) THEN
    IF v_member IS NOT NULL THEN
      RAISE EXCEPTION 'A p2collective.app account uses that email. Place the order for that member instead.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:email';
    END IF;
    IF jsonb_typeof(p_request->'ship_to') <> 'object' OR coalesce(btrim(p_request->'ship_to'->>'contact_name'), '') = '' THEN
      RAISE EXCEPTION 'An order with no account needs the customer''s name and full ship-to.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:ship_to';
    END IF;
  ELSIF v_member IS NULL THEN
    RAISE EXCEPTION 'No p2collective.app account uses that email.'
      USING ERRCODE = 'no_data_found', HINT = 'no-account';
  END IF;

  -- this form already placed an order (its answer may have been lost): a retry must be for the same
  -- customer and campaign, so it finds that order instead of placing a second one for someone else
  SELECT o.order_number, o.auth_user_id, o.group_buy_id, o.contact_email INTO v_prior
    FROM storefront.orders o
   WHERE o.client_token = (p_request->>'client_token')::uuid AND o.placed_by IS NOT NULL;
  IF FOUND AND (v_prior.auth_user_id IS DISTINCT FROM v_member OR v_prior.group_buy_id <> p_group_buy_id
                -- no account: the customer is the email Ops typed
                OR (v_member IS NULL AND lower(v_prior.contact_email::text) <> v_email)) THEN
    RAISE EXCEPTION 'This form already placed order % for another customer or buy. Close it and start a new order.', v_prior.order_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- tickets a day past their end are forgotten (the orders and their audit rows keep what was placed)
  DELETE FROM storefront.ops_order_tickets t WHERE t.expires_at < now() - interval '1 day' AND t.used_at IS NULL;

  -- 244 random bits; only the hash is kept
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO storefront.ops_order_tickets (token_sha256, kind, group_buy_id, auth_user_id, request, created_by, expires_at)
  VALUES (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), 'place', p_group_buy_id, v_member,
          -- a no-account order is contacted at the email Ops typed
          CASE WHEN v_member IS NULL THEN p_request || jsonb_build_object('contact_email', v_email) ELSE p_request - 'contact_email' END,
          v_actor, now() + interval '10 minutes');
  RETURN v_token;
END
$fn$;

-- A cancelling ticket, for an order placed in Ops with no account only: a
-- member cancels their own order on the app, one Ops placed for them included.
CREATE OR REPLACE FUNCTION storefront.ops_order_cancel_ticket(p_order_id bigint, p_reason text, p_actor text)
RETURNS text
LANGUAGE plpgsql AS $fn$
DECLARE
  v_actor text := left(coalesce(nullif(btrim(p_actor), ''), 'Ops'), 120);
  v_order storefront.orders%ROWTYPE;
  v_token text;
BEGIN
  SELECT * INTO v_order FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order is not on p2collective.app.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_order.auth_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'This order belongs to a member''s account: they cancel it on p2collective.app.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_order.status <> 'unpaid' THEN
    RAISE EXCEPTION 'Only an unpaid order is cancelled from here.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  DELETE FROM storefront.ops_order_tickets t WHERE t.expires_at < now() - interval '1 day' AND t.used_at IS NULL;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO storefront.ops_order_tickets (token_sha256, kind, group_buy_id, order_id, request, created_by, expires_at)
  VALUES (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), 'cancel', v_order.group_buy_id, v_order.id,
          jsonb_build_object('reason', nullif(left(btrim(coalesce(p_reason, '')), 300), '')),
          v_actor, now() + interval '10 minutes');
  RETURN v_token;
END
$fn$;

-- Take a live ticket for ONE request: what it asks, or no row when it is
-- unknown, already claimed, used or past its claiming window.
CREATE OR REPLACE FUNCTION storefront.ops_order_ticket_claim(p_token text)
RETURNS TABLE (kind text, group_buy_id bigint, auth_user_id uuid, order_id bigint, request jsonb, created_by text)
LANGUAGE sql VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
  UPDATE storefront.ops_order_tickets t
     SET claimed_at = now()
   WHERE t.token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     AND t.claimed_at IS NULL
     AND t.used_at IS NULL
     AND t.expires_at > now()
  RETURNING t.kind, t.group_buy_id, t.auth_user_id, t.order_id, t.request, t.created_by
$fn$;

-- Consume a claimed ticket for the order it placed (or found again: a retry
-- of the same Ops form carries the same client token) or cancelled, within 5
-- minutes of the claim. Called inside the storefront's own transaction, so an
-- order and its ticket commit together or not at all.
CREATE OR REPLACE FUNCTION storefront.ops_order_ticket_use(p_token text, p_order_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
DECLARE
  t storefront.ops_order_tickets%ROWTYPE;
  o storefront.orders%ROWTYPE;
BEGIN
  SELECT * INTO t FROM storefront.ops_order_tickets x
   WHERE x.token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   FOR UPDATE;
  IF NOT FOUND OR t.claimed_at IS NULL OR t.used_at IS NOT NULL OR t.claimed_at < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'This order request expired or was already used. Fill it again in Ops.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO o FROM storefront.orders x WHERE x.id = p_order_id;
  IF NOT FOUND OR o.group_buy_id <> t.group_buy_id THEN
    RAISE EXCEPTION 'That order is not this request''s.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF t.kind = 'place' THEN
    IF o.auth_user_id IS DISTINCT FROM t.auth_user_id
       OR o.client_token::text <> (t.request->>'client_token')
       OR o.placed_by IS DISTINCT FROM t.created_by
       -- no account: the customer is the email Ops typed (written into the ticket by ops_order_ticket)
       OR (t.auth_user_id IS NULL AND lower(o.contact_email::text) IS DISTINCT FROM lower(t.request->>'contact_email')) THEN
      RAISE EXCEPTION 'That order is not this request''s.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE storefront.ops_order_tickets SET used_at = now(), order_id = o.id WHERE id = t.id;
  ELSE
    IF o.id <> t.order_id OR o.status <> 'cancelled' THEN
      RAISE EXCEPTION 'That order is not this request''s.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE storefront.ops_order_tickets SET used_at = now() WHERE id = t.id;
  END IF;
END
$fn$;

-- An order placed from Ops (placed_by) commits only beside the placing ticket
-- that same transaction used for it: minted by that Ops user, for that member
-- or for no account. Deferred, because the ticket is consumed with the new
-- order's id after the insert. SECURITY DEFINER: the inserting role (the
-- least-privilege storefront role, once it exists) has no read of the
-- tickets table, only the claim and use functions.
CREATE OR REPLACE FUNCTION storefront.orders_ops_placed_ticket()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, storefront, neon_auth
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM storefront.ops_order_tickets t
     WHERE t.kind = 'place' AND t.order_id = NEW.id AND t.used_at IS NOT NULL
       AND t.created_by = NEW.placed_by
       AND t.auth_user_id IS NOT DISTINCT FROM NEW.auth_user_id
       AND (t.auth_user_id IS NOT NULL OR lower(t.request->>'contact_email') = lower(NEW.contact_email::text))
  ) THEN
    RAISE EXCEPTION 'An order placed from Ops needs the one-time request Ops made for it.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- no account: the customer may have signed up since Ops looked them up; then the order belongs in their account
  IF NEW.auth_user_id IS NULL AND (
       EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.email = lower(NEW.contact_email::text))
    OR EXISTS (SELECT 1 FROM storefront.customer_profiles cp WHERE lower(cp.email::text) = lower(NEW.contact_email::text))
  ) THEN
    RAISE EXCEPTION 'A p2collective.app account now uses that email. Look the customer up again and place the order in their account.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'account-exists';
  END IF;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS orders_ops_placed_ticket ON storefront.orders;
CREATE CONSTRAINT TRIGGER orders_ops_placed_ticket
  AFTER INSERT ON storefront.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.placed_by IS NOT NULL)
  EXECUTE FUNCTION storefront.orders_ops_placed_ticket();

REVOKE ALL ON TABLE storefront.ops_order_tickets FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.ops_order_ticket(bigint, text, boolean, jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.ops_order_cancel_ticket(bigint, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.ops_order_ticket_claim(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.ops_order_ticket_use(text, bigint) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_storefront') THEN
    GRANT EXECUTE ON FUNCTION storefront.ops_order_ticket_claim(text) TO p2_storefront;
    GRANT EXECUTE ON FUNCTION storefront.ops_order_ticket_use(text, bigint) TO p2_storefront;
  END IF;
END
$grant$;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790107300_ops_placed_orders.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790107300_ops_placed_orders.sql');
