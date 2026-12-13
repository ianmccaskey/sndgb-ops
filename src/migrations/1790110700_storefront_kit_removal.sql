-- 1790110700: the organizers take kits off a p2collective.app group-buy
-- order, and the member sees it.
--
-- 2026-12-13, order 2026-E2-239: a member asked to swap a paid NAD+ for a
-- second Klowverine. Ops' order sheet did it with "Remove" and "Edit qty",
-- which change only Ops' copy of the lines (qty_override / removed_at, built
-- for base44 orders, whose edits are pushed upstream). Nothing reaches
-- p2collective.app, so the member still saw the order as placed: eight more
-- E2 orders were in the same state. Ian, asked how a change to a paid order
-- should reach the member ("Yes, build it"):
--   - kits ADDED to a paid order are an add-on payment: Ops' Add order places
--     them for the member as an addition (1790107300, 1790109200), already
--     built;
--   - kits REMOVED from a paid order: the organizer is asked whether the
--     money comes back as a refund or as account credit, and it is recorded
--     that way;
--   - only the kits come off: shipping, the organizer fee, insurance, a tip
--     and the other kits stay as charged (paid orders are never re-priced),
--     and a removal that would undo a bulk price or a direct-ship size is
--     refused with the reason.
--
--  * storefront.order_kits_remove(Ops order, lines, return, expected version,
--    expected amount back, reason, actor, dry run) is the ONE writer of a
--    placed p2collective.app order's lines outside the storefront's own
--    pricing. It takes [{group_buy_product_id, qty}] kits OFF (half steps),
--    writes the storefront order's lines and Ops' copy together (the values
--    the import's mapper writes, so recon, demand and Fulfillment see it at
--    once; the import writes them again), and lowers subtotal and total by
--    exactly what those kits were charged: round(price x qty, 2) per line as
--    p2collective.app's pricer rounds it, plus the line's split fee when its
--    half kit goes. Nothing else on the order moves.
--  * Locks as the ship-to change (1790110500): 42001 on each part's Ops
--    order, ascending, each its own statement; 42010 on the campaign; the
--    group read again and refused if it moved; the storefront orders FOR
--    UPDATE, Ops' copies FOR UPDATE, the buy's import lease FOR SHARE
--    (refused while any import holds it: a run that read the old lines would
--    write them back over Ops' copy); a credit then takes 42080 on the member.
--  * Refused while: the order is cancelled; a box here carries it (draft or
--    sent, not cancelled); a line it changes has a direct-ship transfer or
--    shipped direct, comps more kits than it keeps, or (taken off whole) is
--    on a voided box's record; Ops' copy carries Ops-only line edits (undo
--    them first) or is behind p2collective.app (import first); a payment of
--    it is still being checked (an Ops hash pending, a claim pending on
--    p2collective.app, a coin swap that may still deliver); it would leave
--    no kit (cancel instead), a half kit the order paid no split fee for, or
--    more account credit on the order than it would then cost; the bulk
--    price credit of the order would change, or a bulk-priced line would end
--    under its minimum; the order's direct ship or faster UPS label would no
--    longer hold (the storefront's own commit-time checks, run here first).
--  * What comes back is what the member paid for those kits and no more:
--    LEAST(kits value, what Ops' reconciliation shows overpaid once they are
--    off). Nothing paid: nothing comes back. Otherwise the organizer picks:
--      'credit': a member_credit_entries 'given' row naming the order
--        (writer 'kits', which the ledger guard now accepts), emailed by the
--        storefront worker as any credit given. The money stays in the buy's
--        wallet as the member's credit, so Ops counts it as billed on the
--        order (v_order_reconciliation.kit_credit_usd: the order stays
--        matched) and as revenue of the buy (v_group_buy_pnl.kit_credit_usd),
--        which the member_credit order credit offsets when it is spent.
--      'refund': the order is left overpaid by that amount, and Ops' existing
--        refund form records the refund (addOrderRefund: the rail and wallet
--        rules, the overpay cap). Nothing here writes order_refunds.
--  * Compare-and-set: the confirm passes the storefront order's version
--    ('v' || epoch of updated_at, as the preview read it) and the amount the
--    preview said comes back; either moving refuses, so a double click or a
--    retry after a lost answer never takes kits off or credits twice.
--  * storefront.assert_bulk_prices (1790110600) refused every line write on
--    an order placed before its bulk price (list-priced kits over the
--    minimum, owed the difference as credit): nine E2 orders. Its two
--    whole-order checks (a list line over the minimum, the credit settled)
--    now stand aside for ONE order only: the one this writer took kits off,
--    and only while that order's group still holds exactly the lines and
--    bulk credits the writer left (the mark storefront.bulk_lines =
--    'kits-off-1:<order>:<storefront.bulk_lines_digest of its group>',
--    recomputed at commit; Codex round 1). This writer refuses itself a
--    removal that changes the credit owed or leaves a bulk-priced line under
--    its minimum; any other write, in this transaction or not, is held as
--    before.
--  * public.preview_storefront_kit_removal runs the same function as a dry
--    run and rolls it back (an inner block ending in SQLSTATE KR001), so the
--    preview refuses exactly what the removal would.
--  * storefront.order_kit_removals is the record (lines with names, value,
--    amount back and how, reason, the Ops user): p2collective.app's order
--    page shows the member what came off and how the money came back, never
--    the reason or who; Ops' order sheet lists them. Rows never change.
--
-- Read by p2collective-app (order page, REQUIRED_MIGRATIONS) and SND GB Ops
-- (order sheet: previewStorefrontKitRemoval, removeStorefrontOrderKits,
-- listStorefrontKitRemovals).

-- ---------------------------------------------------------------------------
-- the record of every removal
-- ---------------------------------------------------------------------------

CREATE TABLE storefront.order_kit_removals (
  id              bigserial PRIMARY KEY,
  order_id        bigint NOT NULL REFERENCES storefront.orders(id),
  ops_order_id    bigint NOT NULL REFERENCES public.orders(id),
  group_buy_id    bigint NOT NULL,
  lines           jsonb NOT NULL,
  kits_value_usd  numeric(12,2) NOT NULL,
  returned_usd    numeric(12,2) NOT NULL,
  returned_as     text NOT NULL,
  credit_entry_id bigint UNIQUE REFERENCES storefront.member_credit_entries(id),
  reason          text NOT NULL,
  actor           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_kit_removals_lines CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 60),
  CONSTRAINT order_kit_removals_value CHECK (kits_value_usd >= 0 AND returned_usd >= 0 AND returned_usd <= kits_value_usd),
  CONSTRAINT order_kit_removals_return CHECK (
    (returned_as = 'none' AND returned_usd = 0 AND credit_entry_id IS NULL)
    OR (returned_as = 'credit' AND returned_usd > 0 AND credit_entry_id IS NOT NULL)
    OR (returned_as = 'refund' AND returned_usd > 0 AND credit_entry_id IS NULL)),
  CONSTRAINT order_kit_removals_reason CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  CONSTRAINT order_kit_removals_actor CHECK (btrim(actor) <> '' AND char_length(actor) <= 120)
);
CREATE INDEX order_kit_removals_order ON storefront.order_kit_removals (order_id);
CREATE INDEX order_kit_removals_ops_order ON storefront.order_kit_removals (ops_order_id);

COMMENT ON TABLE storefront.order_kit_removals IS
  'Kits the organizers took off a placed p2collective.app order (1790110700), written only by storefront.order_kits_remove: what came off, what it was charged, how much came back and how (account credit, refund, none). Rows never change.';

CREATE FUNCTION storefront.order_kit_removals_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A record of kits taken off an order never changes.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_setting('storefront.kit_removal', true) IS DISTINCT FROM 'remove-1' THEN
    RAISE EXCEPTION 'Kits come off a p2collective.app order only through storefront.order_kits_remove.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER order_kit_removals_guard
  BEFORE INSERT OR UPDATE OR DELETE ON storefront.order_kit_removals
  FOR EACH ROW EXECUTE FUNCTION storefront.order_kit_removals_guard();

-- ---------------------------------------------------------------------------
-- the credit ledger takes one more writer: kits taken off an order
-- (1790110600's guard, with the 'kits' branch added)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.member_credit_entries_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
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
    -- kits the organizers took off a paid order come back as credit (1790110700): given only, naming the order
    IF v_writer = 'kits' AND NEW.kind = 'given' AND NEW.gb_order_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Credit is given or taken back only by carrying out a request (storefront.member_credit_carry_out), by the bulk price (storefront.bulk_credit_settle) or for kits taken off an order (storefront.order_kits_remove).' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.kind IN ('spent', 'returned') AND v_writer <> 'order' THEN
    RAISE EXCEPTION 'Credit is spent or returned only by setting an order''s credit_usd.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- the bulk price's commit-time check (1790110600's body) lets kits come off an order placed before a bulk price
-- ---------------------------------------------------------------------------
-- An order placed before a line had its bulk price holds list-priced kits over the minimum, owed the difference
-- as credit (Products, "Credit them"); every write of any of its lines was refused here, so no kit could come off
-- it. storefront.order_kits_remove only lowers quantities, never adds a kit or changes a price, and refuses a
-- removal that would change the bulk price credit owed or leave a bulk-priced line under its minimum. The two
-- checks that judge the order as a whole (a list line over the minimum, the credit settled) stand aside only for
-- the order its mark names, and only while the group's lines and bulk credits are exactly what the removal left
-- (their digest is in the mark and is recomputed here): a caller-set flag alone, another order, or any later
-- change of those rows gets every check. Every other writer is held exactly as before.

-- what the bulk price rules read for an order's group: its live lines and the credit already given for them
CREATE FUNCTION storefront.bulk_lines_digest(p_lead bigint)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT md5(
    COALESCE((SELECT string_agg(o.id || ':' || i.group_buy_product_id || ':' || i.qty || ':' || i.unit_price_usd || ':' || i.bulk_price,
                                ',' ORDER BY o.id, i.group_buy_product_id)
              FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
              WHERE (o.id = p_lead OR o.adds_to_order_id = p_lead) AND o.status::text <> 'cancelled'), '')
    || '|' ||
    COALESCE((SELECT string_agg(c.group_buy_product_id || ':' || c.credited_usd, ',' ORDER BY c.group_buy_product_id)
              FROM storefront.bulk_price_credits c WHERE c.lead_order_id = p_lead), ''))
$$;

CREATE OR REPLACE FUNCTION storefront.assert_bulk_prices(p_order_id bigint, p_lines boolean)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_lead     bigint;
  v_gb       bigint;
  v_status   text;
  v_number   text;
  v_member   uuid;
  v_mark     text := current_setting('storefront.bulk_lines', true);
  v_kits_off boolean := false;
  r          record;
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
  -- kits taken off by storefront.order_kits_remove (1790110700): this order, its group exactly as the removal left it
  IF v_mark LIKE 'kits-off-1:%' THEN
    v_kits_off := v_mark = 'kits-off-1:' || p_order_id || ':' || storefront.bulk_lines_digest(v_lead);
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
    IF NOT v_kits_off AND NOT r.bulk_price AND r.order_id = p_order_id AND r.bulk_min_kits IS NOT NULL AND r.kits >= r.bulk_min_kits THEN
      RAISE EXCEPTION '%: order % (with its add-ons) has % kits, so they are at the bulk price of $% a kit. Reload the page and try again.',
        r.name, v_number, trim_scale(r.kits), r.bulk_price_usd
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'bulk-price-under';
    END IF;
  END LOOP;
  SELECT o.auth_user_id INTO v_member FROM storefront.orders o WHERE o.id = v_lead;
  IF NOT v_kits_off AND v_member IS NOT NULL AND EXISTS (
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
$$;

-- ---------------------------------------------------------------------------
-- the writer
-- ---------------------------------------------------------------------------

CREATE FUNCTION storefront.order_kits_remove(
  p_ops_order_id        bigint,
  p_lines               jsonb,
  p_return              text,
  p_expected_version    text,
  p_expected_return_usd numeric,
  p_reason              text,
  p_actor               text,
  p_dry_run             boolean
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_actor     text := NULLIF(btrim(COALESCE(p_actor, '')), '');
  v_reason    text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_number    text;
  v_source    text;
  v_sf        bigint;
  v_gb        bigint;
  v_lead      bigint;
  v_ids       bigint[];
  v_ids2      bigint[];
  v_ops       bigint[];
  v_ops2      bigint[];
  v_op        bigint;
  v_me        storefront.orders%ROWTYPE;
  v_po        public.orders%ROWTYPE;
  v_leased    boolean;
  v_lease     text;
  v_version   text;
  v_box       text;
  v_req       record;
  v_line      record;
  v_oi        public.order_items%ROWTYPE;
  v_name      text;
  v_new       numeric;
  v_line_usd  numeric;
  v_split_usd numeric;
  v_sub       numeric := 0;
  v_split     numeric := 0;
  v_lines     jsonb := '[]'::jsonb;
  v_owed      jsonb := '{}'::jsonb;
  v_bulk      record;
  v_left      integer;
  v_over      numeric;
  v_value     numeric;
  v_back      numeric;
  v_as        text;
  v_entry     bigint;
  v_removal   bigint;
  v_direct    text;
  v_wo        record;
  v_result    jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Sign in to Ops first: taking kits off an order names who did it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(v_actor) > 120 THEN
    RAISE EXCEPTION 'The Ops user name is too long to record.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT p_dry_run AND v_reason IS NULL THEN
    RAISE EXCEPTION 'Say why the kits come off.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the reason under 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;

  -- the request: kits to take off, one entry per campaign line, in half steps
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Pick the kits to take off.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF jsonb_array_length(p_lines) > 60 THEN
    RAISE EXCEPTION 'That is more lines than an order holds.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lines) e
    WHERE jsonb_typeof(e) <> 'object'
       OR jsonb_typeof(e->'group_buy_product_id') <> 'number'
       OR jsonb_typeof(e->'qty') <> 'number'
       OR (e->>'group_buy_product_id') !~ '^[1-9][0-9]{0,17}$'
       OR (e->>'qty') !~ '^[0-9]{1,4}(\.[05]0*)?$'
       OR (e->>'qty')::numeric <= 0
  ) THEN
    RAISE EXCEPTION 'Each line to take off names its product and a number of kits (a half kit as .5).' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF (SELECT count(DISTINCT e->>'group_buy_product_id') FROM jsonb_array_elements(p_lines) e) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'A product is listed twice: one entry per line.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF NOT p_dry_run AND p_return IS NOT NULL AND p_return NOT IN ('credit', 'refund') THEN
    RAISE EXCEPTION 'The money comes back as a refund or as account credit.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:return';
  END IF;

  SELECT o.order_number, o.raw_import->>'source' INTO v_number, v_source
  FROM public.orders o
  WHERE o.id = p_ops_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_source IS DISTINCT FROM 'storefront' THEN
    RAISE EXCEPTION 'Order % was not placed on p2collective.app: change its lines with Edit qty and Remove.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_sf := public.storefront_order_of(p_ops_order_id);
  IF v_sf IS NULL THEN
    RAISE EXCEPTION 'Order %''s p2collective.app order was not found in the same buy under the same number.', v_number
      USING ERRCODE = 'no_data_found';
  END IF;
  SELECT o.group_buy_id, COALESCE(o.adds_to_order_id, o.id) INTO v_gb, v_lead
  FROM storefront.orders o
  WHERE o.id = v_sf;

  -- the group and its Ops copies, read before any lock; both are read again under the locks
  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids
  FROM storefront.orders o
  WHERE o.status <> 'cancelled' AND (o.id = v_lead OR o.adds_to_order_id = v_lead);
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids, '{}') || v_sf);

  -- 42001 on each part's Ops order, ascending, each its own statement (box writers and the import hold it)
  FOREACH v_op IN ARRAY COALESCE(v_ops, '{}'::bigint[]) LOOP
    PERFORM pg_advisory_xact_lock(42001, v_op::int);
  END LOOP;
  -- the campaign key the storefront places, edits and cancels under (p2collective-app lib/orders/place.ts)
  PERFORM pg_advisory_xact_lock(42010, v_gb::int);

  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids2
  FROM storefront.orders o
  WHERE o.status <> 'cancelled' AND (o.id = v_lead OR o.adds_to_order_id = v_lead);
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops2
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids2, '{}') || v_sf);
  IF v_ids2 IS DISTINCT FROM v_ids OR v_ops2 IS DISTINCT FROM v_ops THEN
    RAISE EXCEPTION 'Order % changed while its kits were being taken off. Reload it and try again.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- the rows: the storefront orders (the order itself too, should it be cancelled), then Ops' copies
  PERFORM 1 FROM storefront.orders o WHERE o.id = ANY(COALESCE(v_ids, '{}') || v_sf) ORDER BY o.id FOR UPDATE OF o;
  PERFORM 1 FROM public.orders o WHERE o.id = ANY(COALESCE(v_ops, '{}')) ORDER BY o.id FOR UPDATE OF o;

  -- no import of this buy may be in flight: a run reads the storefront rows after it claims the lease
  -- (src/lib/orderImport.ts), so one that read the old lines would write them back over Ops' copy (1790109300)
  INSERT INTO public.order_import_state (group_buy_id) VALUES (v_gb) ON CONFLICT (group_buy_id) DO NOTHING;
  SELECT st.lease_token IS NOT NULL, st.lease_holder INTO v_leased, v_lease
  FROM public.order_import_state st
  WHERE st.group_buy_id = v_gb
  FOR SHARE OF st;
  IF v_leased THEN
    RAISE EXCEPTION 'An import of this buy is running right now (%), and it may carry order %''s old lines back. Try again in a minute.',
      COALESCE(v_lease, 'another run'), v_number
      USING ERRCODE = 'lock_not_available';
  END IF;

  SELECT * INTO v_me FROM storefront.orders o WHERE o.id = v_sf;
  SELECT * INTO v_po FROM public.orders o WHERE o.id = p_ops_order_id;
  v_version := 'v' || extract(epoch FROM v_me.updated_at)::text;

  IF v_me.status::text = 'cancelled' OR v_po.status::text IN ('cancelled', 'refunded') THEN
    RAISE EXCEPTION 'Order % is cancelled.', v_number USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT p_dry_run AND p_expected_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'Order % changed since this form loaded it (on p2collective.app or in another tab). Reload it and check before taking kits off.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- a box here carries the kits it was packed with: they come off only before it is made
  SELECT string_agg(DISTINCT CASE WHEN s.finalized_at IS NULL THEN 'draft #' ELSE 'box #' END || s.id, ', ') INTO v_box
  FROM public.shipment_orders sor
  JOIN public.shipments s ON s.id = sor.shipment_id AND s.cancelled_at IS NULL
  WHERE sor.order_id = p_ops_order_id;
  IF v_box IS NOT NULL THEN
    RAISE EXCEPTION 'Order % is already in % here. Kits come off only before it is packed: cancel that box or discard the draft in the Ship dialog first.', v_number, v_box
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- Ops-only line edits (qty_override, removed_at, local lines) never reached the member: undone first, so both
  -- copies describe the same order before anything comes off
  IF EXISTS (SELECT 1 FROM public.order_items oi
             WHERE oi.order_id = p_ops_order_id
               AND (oi.qty_override IS NOT NULL OR oi.removed_at IS NOT NULL OR oi.item_source <> 'import')) THEN
    RAISE EXCEPTION 'Order % has line changes made in Ops only (Edit qty, Remove or Add item), which the member never saw. Undo them first (Restore, clear the quantity, remove the added line), then take the kits off here.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- Ops' copy must be the order as p2collective.app holds it now
  IF v_po.total_usd IS DISTINCT FROM v_me.total_usd OR v_po.subtotal_usd IS DISTINCT FROM v_me.subtotal_usd
     OR (SELECT count(*) FROM public.order_items oi WHERE oi.order_id = p_ops_order_id)
        <> (SELECT count(*) FROM storefront.order_items i WHERE i.order_id = v_sf)
     OR EXISTS (SELECT 1 FROM storefront.order_items i
                LEFT JOIN public.order_items oi ON oi.order_id = p_ops_order_id AND oi.group_buy_product_id = i.group_buy_product_id
                WHERE i.order_id = v_sf
                  AND (oi.id IS NULL OR oi.qty IS DISTINCT FROM i.qty OR oi.unit_price_usd IS DISTINCT FROM i.unit_price_usd)) THEN
    RAISE EXCEPTION 'Ops'' copy of order % is behind p2collective.app. Let the import bring it in (Import, or Check now in Campaign Setup), then try again.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- a payment still being checked was sent for the order as it is: nothing comes off under it
  IF EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = p_ops_order_id AND p.status = 'pending')
     OR EXISTS (SELECT 1 FROM storefront.payments p WHERE p.gb_order_id = v_sf AND p.status::text = 'pending') THEN
    RAISE EXCEPTION 'A payment of order % is still being checked. Take kits off once it is verified or rejected.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF EXISTS (SELECT 1 FROM storefront.near_swaps w
             WHERE w.gb_order_id = v_sf
               AND (w.status::text NOT IN ('SUCCESS', 'REFUNDED', 'FAILED') OR (w.status::text = 'SUCCESS' AND w.payment_id IS NULL))
               AND (w.status::text <> 'PENDING_DEPOSIT' OR w.deadline > now() - interval '73 hours')) THEN
    RAISE EXCEPTION 'A coin swap toward order % may still deliver. Take kits off once it has paid or been refunded.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- the bulk price credit of the order's group as it stands, for each product the request touches
  SELECT COALESCE(jsonb_object_agg(x.gbp::text, storefront.bulk_credit_owed(v_lead, x.gbp)), '{}'::jsonb) INTO v_owed
  FROM (SELECT (e->>'group_buy_product_id')::bigint AS gbp FROM jsonb_array_elements(p_lines) e) x;

  -- a whole-order or per-product direct ship spans the group (1790109800): this writer judges the group, as the
  -- switch does, and the commit-time check below holds it to the sizes
  PERFORM set_config('storefront.direct_group', 'group-1', true);

  FOR v_req IN
    SELECT (e->>'group_buy_product_id')::bigint AS gbp, (e->>'qty')::numeric AS qty
    FROM jsonb_array_elements(p_lines) e
    ORDER BY 1
  LOOP
    SELECT p.name || COALESCE(' ' || p.mass_label, '') INTO v_name
    FROM public.group_buy_products g JOIN public.products p ON p.id = g.product_id
    WHERE g.id = v_req.gbp AND g.group_buy_id = v_gb;
    SELECT i.* INTO v_line FROM storefront.order_items i
    WHERE i.order_id = v_sf AND i.group_buy_product_id = v_req.gbp
    FOR UPDATE OF i;
    IF NOT FOUND THEN
      RAISE EXCEPTION '% is not on order %.', COALESCE(v_name, 'That product'), v_number
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
    END IF;
    IF v_req.qty > v_line.qty THEN
      RAISE EXCEPTION 'Order % has % of %, so % can''t come off.', v_number, trim_scale(v_line.qty), v_name, trim_scale(v_req.qty)
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
    END IF;
    v_new := v_line.qty - v_req.qty;
    IF v_new > 0 AND v_line.qty % 1 = 0 AND v_new % 1 <> 0 THEN
      RAISE EXCEPTION 'Taking % of % off order % would leave a half kit, which the order paid no split fee for. Take whole kits off.', trim_scale(v_req.qty), v_name, v_number
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
    END IF;

    SELECT oi.* INTO v_oi FROM public.order_items oi
    WHERE oi.order_id = p_ops_order_id AND oi.group_buy_product_id = v_req.gbp
    FOR UPDATE OF oi;
    IF EXISTS (SELECT 1 FROM public.transfers t WHERE t.direct_order_item_id = v_oi.id) OR v_oi.direct_fulfilled_at IS NOT NULL THEN
      RAISE EXCEPTION '% of order % ships direct from the vendor and that shipment is already set up or sent, so its kits stay.', v_name, v_number
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF v_oi.comp_qty > v_new THEN
      RAISE EXCEPTION '% kits of % on order % are comped, more than the % it would keep. Lower the comp first.', trim_scale(v_oi.comp_qty), v_name, v_number, trim_scale(v_new)
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF v_new = 0 AND EXISTS (SELECT 1 FROM public.shipment_items si WHERE si.order_item_id = v_oi.id) THEN
      RAISE EXCEPTION '% of order % is on the record of a box shipped before (voided or refunded), so the line stays. Take off all but a half kit, or ask for help.', v_name, v_number
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;

    -- exactly what these kits were charged: the line's total as p2collective.app's pricer rounds it (lib/pricing.ts
    -- mulQty, half away from zero), before less after, and the split fee once the half kit goes
    v_line_usd := round(v_line.unit_price_usd * v_line.qty, 2) - round(v_line.unit_price_usd * v_new, 2);
    v_split_usd := CASE WHEN v_line.qty % 1 <> 0 AND v_new % 1 = 0 THEN v_line.split_fee_usd ELSE 0 END;
    v_sub := v_sub + v_line_usd;
    v_split := v_split + v_split_usd;
    v_lines := v_lines || jsonb_build_object(
      'group_buy_product_id', v_req.gbp, 'name', v_name, 'qty', v_req.qty, 'from_qty', v_line.qty, 'to_qty', v_new,
      'unit_price_usd', v_line.unit_price_usd, 'split_fee_usd', v_split_usd, 'value_usd', v_line_usd + v_split_usd);

    IF v_new = 0 THEN
      DELETE FROM storefront.order_items i WHERE i.id = v_line.id;
      DELETE FROM public.order_items oi WHERE oi.id = v_oi.id;
    ELSE
      UPDATE storefront.order_items i
         SET qty = v_new, split_fee_usd = CASE WHEN v_new % 1 <> 0 THEN i.split_fee_usd ELSE 0 END
       WHERE i.id = v_line.id;
      UPDATE public.order_items oi
         SET qty = v_new, split_fee_usd = CASE WHEN v_new % 1 <> 0 THEN oi.split_fee_usd ELSE 0 END
       WHERE oi.id = v_oi.id;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_left FROM storefront.order_items i WHERE i.order_id = v_sf;
  IF v_left = 0 THEN
    RAISE EXCEPTION 'That takes every kit off order %. Keep at least one, or cancel the order instead.', v_number
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lines';
  END IF;
  IF v_me.credit_usd > v_me.total_usd - v_sub - v_split - v_me.processor_fee_usd THEN
    RAISE EXCEPTION 'Order % used $% of account credit, more than it would cost without these kits. Take fewer kits off.', v_number, v_me.credit_usd
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- only the kits: the order's subtotal and split fees, and its total by the same amount; nothing else moves
  UPDATE storefront.orders o
     SET subtotal_usd = o.subtotal_usd - v_sub, split_fees_usd = o.split_fees_usd - v_split,
         total_usd = o.total_usd - v_sub - v_split
   WHERE o.id = v_sf;
  -- Ops' copy, as the import's mapper (src/lib/mapStorefrontOrder.ts) would write it
  UPDATE public.orders o
     SET subtotal_usd = o.subtotal_usd - v_sub, total_usd = o.total_usd - v_sub - v_split
   WHERE o.id = p_ops_order_id;
  -- this writer only lowered quantities (checked below against the bulk price credit owed): the bulk price's
  -- whole-order checks stand aside for this order alone, while its group holds exactly what this left
  PERFORM set_config('storefront.bulk_lines', 'kits-off-1:' || v_sf || ':' || storefront.bulk_lines_digest(v_lead), true);
  -- a changed total clears a standing write-off, as an import that moves the total does
  FOR v_wo IN DELETE FROM public.order_writeoffs w WHERE w.order_id = p_ops_order_id RETURNING w.id, w.amount_usd LOOP
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('order_writeoffs', v_wo.id::text, 'writeoff_auto_cleared', v_actor,
            jsonb_build_object('order_id', p_ops_order_id, 'amount_usd', v_wo.amount_usd, 'trigger', 'kits_removed'));
  END LOOP;

  -- the bulk price: refused when it would change for the group (paid orders aren't re-priced), with the reason
  FOR v_bulk IN
    SELECT x.key::bigint AS gbp, (x.value)::numeric AS was, storefront.bulk_credit_owed(v_lead, x.key::bigint) AS now_owed,
           g.bulk_min_kits, g.bulk_price_usd, p.name || COALESCE(' ' || p.mass_label, '') AS name,
           (SELECT COALESCE(sum(i.qty), 0) FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
             WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND o.status::text <> 'cancelled'
               AND i.group_buy_product_id = g.id) AS kits,
           EXISTS (SELECT 1 FROM storefront.orders o JOIN storefront.order_items i ON i.order_id = o.id
                    WHERE (o.id = v_lead OR o.adds_to_order_id = v_lead) AND o.status::text <> 'cancelled'
                      AND i.group_buy_product_id = g.id AND i.bulk_price) AS at_bulk
    FROM jsonb_each_text(v_owed) x
    JOIN public.group_buy_products g ON g.id = x.key::bigint
    JOIN public.products p ON p.id = g.product_id
  LOOP
    IF v_bulk.at_bulk AND (v_bulk.bulk_min_kits IS NULL OR v_bulk.kits < v_bulk.bulk_min_kits) THEN
      RAISE EXCEPTION 'Order % (with its add-ons) would have % of %, under the % its bulk price of $% needs, and paid kits are never priced again. Take off fewer kits.',
        v_number, trim_scale(v_bulk.kits), v_bulk.name, v_bulk.bulk_min_kits, v_bulk.bulk_price_usd
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF v_bulk.now_owed <> v_bulk.was THEN
      RAISE EXCEPTION 'Taking these kits off changes the bulk price credit order % got for %, and paid kits are never priced again. Take off kits of another line, or fewer.',
        v_number, v_bulk.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END LOOP;

  -- the storefront's commit-time checks, run now so a refusal says why (they run again at commit)
  PERFORM storefront.assert_bulk_prices(v_sf, true);
  BEGIN
    PERFORM storefront.assert_direct_ship_order(v_sf);
  EXCEPTION WHEN invalid_parameter_value OR object_not_in_prerequisite_state THEN
    GET STACKED DIAGNOSTICS v_direct = MESSAGE_TEXT;
    RAISE EXCEPTION 'Taking these kits off breaks order %''s direct ship from the vendor: % Switch the order to ship from us first (Direct ship on the order sheet), or take fewer kits off.', v_number, v_direct
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END;
  BEGIN
    PERFORM storefront.assert_ship_speed_box(v_sf, 'lines');
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'Order % paid for a faster UPS label for the box we ship, and these kits are everything in that box. Leave at least one kit we ship.', v_number
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END;

  -- what comes back: what the member paid for these kits, no more (Ops' reconciliation, with the kits off)
  SELECT -r.diff_usd INTO v_over FROM public.v_order_reconciliation r WHERE r.order_id = p_ops_order_id;
  v_value := v_sub + v_split;
  v_back := LEAST(v_value, GREATEST(COALESCE(v_over, 0), 0));

  v_result := jsonb_build_object(
    'orderNumber', v_number, 'storefrontOrderId', v_sf, 'version', v_version,
    'kitsValueUsd', v_value, 'returnedUsd', v_back, 'canCredit', v_me.auth_user_id IS NOT NULL,
    'lines', v_lines);
  IF p_dry_run THEN
    -- the preview: everything above rolls back with this
    RAISE EXCEPTION 'dry run' USING ERRCODE = 'KR001', DETAIL = v_result::text;
  END IF;

  IF p_expected_return_usd IS DISTINCT FROM v_back THEN
    RAISE EXCEPTION 'What comes back for these kits is now $% (the form showed $%). Check it again.', v_back, COALESCE(p_expected_return_usd::text, 'nothing')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_as := CASE WHEN v_back = 0 THEN 'none' ELSE p_return END;
  IF v_as IS NULL THEN
    RAISE EXCEPTION 'Say whether the $% comes back as a refund or as account credit.', v_back
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:return';
  END IF;
  IF v_as = 'credit' THEN
    IF v_me.auth_user_id IS NULL THEN
      RAISE EXCEPTION 'Order % has no p2collective.app account to hold credit. Refund it instead.', v_number
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:return';
    END IF;
    -- the member's credit, after the placement and row locks (1790107400's order)
    PERFORM pg_advisory_xact_lock(42080, hashtext(v_me.auth_user_id::text));
    PERFORM set_config('storefront.credit_writer', 'kits', true);
    INSERT INTO storefront.member_credit_entries (auth_user_id, kind, amount_usd, gb_order_id, reason, actor)
    VALUES (v_me.auth_user_id, 'given', v_back, v_sf,
            format('Kits taken off order %s by the organizers: what they cost comes back as account credit.', v_number),
            v_actor)
    RETURNING id INTO v_entry;
    PERFORM set_config('storefront.credit_writer', '', true);
  END IF;

  PERFORM set_config('storefront.kit_removal', 'remove-1', true);
  INSERT INTO storefront.order_kit_removals (order_id, ops_order_id, group_buy_id, lines, kits_value_usd, returned_usd, returned_as, credit_entry_id, reason, actor)
  VALUES (v_sf, p_ops_order_id, v_gb, v_lines, v_value, v_back, v_as, v_entry, v_reason, v_actor)
  RETURNING id INTO v_removal;
  PERFORM set_config('storefront.kit_removal', '', true);
  -- storefront.direct_group stays set: the direct-ship check runs again at commit and reads it then

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('storefront.orders', v_sf::text, 'kits_removed', v_actor,
          jsonb_build_object('orderNumber', v_number, 'removal', v_removal, 'lines', v_lines, 'kitsValueUsd', v_value,
                             'returnedUsd', v_back, 'returnedAs', v_as, 'reason', v_reason));
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  VALUES ('orders', p_ops_order_id::text, 'storefront_kits_removed', v_actor,
          jsonb_build_object('order_number', v_number, 'storefront_order_id', v_sf, 'removal', v_removal, 'lines', v_lines,
                             'kits_value_usd', v_value, 'returned_usd', v_back, 'returned_as', v_as, 'reason', v_reason));

  RETURN v_result || jsonb_build_object('removalId', v_removal, 'returnedAs', v_as);
END
$$;

COMMENT ON FUNCTION storefront.order_kits_remove(bigint, jsonb, text, text, numeric, text, text, boolean) IS
  'The one writer of kits taken off a placed p2collective.app order (1790110700): the storefront lines and Ops'' copy together, only those kits'' charge off the total, the money back as account credit or left to refund; refused with the reason under 1790110500''s locks. A dry run ends in SQLSTATE KR001 carrying the plan.';

-- ---------------------------------------------------------------------------
-- Ops' entry points (the order sheet's Remove kits dialog)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.preview_storefront_kit_removal(p_order_id bigint, p_lines jsonb, p_actor text)
RETURNS TABLE(order_number text, version text, kits_value_usd numeric, returned_usd numeric, can_credit boolean, lines jsonb, refusal text)
LANGUAGE plpgsql
AS $$
DECLARE
  v_detail text;
  v_r      jsonb;
