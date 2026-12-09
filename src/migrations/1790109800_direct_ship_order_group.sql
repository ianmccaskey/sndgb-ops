-- 1790109800: direct ship counts a member's whole order to one address (all
-- its payments), and a placed order can be switched to direct ship afterwards:
-- by the member on p2collective.app, or by the organizers from Ops.
--
-- Ian, 2026-12-09 (after 1790109700): "I need to allow customers to go back and
-- set their orders as direct ship if it qualifies. I also need to be able to set
-- an order direct ship myself", then "I want to make sure the direct ship
-- option becomes available if multiple orders were made that put the total over
-- 50". On Elora & More 2.0 every member with several orders to one address has
-- them as ONE order paid in parts (1790109200: a lead and the additions naming
-- it in adds_to_order_id), e.g. 2026-E2-041 (41 kits) + 2026-E2-089 (9 kits).
-- He did not answer the four follow-up questions; these are the defaults taken,
-- each the safe one:
--   * a switch never re-prices an order: paid parts keep what they paid
--     (direct ship carries no surcharge; it only routes);
--   * a part that paid for a faster UPS label (1790107100) never ends with
--     nothing in our box: such a switch is refused, with the reason;
--   * members switch TO direct ship only; the organizers switch either way;
--   * the organizers' switch is held to the same size as the members'.
--
-- 1) THE ORDER GROUP. storefront.order_direct_ship_lines(order) lists every
--    line of the order's group: its lead (COALESCE(adds_to_order_id, id)) and
--    every live (not cancelled) part naming it, each line with whether the
--    vendor ships it direct (the "Vendor ships direct" tick of 1790109700, never
--    a COA report) and goes_direct: the flag it takes when the group ships
--    direct. A whole-order campaign (direct_ship_over_kits N) counts each
--    vendor's ticked kits across the GROUP: its lines go direct once that is
--    more than N. A per-product campaign (direct_ship_line_over_kits N) counts
--    each product across the group: a ticked line goes direct once its product
--    is more than N. Neither size: any ticked line. An order on its own is its
--    own group, so nothing changes for one.
--
-- 2) storefront.assert_direct_ship_order judges the group (same signature,
--    same 42060 key first, same triggers): whole order, a line goes direct only
--    when its vendor ships it direct and is over the size across the group, and
--    each vendor's direct-ship lines go together across every part, all direct
--    or all from us; per line, a direct line must be ticked and its product over
--    the size across the group. So a new payment of an order ships each
--    vendor's kits the way that vendor's lines already go (a vendor new to the
--    order goes the way the order does), and p2collective.app prices it that
--    way (lib/pricing.ts followGroup, given the other parts' lines). A payment
--    whose kits take ANOTHER vendor over the size can't rewrite the earlier
--    payments (Codex, round 1): that vendor's lines stay from us until the
--    switch sends them too. The storefront's form still offers one choice for
--    every vendor over the size. A cancel is still not judged (1790107700).
--    Rollback floor (Codex round 2): a direct line in an order of several
--    payments is accepted only from a transaction that set
--    storefront.direct_group = 'group-1' (p2collective.app's loadFreshInputs,
--    and the switch below): an older storefront build prices a payment on its
--    own and fails here instead of sending a vendor new to the order direct
--    while the rest ships from us.
--
-- 3) THE SWITCH. storefront.order_direct_ship_set(order, direct, member,
--    actor, reason) is the one writer of a placed order's direct choice after
--    placement. The member path (member = the storefront session's
--    auth_user_id, never the request) switches TO direct only, while the buy is
--    open, on their own order; public.set_storefront_direct_ship(Ops order,
--    direct, actor, reason) is Ops' path (either way, any buy status). Both:
--      * every live part has a payment in (paid or payment_submitted): an
--        unpaid order is still re-priced by the member's own order form, and a
--        switch here never re-prices;
--      * no part is in a box here (draft or sent, not cancelled), no line has a
--        direct-ship transfer or was marked vendor-shipped;
--      * switching on, some line must go direct (the size, across the group),
--        and a part with a faster UPS label must keep a line in our box;
--      * refused while the buy's import lease is held (a run that read the old
--        lines would write them back over Ops' copy: 1790109300's reason).
--    Locks, as correct_storefront_ship_to (1790109300) takes them: 42001 on
--    each part's Ops order ascending (box writers serialize there), then the
--    campaign key 42010 (placements and edits), then the group re-read and
--    refused if it changed, then the storefront orders FOR UPDATE, then Ops'
--    orders FOR UPDATE, then the import lease row FOR SHARE. It writes
--    storefront.order_items.direct_ship for every line of the group and the
--    same flag on Ops' copy (public.order_items, direct_ship_source 'upstream'
--    so the import keeps them in step, a vendor-shipped stamp cleared when a
--    line becomes direct), so Fulfillment moves the order to the Direct ship
--    tab the moment this commits. Money, shipping, speed and status are never
--    written. Audited per part ('direct_ship_switched', who, which way, the
--    group) without names or addresses.
--
-- 4) storefront.order_direct_ship_state(order, member) answers, for the order
--    page and Ops' order sheet, the group, whether it ships direct, the size
--    and the kits it has, and why each way is refused (NULL = allowed):
--    order_direct_ship_blocked, the same sentence the switch raises.