BEGIN
  BEGIN
    PERFORM storefront.order_kits_remove(p_order_id, p_lines, NULL, NULL, NULL, NULL, p_actor, true);
    RAISE EXCEPTION 'The preview did not finish.';
  EXCEPTION
    WHEN SQLSTATE 'KR001' THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      v_r := v_detail::jsonb;
      RETURN QUERY SELECT v_r->>'orderNumber', v_r->>'version', (v_r->>'kitsValueUsd')::numeric, (v_r->>'returnedUsd')::numeric,
                          (v_r->>'canCredit')::boolean, v_r->'lines', NULL::text;
      RETURN;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_detail = MESSAGE_TEXT;
      RETURN QUERY SELECT NULL::text, NULL::text, NULL::numeric, NULL::numeric, NULL::boolean, NULL::jsonb, v_detail;
      RETURN;
  END;
END
$$;

COMMENT ON FUNCTION public.preview_storefront_kit_removal(bigint, jsonb, text) IS
  'Ops'' preview of kits taken off a p2collective.app order (1790110700): storefront.order_kits_remove run and rolled back, its plan or its refusal.';

CREATE FUNCTION public.remove_storefront_order_kits(
  p_order_id bigint, p_lines jsonb, p_return text, p_expected_version text, p_expected_return_usd numeric, p_reason text, p_actor text)