-- ---------------------------------------------------------------------------
-- 1) The group's lines
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_direct_ship_lines(p_order_id bigint)
RETURNS TABLE (
  item_id bigint,
  order_id bigint,
  order_number text,
  group_buy_product_id bigint,
  vendor text,
  name text,
  qty numeric,
  digital boolean,
  direct_line boolean,
  direct_ship boolean,
  goes_direct boolean,
  vendor_kits numeric,
  product_kits numeric)
LANGUAGE sql STABLE
AS $$
  WITH me AS (
    SELECT o.id, COALESCE(o.adds_to_order_id, o.id) AS lead, o.group_buy_id
    FROM storefront.orders o WHERE o.id = p_order_id
  ), grp AS (
    SELECT o.id, o.order_number
    FROM storefront.orders o, me
    WHERE (o.id = me.lead OR o.adds_to_order_id = me.lead) AND o.status <> 'cancelled'
  ), gb AS (
    SELECT g.direct_ship_over_kits AS over_kits, g.direct_ship_line_over_kits AS line_over
    FROM public.group_buys g, me WHERE g.id = me.group_buy_id
  ), line AS (
    SELECT i.id AS item_id, i.order_id, grp.order_number, i.group_buy_product_id, gbp.vendor_id, v.code AS vendor,
           concat_ws(' ', p.name, p.mass_label) AS name, i.qty, COALESCE(p.digital, false) AS digital,
           -- the vendor ships it direct: ticked, and not a COA report (1790109700)
           (COALESCE(gbp.vendor_ships_direct, false) AND NOT COALESCE(p.digital, false)) AS direct_line,
           i.direct_ship
    FROM grp
    JOIN storefront.order_items i ON i.order_id = grp.id
    JOIN public.group_buy_products gbp ON gbp.id = i.group_buy_product_id
    JOIN public.products p ON p.id = gbp.product_id
    JOIN public.vendors v ON v.id = gbp.vendor_id
  ), per_vendor AS (
    SELECT l.vendor_id, COALESCE(SUM(l.qty) FILTER (WHERE l.direct_line), 0) AS kits FROM line l GROUP BY l.vendor_id
  ), per_product AS (
    SELECT l.group_buy_product_id, SUM(l.qty) AS kits FROM line l GROUP BY l.group_buy_product_id
  )
  SELECT l.item_id, l.order_id, l.order_number, l.group_buy_product_id, l.vendor, l.name, l.qty, l.digital, l.direct_line, l.direct_ship,
         l.direct_line AND CASE
           WHEN gb.over_kits IS NOT NULL THEN pv.kits > gb.over_kits
           WHEN gb.line_over IS NOT NULL THEN pp.kits > gb.line_over
           ELSE true
         END AS goes_direct,
         pv.kits AS vendor_kits, pp.kits AS product_kits
  FROM line l
  CROSS JOIN gb
  JOIN per_vendor pv ON pv.vendor_id = l.vendor_id
  JOIN per_product pp ON pp.group_buy_product_id = l.group_buy_product_id
$$;
COMMENT ON FUNCTION storefront.order_direct_ship_lines(bigint) IS
  'Every line of the order''s group (its lead and live parts, 1790109200) with whether the vendor ships it direct and the flag it takes when the group ships direct, counted across the group (1790109800).';

-- ---------------------------------------------------------------------------
-- 2) The rule for every writer, across the group
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.assert_direct_ship_order(p_order_id bigint) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_over integer;
  v_line_over integer;
  v_status text;
  v_number text;
  v_orders text;
  v_direct boolean;
  v_mismatch boolean;
  v_short_vendor text;
  v_short_kits numeric;
  v_not_offered text;
  v_short_line text;
  v_short_line_kits numeric;
  v_parts integer;
BEGIN
  -- the key first: every read below is a new statement after it
  PERFORM pg_advisory_xact_lock(hashtextextended('ship_box_orders', 42060));
  SELECT gb.direct_ship_over_kits, gb.direct_ship_line_over_kits, o.status::text, o.order_number
    INTO v_over, v_line_over, v_status, v_number
  FROM storefront.orders o JOIN public.group_buys gb ON gb.id = o.group_buy_id
  WHERE o.id = p_order_id;
  -- no order (deleted with its lines), or a cancelled order
  IF NOT FOUND OR v_status = 'cancelled' THEN
    RETURN;
  END IF;
  SELECT COALESCE(bool_or(l.direct_ship), false),
         -- whole order: a line the vendor doesn't ship direct never goes direct, and each vendor's direct-ship
         -- lines go together across the group, all direct or all from us (a payment added to an order that
         -- ships one vendor direct follows that vendor's lines, and can't rewrite another vendor's that its kits
         -- take over the size: the switch sends those too)
         COALESCE(bool_or(l.direct_ship AND NOT l.direct_line), false)
           OR EXISTS (SELECT 1 FROM storefront.order_direct_ship_lines(p_order_id) x
                       WHERE x.direct_line
                       GROUP BY x.vendor
                      HAVING bool_or(x.direct_ship) AND bool_or(NOT x.direct_ship)),
         (array_agg(l.vendor ORDER BY l.vendor_kits) FILTER (WHERE l.direct_ship AND l.direct_line AND NOT l.goes_direct))[1],
         (array_agg(l.vendor_kits ORDER BY l.vendor_kits) FILTER (WHERE l.direct_ship AND l.direct_line AND NOT l.goes_direct))[1],
         -- per line: a line sent direct that the vendor doesn't ship direct
         (array_agg(l.name ORDER BY l.name) FILTER (WHERE l.direct_ship AND NOT l.direct_line))[1],
         -- per line with a product size: a direct line whose product is at the size or under across the group
         (array_agg(l.name ORDER BY l.product_kits, l.name) FILTER (WHERE l.direct_ship AND l.direct_line AND NOT l.goes_direct))[1],
         (array_agg(l.product_kits ORDER BY l.product_kits, l.name) FILTER (WHERE l.direct_ship AND l.direct_line AND NOT l.goes_direct))[1],
         string_agg(DISTINCT l.order_number, ', '),
         count(DISTINCT l.order_id)
    INTO v_direct, v_mismatch, v_short_vendor, v_short_kits, v_not_offered, v_short_line, v_short_line_kits, v_orders, v_parts
  FROM storefront.order_direct_ship_lines(p_order_id) l;
  IF NOT v_direct THEN
    RETURN;
  END IF;
  -- Rollback floor: a direct line in an order of several payments is written only by a writer that chooses for
  -- all of them (p2collective.app's loadFreshInputs, and order_direct_ship_set, mark the transaction). An older
  -- storefront build prices a payment on its own and could send a vendor direct while the rest ships from us
  -- (Codex round 2): it fails here instead. A later change an older build can't honour bumps the value in both places.
  IF v_parts > 1 AND current_setting('storefront.direct_group', true) IS DISTINCT FROM 'group-1' THEN
    RAISE EXCEPTION 'Order % is one payment of a bigger order (%), whose direct ship is chosen for all of it. Reload the page and try again.',
      v_number, v_orders
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:directShip';
  END IF;
  IF v_over IS NULL THEN
    -- direct ship chosen line by line
    IF v_not_offered IS NOT NULL THEN
      RAISE EXCEPTION '%: the vendor doesn''t ship this line direct on this group buy, so order % ships it from us.',
        v_not_offered, v_number
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
    END IF;
    IF v_short_line IS NOT NULL THEN
      RAISE EXCEPTION 'Direct ship from the vendor is for more than % kits of one product on this group buy, and order % (with every payment of it: %) has % of %. It ships from us instead.',
        v_line_over, v_number, v_orders, trim_scale(v_short_line_kits), v_short_line
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
    END IF;
    RETURN;
  END IF;
  IF v_short_vendor IS NOT NULL THEN
    RAISE EXCEPTION 'Direct ship from the vendor is for more than % kits from one vendor on this group buy (COA reports and lines it doesn''t ship direct don''t count), and order % (with every payment of it: %) has % from %. It ships from us instead.',
      v_over, v_number, v_orders, trim_scale(v_short_kits), v_short_vendor
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
  IF v_mismatch THEN
    RAISE EXCEPTION 'On this group buy direct ship is one choice for the whole order, every payment of it (%): a vendor''s direct-ship lines over the size go direct together, and nothing else does. Order % mixes the two.',
      v_orders, v_number
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:directShip';
  END IF;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3) Why a switch is refused now (NULL: it isn't)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_direct_ship_blocked(p_order_id bigint, p_direct boolean, p_member uuid)
RETURNS text
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
  v_number   text;
  v_status   text;
  v_gb       bigint;
  v_gb_stat  text;
  v_over     integer;
  v_line_over integer;
  v_orders   text;
  v_parts    integer;
  v_foreign  boolean;
  v_unpaid   text;
  v_boxed    text;
  v_sent     text;
  v_any      boolean;
  v_offered  boolean;
  v_best_vendor text;
  v_best_kits numeric;
  v_best_line text;
  v_stranded text;
  v_speed    text;
BEGIN
  SELECT o.order_number, o.status::text, o.group_buy_id, g.status::text, g.direct_ship_over_kits, g.direct_ship_line_over_kits
    INTO v_number, v_status, v_gb, v_gb_stat, v_over, v_line_over
  FROM storefront.orders o JOIN public.group_buys g ON g.id = o.group_buy_id
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RETURN 'That order was not found.';
  END IF;
  IF v_status = 'cancelled' THEN
    RETURN format('Order %s is cancelled, so it ships nowhere.', v_number);
  END IF;

  -- the group: the order's lead and its live parts
  SELECT string_agg(o.order_number, ', ' ORDER BY o.placed_at, o.id), count(*),
         bool_or(p_member IS NOT NULL AND o.auth_user_id IS DISTINCT FROM p_member),
         (array_agg(o.order_number ORDER BY o.placed_at, o.id) FILTER (WHERE o.status::text = 'unpaid'))[1]
    INTO v_orders, v_parts, v_foreign, v_unpaid
  FROM storefront.orders o
  WHERE o.status <> 'cancelled'
    AND (o.id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id)
         OR o.adds_to_order_id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id));
  IF v_foreign THEN
    RETURN 'That order was not found.';
  END IF;
  IF p_member IS NOT NULL AND NOT p_direct THEN
    RETURN 'Only the organizers can move an order back to shipping from us. Ask them if you need it.';
  END IF;
  IF p_member IS NOT NULL AND v_gb_stat <> 'open' THEN
    RETURN 'This group buy is closed, so its orders can''t switch to direct ship any more. Ask the organizers.';
  END IF;
  IF v_unpaid IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('Order %s isn''t paid yet. Change it from its own page ("Change quantities"), or pay it first and switch then.', v_unpaid)
      ELSE format('Order %s has no payment in yet, and a switch here never re-prices an order: the member changes it on their order form.', v_unpaid)
    END;
  END IF;

  -- what Ops has done with the parts: a box (draft or sent) here, a direct line's transfer, a vendor-shipped line
  SELECT (array_agg(so.order_number ORDER BY so.order_number) FILTER (WHERE EXISTS (
            SELECT 1 FROM public.shipment_orders sor JOIN public.shipments s ON s.id = sor.shipment_id
            WHERE sor.order_id = po.id AND s.cancelled_at IS NULL)))[1],
         (array_agg(so.order_number ORDER BY so.order_number) FILTER (WHERE EXISTS (
            SELECT 1 FROM public.order_items oi
            WHERE oi.order_id = po.id
              AND (oi.direct_fulfilled_at IS NOT NULL
                   OR EXISTS (SELECT 1 FROM public.transfers t WHERE t.direct_order_item_id = oi.id)))))[1]
    INTO v_boxed, v_sent
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.status <> 'cancelled'
    AND (so.id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id)
         OR so.adds_to_order_id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id));
  IF v_boxed IS NOT NULL THEN
    RETURN CASE WHEN p_member IS NOT NULL
      THEN format('Order %s is already being packed by the organizers, so it ships from us.', v_boxed)
      ELSE format('Order %s is in a box here already (draft or sent). Cancel or discard that box in the Ship dialog first.', v_boxed)
    END;
  END IF;
  IF v_sent IS NOT NULL THEN
    RETURN format('Part of order %s already has a direct shipment under way from the vendor, so its direct-ship choice can''t change now.', v_sent);
  END IF;

  IF p_direct THEN
    SELECT bool_or(l.goes_direct), bool_or(l.direct_line),
           (array_agg(l.vendor ORDER BY l.vendor_kits DESC) FILTER (WHERE l.direct_line))[1],
           (array_agg(l.vendor_kits ORDER BY l.vendor_kits DESC) FILTER (WHERE l.direct_line))[1],
           (array_agg(trim_scale(l.product_kits) || ' of ' || l.name ORDER BY l.product_kits DESC) FILTER (WHERE l.direct_line))[1]
      INTO v_any, v_offered, v_best_vendor, v_best_kits, v_best_line
    FROM storefront.order_direct_ship_lines(p_order_id) l;
    IF NOT COALESCE(v_offered, false) THEN
      RETURN 'Nothing on this order is a line the vendor ships direct, so it ships from us.';
    END IF;
    IF NOT COALESCE(v_any, false) THEN
      RETURN CASE WHEN v_over IS NOT NULL
        THEN format('Direct ship from the vendor is for more than %s kits from one vendor on this group buy (COA reports don''t count), and this order%s has %s from %s.',
                    v_over, CASE WHEN v_parts > 1 THEN ' (' || v_orders || ' together)' ELSE '' END, trim_scale(v_best_kits), v_best_vendor)
        ELSE format('Direct ship from the vendor is for more than %s kits of one product on this group buy, and this order%s has at most %s.',
                    v_line_over, CASE WHEN v_parts > 1 THEN ' (' || v_orders || ' together)' ELSE '' END, v_best_line)
      END;
    END IF;
    -- a part that paid for a faster UPS label keeps a line we ship (1790107100's box rule)
    SELECT o.order_number, o.ship_speed INTO v_stranded, v_speed
    FROM storefront.orders o
    WHERE o.status <> 'cancelled' AND o.ship_speed <> 'standard'
      AND o.id IN (SELECT DISTINCT l.order_id FROM storefront.order_direct_ship_lines(p_order_id) l)
      AND NOT EXISTS (SELECT 1 FROM storefront.order_direct_ship_lines(p_order_id) l
                      WHERE l.order_id = o.id AND NOT l.digital AND NOT l.goes_direct)
    ORDER BY o.placed_at, o.id
    LIMIT 1;
    IF v_stranded IS NOT NULL THEN
      RETURN CASE WHEN p_member IS NOT NULL
        THEN format('Order %s paid for %s on the box we ship, and shipping it direct would leave nothing in that box. Ask the organizers.', v_stranded,
                    CASE v_speed WHEN 'ups_next_day_air' THEN 'UPS Next Day Air' ELSE 'UPS 2nd Day Air' END)
        ELSE format('Order %s paid for %s on the box we ship, and shipping it direct would leave nothing in that box. A switch never re-prices an order: sort the faster label with the member first.', v_stranded,
                    CASE v_speed WHEN 'ups_next_day_air' THEN 'UPS Next Day Air' ELSE 'UPS 2nd Day Air' END)
      END;
    END IF;
  END IF;
  RETURN NULL;
END
$fn$;
COMMENT ON FUNCTION storefront.order_direct_ship_blocked(bigint, boolean, uuid) IS
  'Why the direct-ship choice of a p2collective.app order''s group can''t be switched now (to direct when p_direct, back otherwise; p_member = the member asking, NULL = the organizers), as one sentence; NULL when it can (1790109800).';

-- ---------------------------------------------------------------------------
-- 4) What the order page and the order sheet show
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS storefront.order_direct_ship_state(bigint, uuid);
CREATE FUNCTION storefront.order_direct_ship_state(p_order_id bigint, p_member uuid)
RETURNS TABLE (
  orders text,
  ships_direct boolean,
  offered boolean,
  qualifies boolean,
  more_direct boolean,
  over_kits integer,
  line_over_kits integer,
  direct_kits text,
  to_direct text,
  to_us text)