RETURNS TABLE(order_number text, kits_value_usd numeric, returned_usd numeric, returned_as text, removal_id bigint)
LANGUAGE plpgsql
AS $$
DECLARE
  v_r jsonb;
BEGIN
  v_r := storefront.order_kits_remove(p_order_id, p_lines, NULLIF(btrim(COALESCE(p_return, '')), ''), p_expected_version,
                                      p_expected_return_usd, p_reason, p_actor, false);
  RETURN QUERY SELECT v_r->>'orderNumber', (v_r->>'kitsValueUsd')::numeric, (v_r->>'returnedUsd')::numeric,
                      v_r->>'returnedAs', (v_r->>'removalId')::bigint;
END
$$;

COMMENT ON FUNCTION public.remove_storefront_order_kits(bigint, jsonb, text, text, numeric, text, text) IS
  'Ops'' order sheet: take kits off a p2collective.app order (1790110700) through storefront.order_kits_remove.';

-- ---------------------------------------------------------------------------
-- Ops' books: credit for kits taken off stays billed on the order and is revenue of the buy
-- (the live definitions of v_order_reconciliation and v_group_buy_pnl, with kit_credit_usd added)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_order_reconciliation AS
 SELECT o.id AS order_id,
    o.order_number,
    o.group_buy_id,
    o.customer_id,
    c.display_name AS customer_name,
    o.payment_rail,
    o.status AS order_status,
    o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) AS billed_usd,
    COALESCE(li.local_usd, 0::numeric) AS local_items_usd,
    fd.fee_delta_usd,
    COALESCE(ie.item_delta_usd, 0::numeric) AS item_delta_usd,
    COALESCE(cp.comp_usd, 0::numeric) AS comp_usd,
    COALESCE(cr.credits_usd, 0::numeric) AS credits_usd,
    COALESCE(wo.amount_usd, 0::numeric) AS writeoff_usd,
    COALESCE(rf.refunds_usd, 0::numeric) AS refunds_usd,
    o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) - COALESCE(cp.comp_usd, 0::numeric) - COALESCE(cr.credits_usd, 0::numeric) - COALESCE(wo.amount_usd, 0::numeric) AS due_usd,
    COALESCE(pv.verified_usd, 0::numeric) AS received_usd,
    ov.override_usd,
    COALESCE(ov.override_usd, COALESCE(pv.verified_usd, 0::numeric)) - COALESCE(rf.refunds_usd, 0::numeric) AS effective_received_usd,
    o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) - COALESCE(cp.comp_usd, 0::numeric) - COALESCE(cr.credits_usd, 0::numeric) - COALESCE(wo.amount_usd, 0::numeric) - (COALESCE(ov.override_usd, COALESCE(pv.verified_usd, 0::numeric)) - COALESCE(rf.refunds_usd, 0::numeric)) AS diff_usd,
    COALESCE(pp.pending_count, 0::bigint) AS pending_payment_count,
        CASE
            WHEN COALESCE(pv.verified_usd, 0::numeric) = 0::numeric AND ov.override_usd IS NULL AND (o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) - COALESCE(cp.comp_usd, 0::numeric) - COALESCE(cr.credits_usd, 0::numeric) - COALESCE(wo.amount_usd, 0::numeric)) > gb.reconcile_tolerance_usd THEN 'awaiting'::text
            WHEN abs(o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) - COALESCE(cp.comp_usd, 0::numeric) - COALESCE(cr.credits_usd, 0::numeric) - COALESCE(wo.amount_usd, 0::numeric) - (COALESCE(ov.override_usd, COALESCE(pv.verified_usd, 0::numeric)) - COALESCE(rf.refunds_usd, 0::numeric))) <= gb.reconcile_tolerance_usd THEN 'matched'::text
            WHEN (o.total_usd + COALESCE(li.local_usd, 0::numeric) + fd.fee_delta_usd + COALESCE(ie.item_delta_usd, 0::numeric) + COALESCE(kc.kit_credit_usd, 0::numeric) - COALESCE(cp.comp_usd, 0::numeric) - COALESCE(cr.credits_usd, 0::numeric) - COALESCE(wo.amount_usd, 0::numeric)) > (COALESCE(ov.override_usd, COALESCE(pv.verified_usd, 0::numeric)) - COALESCE(rf.refunds_usd, 0::numeric)) THEN 'short'::text
            ELSE 'over'::text
        END AS recon_status,
    COALESCE(kc.kit_credit_usd, 0::numeric) AS kit_credit_usd
   FROM orders o
     CROSS JOIN LATERAL ( SELECT COALESCE(o.admin_fee_override_usd, o.admin_fee_usd) - o.admin_fee_usd + (COALESCE(o.shipping_fee_override_usd, o.shipping_fee_usd) - o.shipping_fee_usd) + (COALESCE(o.shipping_insurance_override_usd, o.shipping_insurance_usd) - o.shipping_insurance_usd) + (COALESCE(o.tip_override_usd, o.tip_usd) - o.tip_usd) AS fee_delta_usd) fd
     JOIN group_buys gb ON gb.id = o.group_buy_id
     JOIN customers c ON c.id = o.customer_id
     LEFT JOIN ( SELECT payments.order_id,
            sum(payments.amount_usd) AS verified_usd
           FROM payments
          WHERE payments.status = 'verified'::payment_status
          GROUP BY payments.order_id) pv ON pv.order_id = o.id
     LEFT JOIN ( SELECT payments.order_id,
            count(*) AS pending_count
           FROM payments
          WHERE payments.status = 'pending'::payment_status
          GROUP BY payments.order_id) pp ON pp.order_id = o.id
     LEFT JOIN LATERAL ( SELECT po.amount_usd AS override_usd
           FROM payment_overrides po
          WHERE po.order_id = o.id
          ORDER BY po.created_at DESC
         LIMIT 1) ov ON true
     LEFT JOIN ( SELECT oi.order_id,
            sum(LEAST(oi.comp_qty,
                CASE
                    WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty)
                    ELSE 0::numeric
                END) * oi.unit_price_usd) AS comp_usd
           FROM order_items oi
          WHERE oi.comp_qty > 0::numeric
          GROUP BY oi.order_id) cp ON cp.order_id = o.id
     LEFT JOIN ( SELECT order_credits.order_id,
            sum(order_credits.amount_usd) AS credits_usd
           FROM order_credits
          GROUP BY order_credits.order_id) cr ON cr.order_id = o.id
     LEFT JOIN ( SELECT order_refunds.order_id,
            sum(order_refunds.amount_usd) AS refunds_usd
           FROM order_refunds
          GROUP BY order_refunds.order_id) rf ON rf.order_id = o.id
     LEFT JOIN ( SELECT oi.order_id,
            sum(
                CASE
                    WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty)
                    ELSE 0::numeric
                END * oi.unit_price_usd) AS local_usd
           FROM order_items oi
          WHERE oi.item_source = 'local'::text
          GROUP BY oi.order_id) li ON li.order_id = o.id
     LEFT JOIN ( SELECT oi.order_id,
            sum((
                CASE
                    WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty)
                    ELSE 0::numeric
                END - oi.qty) * oi.unit_price_usd -
                CASE
                    WHEN oi.removed_at IS NOT NULL THEN oi.split_fee_usd
                    ELSE 0::numeric
                END) AS item_delta_usd
           FROM order_items oi
          WHERE oi.item_source = 'import'::text AND (oi.qty_override IS NOT NULL OR oi.removed_at IS NOT NULL)
          GROUP BY oi.order_id) ie ON ie.order_id = o.id
     -- kits the organizers took off and gave back as account credit (1790110700): the member's money stays in the
     -- buy's wallet as their credit, so it stays billed here
     LEFT JOIN ( SELECT k.ops_order_id,
            sum(k.returned_usd) AS kit_credit_usd
           FROM storefront.order_kit_removals k
          WHERE k.returned_as = 'credit'
          GROUP BY k.ops_order_id) kc ON kc.ops_order_id = o.id
     LEFT JOIN order_writeoffs wo ON wo.order_id = o.id
  WHERE o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status]);