LANGUAGE sql STABLE
AS $$
  SELECT string_agg(DISTINCT l.order_number, ', '),
         COALESCE(bool_or(l.direct_ship), false),
         COALESCE(bool_or(l.direct_line), false),
         -- some line would go direct with the group: over the size, whatever else may hold the switch back
         COALESCE(bool_or(l.goes_direct), false),
         -- a line that would go direct still ships from us: switching to direct changes something
         COALESCE(bool_or(l.goes_direct AND NOT l.direct_ship), false),
         (SELECT g.direct_ship_over_kits FROM storefront.orders o JOIN public.group_buys g ON g.id = o.group_buy_id WHERE o.id = p_order_id),
         (SELECT g.direct_ship_line_over_kits FROM storefront.orders o JOIN public.group_buys g ON g.id = o.group_buy_id WHERE o.id = p_order_id),
         -- each vendor's ticked kits across the group, most first: "YUAN-TAI 50"
         (SELECT string_agg(v.vendor || ' ' || trim_scale(v.kits), ', ' ORDER BY v.kits DESC)
            FROM (SELECT DISTINCT x.vendor, x.vendor_kits AS kits FROM storefront.order_direct_ship_lines(p_order_id) x WHERE x.direct_line) v),
         storefront.order_direct_ship_blocked(p_order_id, true, p_member),
         storefront.order_direct_ship_blocked(p_order_id, false, p_member)
  FROM storefront.order_direct_ship_lines(p_order_id) l
$$;
COMMENT ON FUNCTION storefront.order_direct_ship_state(bigint, uuid) IS
  'The direct-ship state of a p2collective.app order''s group for the order page (p_member = the member) and Ops'' order sheet (NULL): its payments, whether it ships direct, whether any line is ticked, whether one would go direct (over the size) and whether one that would still ships from us, the sizes, each vendor''s ticked kits, and why each switch is refused (NULL = allowed) (1790109800).';

-- ---------------------------------------------------------------------------
-- 5) The switch
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION storefront.order_direct_ship_set(
  p_order_id bigint, p_direct boolean, p_member uuid, p_actor text, p_reason text)
RETURNS TABLE (switched_orders text, switched boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor   text := NULLIF(btrim(COALESCE(p_actor, '')), '');
  v_reason  text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_gb      bigint;
  v_ids     bigint[];
  v_ids2    bigint[];
  v_ops     bigint[];
  v_ops2    bigint[];
  v_op      bigint;
  v_leased  boolean;
  v_lease   text;
  v_block   text;
  v_orders  text;
  v_changed integer;
BEGIN
  IF p_direct IS NULL THEN
    RAISE EXCEPTION 'Say which way the order ships.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_member IS NULL AND v_actor IS NULL THEN
    RAISE EXCEPTION 'Sign in to Ops first: a direct-ship switch names who made it.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the reason under 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;

  SELECT o.group_buy_id INTO v_gb FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That order was not found.' USING ERRCODE = 'no_data_found';
  END IF;

  -- the group, and its parts' Ops orders, read before any lock; both are read again under the locks
  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids
  FROM storefront.orders o
  WHERE o.status <> 'cancelled'
    AND (o.id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id)
         OR o.adds_to_order_id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id));
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids, '{}'));

  -- 42001 on each part's Ops order, ascending, each its own statement (box writers and the import hold it)
  FOREACH v_op IN ARRAY COALESCE(v_ops, '{}'::bigint[]) LOOP
    PERFORM pg_advisory_xact_lock(42001, v_op::int);
  END LOOP;
  -- the campaign key the storefront places and edits under (p2collective-app lib/orders/place.ts)
  PERFORM pg_advisory_xact_lock(42010, v_gb::int);

  SELECT array_agg(o.id ORDER BY o.id) INTO v_ids2
  FROM storefront.orders o
  WHERE o.status <> 'cancelled'
    AND (o.id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id)
         OR o.adds_to_order_id = (SELECT COALESCE(m.adds_to_order_id, m.id) FROM storefront.orders m WHERE m.id = p_order_id));
  SELECT array_agg(po.id ORDER BY po.id) INTO v_ops2
  FROM storefront.orders so
  JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                       AND po.raw_import->>'storefront_order_id' = so.id::text
  WHERE so.id = ANY(COALESCE(v_ids2, '{}'));
  IF v_ids2 IS DISTINCT FROM v_ids OR v_ops2 IS DISTINCT FROM v_ops THEN
    RAISE EXCEPTION 'The order changed while it was being switched. Reload the page and try again.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'That order is cancelled, so it ships nowhere.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  PERFORM 1 FROM storefront.orders o WHERE o.id = ANY(v_ids) ORDER BY o.id FOR UPDATE OF o;
  PERFORM 1 FROM public.orders o WHERE o.id = ANY(COALESCE(v_ops, '{}')) ORDER BY o.id FOR UPDATE OF o;

  -- no import of this buy may be in flight: one that read the old lines would write them back over Ops' copy
  -- after this commits (1790109300's reason; a claim made now waits on the shared row lock and reads the new lines)
  INSERT INTO public.order_import_state (group_buy_id) VALUES (v_gb) ON CONFLICT (group_buy_id) DO NOTHING;
  SELECT st.lease_token IS NOT NULL, st.lease_holder INTO v_leased, v_lease
  FROM public.order_import_state st
  WHERE st.group_buy_id = v_gb
  FOR SHARE OF st;
  IF v_leased THEN
    RAISE EXCEPTION 'The organizers'' system is bringing this buy''s orders up to date right now. Try again in a minute.'
      USING ERRCODE = 'lock_not_available';
  END IF;

  v_block := storefront.order_direct_ship_blocked(p_order_id, p_direct, p_member);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block USING ERRCODE = CASE WHEN v_block = 'That order was not found.' THEN 'no_data_found' ELSE 'object_not_in_prerequisite_state' END;
  END IF;

  SELECT string_agg(DISTINCT l.order_number, ', ') INTO v_orders FROM storefront.order_direct_ship_lines(p_order_id) l;

  -- this writer chooses for every payment of the order (assert_direct_ship_order's rollback floor)
  PERFORM set_config('storefront.direct_group', 'group-1', true);
  -- the storefront's lines: every line of the group takes the group's choice
  WITH target AS (
    SELECT l.item_id, CASE WHEN p_direct THEN l.goes_direct ELSE false END AS want
    FROM storefront.order_direct_ship_lines(p_order_id) l
  ), upd AS (
    UPDATE storefront.order_items i SET direct_ship = t.want
    FROM target t
    WHERE i.id = t.item_id AND i.direct_ship IS DISTINCT FROM t.want
    RETURNING i.id
  )
  SELECT count(*) INTO v_changed FROM upd;
  IF v_changed = 0 THEN
    RETURN QUERY SELECT v_orders, false;
    RETURN;
  END IF;

  -- Ops' copy, as the import would write it: Fulfillment sees the choice the moment this commits
  UPDATE public.order_items oi
     SET direct_ship = si.direct_ship,
         direct_ship_source = 'upstream',
         direct_fulfilled_at = CASE WHEN si.direct_ship AND NOT oi.direct_ship THEN NULL ELSE oi.direct_fulfilled_at END,
         direct_fulfilled_transfer_id = CASE WHEN si.direct_ship IS DISTINCT FROM oi.direct_ship THEN NULL ELSE oi.direct_fulfilled_transfer_id END
    FROM storefront.order_items si
    JOIN storefront.orders so ON so.id = si.order_id
    JOIN public.orders po ON po.order_number = so.order_number AND po.group_buy_id = so.group_buy_id
                         AND po.raw_import->>'storefront_order_id' = so.id::text
   WHERE so.id = ANY(v_ids)
     AND oi.order_id = po.id
     AND oi.group_buy_product_id = si.group_buy_product_id
     AND (oi.direct_ship IS DISTINCT FROM si.direct_ship OR oi.direct_ship_source IS DISTINCT FROM 'upstream');

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
  SELECT 'storefront.orders', o.id::text, 'direct_ship_switched',
         COALESCE(v_actor, p_member::text),
         jsonb_build_object('order_number', o.order_number, 'direct', p_direct, 'orders', v_orders,
                            'by', CASE WHEN p_member IS NULL THEN 'organizer' ELSE 'member' END,
                            'reason', v_reason)
  FROM storefront.orders o WHERE o.id = ANY(v_ids);

  RETURN QUERY SELECT v_orders, true;
END
$fn$;
COMMENT ON FUNCTION storefront.order_direct_ship_set(bigint, boolean, uuid, text, text) IS
  'The one writer of a placed p2collective.app order''s direct-ship choice: the whole group (its payments) at once, on the storefront and Ops'' copy, never re-pricing; member path (p_member) to direct only while the buy is open, organizers either way (1790109800).';

-- Ops' path, by its own order id (matched as the import proves it, as correct_storefront_ship_to does)
CREATE OR REPLACE FUNCTION public.storefront_order_of(p_ops_order_id bigint)
RETURNS bigint
LANGUAGE sql STABLE
AS $$
  SELECT so.id
  FROM public.orders o
  JOIN storefront.orders so ON so.id::text = o.raw_import->>'storefront_order_id'
                           AND so.group_buy_id = o.group_buy_id AND so.order_number = o.order_number
  WHERE o.id = p_ops_order_id AND o.raw_import->>'source' = 'storefront'
$$;

CREATE OR REPLACE FUNCTION public.set_storefront_direct_ship(p_ops_order_id bigint, p_direct boolean, p_actor text, p_reason text)
RETURNS TABLE (switched_orders text, switched boolean)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_sf bigint := public.storefront_order_of(p_ops_order_id);
BEGIN
  IF v_sf IS NULL THEN
    RAISE EXCEPTION 'That order was not placed on p2collective.app, so its direct ship is set line by line on the order sheet.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN QUERY SELECT * FROM storefront.order_direct_ship_set(v_sf, p_direct, NULL, p_actor, p_reason);
END
$fn$;

REVOKE EXECUTE ON FUNCTION storefront.order_direct_ship_lines(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_direct_ship_blocked(bigint, boolean, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_direct_ship_state(bigint, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_direct_ship_set(bigint, boolean, uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.storefront_order_of(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.set_storefront_direct_ship(bigint, boolean, text, text) FROM PUBLIC;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790109800_direct_ship_order_group.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790109800_direct_ship_order_group.sql');