CREATE OR REPLACE VIEW public.v_group_buy_pnl AS
 SELECT gb.id AS group_buy_id,
    gb.name AS group_buy_name,
    COALESCE(prod.expected_revenue_usd, 0::numeric) AS product_revenue_usd,
    COALESCE(ord.order_count, 0::bigint) AS order_count,
    COALESCE(ord.admin_fees_usd, 0::numeric) AS admin_fee_revenue_usd,
    COALESCE(ord.shipping_fees_usd, 0::numeric) AS shipping_fee_revenue_usd,
    COALESCE(ord.insurance_usd, 0::numeric) AS insurance_revenue_usd,
    COALESCE(ord.tips_usd, 0::numeric) AS tip_revenue_usd,
    COALESCE(cmp.comps_usd, 0::numeric) AS comps_usd,
    COALESCE(cred.credits_usd, 0::numeric) AS credits_usd,
    COALESCE(wo.writeoffs_usd, 0::numeric) AS writeoffs_usd,
    COALESCE(adjb.adj_both_usd, 0::numeric) AS adj_both_usd,
    COALESCE(prod.expected_revenue_usd, 0::numeric) + COALESCE(ord.admin_fees_usd, 0::numeric) + COALESCE(ord.shipping_fees_usd, 0::numeric) + COALESCE(ord.insurance_usd, 0::numeric) + COALESCE(ord.tips_usd, 0::numeric) + COALESCE(spl.split_fees_usd, 0::numeric) + COALESCE(kcr.kit_credit_usd, 0::numeric) - COALESCE(cmp.comps_usd, 0::numeric) - COALESCE(cred.credits_usd, 0::numeric) - COALESCE(wo.writeoffs_usd, 0::numeric) - COALESCE(adjb.adj_both_usd, 0::numeric) - COALESCE(atc.revenue_waiver_usd, 0::numeric) - COALESCE(atc.stock_retail_usd, 0::numeric) AS total_revenue_usd,
    COALESCE(prod.product_profit_usd, 0::numeric) AS product_profit_usd,
    COALESCE(exp.expenses_usd, 0::numeric) AS expenses_usd,
    COALESCE(ship.label_costs_usd, 0::numeric) AS label_costs_usd,
    COALESCE(prod.product_profit_usd, 0::numeric) + COALESCE(ord.admin_fees_usd, 0::numeric) + COALESCE(ord.tips_usd, 0::numeric) + COALESCE(spl.split_fees_usd, 0::numeric) + COALESCE(kcr.kit_credit_usd, 0::numeric) - (COALESCE(exp.expenses_usd, 0::numeric) - COALESCE(exp.shipping_expenses_usd, 0::numeric)) - COALESCE(cmp.comps_usd, 0::numeric) - COALESCE(cred.credits_usd, 0::numeric) - COALESCE(wo.writeoffs_usd, 0::numeric) - COALESCE(adjb.adj_both_usd, 0::numeric) - COALESCE(dfr.direct_freight_usd, 0::numeric) - COALESCE(atc.at_cost_margin_usd, 0::numeric) - COALESCE(atc.stock_retail_usd, 0::numeric) - COALESCE(oth.other_stock_usd, 0::numeric) AS net_profit_usd,
    COALESCE(dfr.direct_freight_usd, 0::numeric) AS direct_freight_usd,
    COALESCE(spl.split_fees_usd, 0::numeric) AS split_fees_usd,
    COALESCE(atc.at_cost_margin_usd, 0::numeric) AS at_cost_margin_usd,
    COALESCE(atc.stock_cost_usd, 0::numeric) AS stock_cost_usd,
    COALESCE(atc.stock_retail_usd, 0::numeric) AS stock_retail_usd,
    COALESCE(exp.shipping_expenses_usd, 0::numeric) AS shipping_expenses_usd,
    COALESCE(ord.shipping_fees_usd, 0::numeric) + COALESCE(ord.insurance_usd, 0::numeric) - COALESCE(ship.label_costs_usd, 0::numeric) - COALESCE(exp.shipping_expenses_usd, 0::numeric) AS shipping_net_usd,
    COALESCE(oth.other_stock_usd, 0::numeric) AS other_stock_usd,
    COALESCE(kcr.kit_credit_usd, 0::numeric) AS kit_credit_usd
   FROM group_buys gb
     LEFT JOIN ( SELECT v_product_profit.group_buy_id,
            sum(v_product_profit.expected_revenue_usd) AS expected_revenue_usd,
            sum(v_product_profit.total_product_profit_usd) AS product_profit_usd
           FROM v_product_profit
          GROUP BY v_product_profit.group_buy_id) prod ON prod.group_buy_id = gb.id
     LEFT JOIN ( SELECT orders.group_buy_id,
            count(*) AS order_count,
            sum(COALESCE(orders.admin_fee_override_usd, orders.admin_fee_usd)) AS admin_fees_usd,
            sum(COALESCE(orders.shipping_fee_override_usd, orders.shipping_fee_usd)) AS shipping_fees_usd,
            sum(COALESCE(orders.shipping_insurance_override_usd, orders.shipping_insurance_usd)) AS insurance_usd,
            sum(COALESCE(orders.tip_override_usd, orders.tip_usd)) AS tips_usd
           FROM orders
          WHERE orders.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])
          GROUP BY orders.group_buy_id) ord ON ord.group_buy_id = gb.id
     LEFT JOIN ( SELECT expenses.group_buy_id,
            sum(expenses.total_usd) AS expenses_usd,
            sum(expenses.total_usd) FILTER (WHERE expenses.category = ANY (ARRAY['shipping'::expense_category, 'reship'::expense_category])) AS shipping_expenses_usd
           FROM expenses
          GROUP BY expenses.group_buy_id) exp ON exp.group_buy_id = gb.id
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(s.label_cost_usd) AS label_costs_usd
           FROM shipments s
             JOIN orders o ON o.id = s.order_id
          GROUP BY o.group_buy_id) ship ON ship.group_buy_id = gb.id
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(LEAST(oi.comp_qty,
                CASE
                    WHEN oi.removed_at IS NULL THEN COALESCE(oi.qty_override, oi.qty)
                    ELSE 0::numeric
                END) * oi.unit_price_usd) AS comps_usd
           FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
          WHERE (o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])) AND oi.comp_qty > 0::numeric
          GROUP BY o.group_buy_id) cmp ON cmp.group_buy_id = gb.id
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(oc.amount_usd) AS credits_usd
           FROM order_credits oc
             JOIN orders o ON o.id = oc.order_id
          WHERE o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])
          GROUP BY o.group_buy_id) cred ON cred.group_buy_id = gb.id
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(w.amount_usd) AS writeoffs_usd
           FROM order_writeoffs w
             JOIN orders o ON o.id = w.order_id
          WHERE o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])
          GROUP BY o.group_buy_id) wo ON wo.group_buy_id = gb.id
     LEFT JOIN ( SELECT gbp.group_buy_id,
            sum(a.qty * gbp.gb_price_usd) AS adj_both_usd
           FROM admin_adjustments a
             JOIN group_buy_products gbp ON gbp.id = a.group_buy_product_id
          WHERE a.beneficiary = 'both'::text AND a.pricing = 'gb'::text
          GROUP BY gbp.group_buy_id) adjb ON adjb.group_buy_id = gb.id
     LEFT JOIN ( SELECT v_direct_freight.group_buy_id,
            sum(v_direct_freight.direct_freight_usd) AS direct_freight_usd
           FROM v_direct_freight
          GROUP BY v_direct_freight.group_buy_id) dfr ON dfr.group_buy_id = gb.id
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(oi.split_fee_usd) AS split_fees_usd
           FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
          WHERE (o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status])) AND oi.removed_at IS NULL AND oi.split_fee_usd > 0::numeric
          GROUP BY o.group_buy_id) spl ON spl.group_buy_id = gb.id
     LEFT JOIN ( SELECT t.group_buy_id,
            sum(t.cust_net_waiver_usd) AS at_cost_margin_usd,
            sum(t.cust_revenue_waiver_usd) AS revenue_waiver_usd,
            sum(t.stock_cost_usd) AS stock_cost_usd,
            sum(t.stock_retail_usd) AS stock_retail_usd
           FROM ( SELECT gbp.group_buy_id,
                    COALESCE(sum(a.qty) FILTER (WHERE NOT a.stock), 0::numeric) * gbp.gb_price_usd - COALESCE(sum(COALESCE(a.expected_usd, 0::numeric)) FILTER (WHERE NOT a.stock), 0::numeric) AS cust_revenue_waiver_usd,
                        CASE
                            WHEN (pp.final_count - sum(a.qty)) > 0::numeric THEN COALESCE(sum(a.qty) FILTER (WHERE NOT a.stock), 0::numeric) * gbp.gb_price_usd - COALESCE(sum(COALESCE(a.expected_usd, 0::numeric)) FILTER (WHERE NOT a.stock), 0::numeric)
                            ELSE (pp.final_count - COALESCE(sum(a.qty) FILTER (WHERE a.stock), 0::numeric)) * gbp.gb_price_usd - COALESCE(sum(COALESCE(a.expected_usd, 0::numeric)) FILTER (WHERE NOT a.stock), 0::numeric)
                        END AS cust_net_waiver_usd,
                    COALESCE(sum(COALESCE(a.expected_usd, 0::numeric)) FILTER (WHERE a.stock), 0::numeric) AS stock_cost_usd,
                        CASE
                            WHEN (pp.final_count - sum(a.qty)) > 0::numeric THEN COALESCE(sum(a.qty) FILTER (WHERE a.stock), 0::numeric) * gbp.gb_price_usd
                            ELSE GREATEST(LEAST(pp.final_count, COALESCE(sum(a.qty) FILTER (WHERE a.stock), 0::numeric)), 0::numeric) * gbp.gb_price_usd
                        END AS stock_retail_usd
                   FROM admin_adjustments a
                     JOIN group_buy_products gbp ON gbp.id = a.group_buy_product_id
                     JOIN v_product_profit pp ON pp.group_buy_product_id = gbp.id
                  WHERE a.pricing = 'cost'::text AND NOT a.preordered
                  GROUP BY gbp.group_buy_id, gbp.id, gbp.gb_price_usd, pp.final_count) t
          GROUP BY t.group_buy_id) atc ON atc.group_buy_id = gb.id
     LEFT JOIN ( SELECT a.group_buy_id,
            sum(COALESCE(a.expected_usd, 0::numeric)) AS other_stock_usd
           FROM admin_adjustments a
          WHERE a.group_buy_product_id IS NULL AND a.stock
          GROUP BY a.group_buy_id) oth ON oth.group_buy_id = gb.id
     -- kits taken off and given back as account credit (1790110700): the buy holds that money as the member's credit,
     -- so it is revenue here, and the member_credit order credit it pays for when spent is subtracted above
     LEFT JOIN ( SELECT o.group_buy_id,
            sum(k.returned_usd) AS kit_credit_usd
           FROM storefront.order_kit_removals k
             JOIN orders o ON o.id = k.ops_order_id
          WHERE k.returned_as = 'credit'
            AND (o.status <> ALL (ARRAY['cancelled'::order_status, 'refunded'::order_status]))
          GROUP BY o.group_buy_id) kcr ON kcr.group_buy_id = gb.id;

COMMENT ON VIEW public.v_group_buy_pnl IS
  'Per campaign P&L; kit_credit_usd (1790110700): kits taken off p2collective.app orders whose money stayed as the member''s account credit, counted as revenue (the member_credit order credit that spends it is in credits_usd).';

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110700_storefront_kit_removal.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110700_storefront_kit_removal.sql');
