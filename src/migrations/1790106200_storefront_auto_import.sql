-- A storefront campaign's orders import on their own.
--
-- Until now a p2collective.app campaign moved only when someone pressed
-- Import → Refresh from storefront → Import N orders: members' Paid status
-- (the storefront reads v_order_reconciliation) and their progress bars
-- (v_moq_progress) exist only once Ops holds the order. The auto-import pass
-- (src/lib/autoImport.ts, run by AutoImportProvider while Ops is open) runs
-- the SAME import as the button (src/lib/orderImport.ts) for every
-- storefront campaign with something new, and leaves to a person every row
-- the import would turn red.
--
-- public.order_import_state — one row per campaign:
--   * the import LEASE (lease_*): every import of a campaign, the button's
--     and the pass's, holds it for its whole run, so two tabs or two
--     operators never import one campaign at once (two runs side by side
--     duplicated a pending receipt: importPayments clears and re-inserts
--     pending receipts from a statement snapshot taken before its 42001
--     lock). claim_order_import() hands out a token; the run renews it
--     (renewOrderImport) and gives it back through finish_order_import().
--     A lease not renewed for 5 minutes is a dead tab's and may be taken
--     over. The run FENCES every write: it is sent only within 30 s of a
--     proven claim or renewal (renewing first), never after a renewal
--     fails — so a run that stalled past a takeover stops at its next
--     write. All five lease columns or none (CHECK).
--   * the last run that wrote anything (imported_*), button or pass;
--   * the pass's last full look (checked_at) and what it left for a person
--     (needs_you: [{order, reason}], replaced by every look);
--   * looked_at: the last time any open Ops compared the campaign with the
--     storefront (listStorefrontImportDue stamps it every few minutes), so
--     Campaign Setup can say whether anything is watching.
--
-- public.storefront_import_digests — per storefront order, the digest of
-- the source row as last imported CLEAN (written by the shared import after
-- a run, only for rows whose every result was ok). The pass imports only
-- rows whose digest moved, whose live order has no copy here, or whose
-- cancellation has not reached the copy here; a red or
-- held row records nothing, so it is looked at again next time.
--
-- public.v_storefront_import_rows — the one read of storefront orders for
-- import (listStorefrontOrders, the button's preview and the pass): the
-- columns the mapper consumes, plus source_digest (md5 of the row with its
-- items and payment claims; updated_at left out, timestamps as epochs so a
-- session's TimeZone never changes it), imported_digest and import_due
-- (the digests differ; or a live order has no copy here; or a cancelled
-- order's copy here is not cancelled or still holds money).
--
-- Owner-only, like the rest of Ops. The storefront never reads or writes
-- these; the P2 Seller Portal role has no grant on them.

CREATE TABLE IF NOT EXISTS public.order_import_state (
  group_buy_id     BIGINT PRIMARY KEY REFERENCES public.group_buys(id) ON DELETE CASCADE,
  lease_token      UUID,
  lease_holder     TEXT,
  lease_trigger    TEXT,
  lease_claimed_at TIMESTAMPTZ,
  lease_renewed_at TIMESTAMPTZ,
  imported_at      TIMESTAMPTZ,
  imported_by      TEXT,
  imported_trigger TEXT,
  import_summary   JSONB,
  checked_at       TIMESTAMPTZ,
  needs_you        JSONB NOT NULL DEFAULT '[]'::jsonb,
  looked_at        TIMESTAMPTZ,
  CONSTRAINT order_import_lease_whole CHECK (
    (lease_token IS NULL AND lease_holder IS NULL AND lease_trigger IS NULL
      AND lease_claimed_at IS NULL AND lease_renewed_at IS NULL)
    OR (lease_token IS NOT NULL AND lease_holder IS NOT NULL AND lease_trigger IS NOT NULL
      AND lease_claimed_at IS NOT NULL AND lease_renewed_at IS NOT NULL)),
  CONSTRAINT order_import_needs_you_list CHECK (jsonb_typeof(needs_you) = 'array')
);

CREATE TABLE IF NOT EXISTS public.storefront_import_digests (
  storefront_order_id BIGINT PRIMARY KEY REFERENCES storefront.orders(id) ON DELETE CASCADE,
  group_buy_id        BIGINT NOT NULL REFERENCES public.group_buys(id) ON DELETE CASCADE,
  digest              TEXT NOT NULL CHECK (digest ~ '^[0-9a-f]{32}$'),
  recorded_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE VIEW public.v_storefront_import_rows AS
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
                                WHERE lp.order_id = lo.id AND lp.status <> 'rejected'))))) AS import_due
FROM (
  SELECT x.*,
         md5(((to_jsonb(x) - 'updated_at' - 'placed_at' - 'cancelled_at')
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
               -- EVERY claim, with its state; the mapper decides:
               --   pending  — the storefront could not reach/index it yet: evidence to verify here
               --   verified — confirmed transfer to our wallet covering the total
               --   mismatch — confirmed transfer to our wallet, amount differs: real money,
               --              recon must see the shortfall/overpayment
               --   rejected — failed on-chain, paid someone else's wallet, or never found
               --              in a week: NOT a payment — never imported, and a local
               --              payment imported while it was still pending is rejected too
           ), '[]'::json) AS payments
    FROM storefront.orders o
  ) x
) r
LEFT JOIN public.storefront_import_digests d ON d.storefront_order_id = r.id;

-- claim_order_import(campaign, holder, trigger): the campaign's import lease.
-- Free, or last renewed 5+ minutes ago (a closed or frozen tab) → a fresh
-- token, returned with the holder. Held → NO token, with who holds it, what
-- started it and since when, so the caller can say so. The campaign's state
-- row is created on first use and read FOR UPDATE, so two claimers queue
-- and the second sees the first's token.
CREATE OR REPLACE FUNCTION public.claim_order_import(p_group_buy_id BIGINT, p_holder TEXT, p_trigger TEXT)
RETURNS TABLE (o_token UUID, o_holder TEXT, o_trigger TEXT, o_claimed_at TIMESTAMPTZ, o_renewed_at TIMESTAMPTZ)
LANGUAGE plpgsql AS $fn$
DECLARE
  s public.order_import_state%ROWTYPE;
  v_holder  TEXT := NULLIF(btrim(p_holder), '');
  v_trigger TEXT := NULLIF(btrim(p_trigger), '');
BEGIN
  IF p_group_buy_id IS NULL OR v_holder IS NULL OR v_trigger IS NULL THEN
    RAISE EXCEPTION 'An import needs its campaign, who runs it and what started it.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO public.order_import_state (group_buy_id) VALUES (p_group_buy_id)
  ON CONFLICT (group_buy_id) DO NOTHING;
  SELECT * INTO s FROM public.order_import_state WHERE group_buy_id = p_group_buy_id FOR UPDATE;
  IF s.lease_token IS NOT NULL AND s.lease_renewed_at > clock_timestamp() - interval '5 minutes' THEN
    RETURN QUERY SELECT NULL::uuid, s.lease_holder, s.lease_trigger, s.lease_claimed_at, s.lease_renewed_at;
    RETURN;
  END IF;
  RETURN QUERY
  UPDATE public.order_import_state st
  SET lease_token = gen_random_uuid(), lease_holder = left(v_holder, 200), lease_trigger = left(v_trigger, 100),
      lease_claimed_at = clock_timestamp(), lease_renewed_at = clock_timestamp()
  WHERE st.group_buy_id = p_group_buy_id
  RETURNING st.lease_token, st.lease_holder, st.lease_trigger, st.lease_claimed_at, st.lease_renewed_at;
END
$fn$;

-- finish_order_import(...): give the lease back and say what the run did.
-- Only the lease's own token finishes it (a run that lost its lease to a
-- takeover writes nothing: the run that holds it now reports for itself).
--   p_imported — the run wrote something: stamps imported_at/_by/_trigger
--                and the summary (counts, never a member's details);
--   p_checked  — the pass looked at every row due: stamps checked_at and
--                REPLACES needs_you with this look's list;
--   p_audit    — one audit row for the run, on the campaign, when it wrote
--                something (each write already has its own rows).
-- Returns true when this token held the lease.
CREATE OR REPLACE FUNCTION public.finish_order_import(
  p_group_buy_id BIGINT, p_token UUID, p_actor TEXT, p_trigger TEXT,
  p_imported BOOLEAN, p_summary JSONB, p_checked BOOLEAN, p_needs_you JSONB, p_audit BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql AS $fn$
DECLARE
  v_needs JSONB := CASE WHEN jsonb_typeof(p_needs_you) = 'array' THEN p_needs_you ELSE '[]'::jsonb END;
  v_found BOOLEAN;
BEGIN
  IF p_group_buy_id IS NULL OR p_token IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.order_import_state st SET
    lease_token = NULL, lease_holder = NULL, lease_trigger = NULL, lease_claimed_at = NULL, lease_renewed_at = NULL,
    imported_at      = CASE WHEN p_imported THEN clock_timestamp() ELSE st.imported_at END,
    imported_by      = CASE WHEN p_imported THEN left(NULLIF(btrim(p_actor), ''), 200) ELSE st.imported_by END,
    imported_trigger = CASE WHEN p_imported THEN left(NULLIF(btrim(p_trigger), ''), 100) ELSE st.imported_trigger END,
    import_summary   = CASE WHEN p_imported THEN p_summary ELSE st.import_summary END,
    checked_at       = CASE WHEN p_checked THEN clock_timestamp() ELSE st.checked_at END,
    needs_you        = CASE WHEN p_checked THEN v_needs ELSE st.needs_you END
  WHERE st.group_buy_id = p_group_buy_id AND st.lease_token = p_token;
  v_found := FOUND;
  IF v_found AND p_audit AND p_imported AND NULLIF(btrim(p_actor), '') IS NOT NULL THEN
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('group_buys', p_group_buy_id::text, 'storefront_auto_import_run', btrim(p_actor),
            jsonb_build_object('trigger', p_trigger, 'summary', p_summary,
                               'needs_you', CASE WHEN p_checked THEN v_needs ELSE NULL END));
  END IF;
  RETURN v_found;
END
$fn$;

-- record_storefront_import_digests(campaign, rows): after a run, the digest
-- of every storefront row whose results were all ok ([{id, digest}]). Only
-- an order of THAT campaign is recorded; returns how many. One call (a
-- function, so UI Bakery's action layer sees one row back, not a
-- multi-row insert).
CREATE OR REPLACE FUNCTION public.record_storefront_import_digests(p_group_buy_id BIGINT, p_rows JSONB)
RETURNS INTEGER
LANGUAGE plpgsql AS $fn$
DECLARE
  n INTEGER;
BEGIN
  IF p_group_buy_id IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RETURN 0;
  END IF;
  INSERT INTO public.storefront_import_digests (storefront_order_id, group_buy_id, digest, recorded_at)
  SELECT DISTINCT ON (so.id) so.id, so.group_buy_id, x.digest, clock_timestamp()
  FROM jsonb_to_recordset(p_rows) AS x(id TEXT, digest TEXT)
  JOIN storefront.orders so
    ON x.id ~ '^[0-9]+$' AND so.id = x.id::bigint AND so.group_buy_id = p_group_buy_id
  WHERE x.digest ~ '^[0-9a-f]{32}$'
  ON CONFLICT (storefront_order_id) DO UPDATE
    SET digest = EXCLUDED.digest, group_buy_id = EXCLUDED.group_buy_id, recorded_at = EXCLUDED.recorded_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

-- storefront_import_due(): the pass's look, every few minutes from every
-- open Ops. Every campaign set up on the storefront, its order count and
-- how many are due; stamps looked_at on each (a function, so the stamp is
-- one call and UI Bakery's action layer sees only the rows it returns).
-- A campaign with NOTHING due has every row imported clean, so nothing
-- waits for a person: its look is complete (checked_at) and its "needs
-- you" list is emptied — a row held earlier and since imported from the
-- Import page must not stay listed. A campaign with rows due keeps its
-- list until the pass's next full look replaces it.
CREATE OR REPLACE FUNCTION public.storefront_import_due()
RETURNS TABLE (o_group_buy_id BIGINT, o_orders BIGINT, o_due BIGINT)
LANGUAGE plpgsql AS $fn$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT cs.group_buy_id,
           count(v.id) AS orders,
           count(v.id) FILTER (WHERE v.import_due) AS due
    FROM storefront.campaign_settings cs
    LEFT JOIN public.v_storefront_import_rows v ON v.group_buy_id = cs.group_buy_id
    GROUP BY cs.group_buy_id
  ), looked AS (
    INSERT INTO public.order_import_state AS st (group_buy_id, looked_at, checked_at, needs_you)
    SELECT due.group_buy_id, clock_timestamp(),
           CASE WHEN due.due = 0 THEN clock_timestamp() END, '[]'::jsonb
    FROM due
    ON CONFLICT (group_buy_id) DO UPDATE SET
      looked_at  = EXCLUDED.looked_at,
      checked_at = COALESCE(EXCLUDED.checked_at, st.checked_at),
      needs_you  = CASE WHEN EXCLUDED.checked_at IS NOT NULL THEN '[]'::jsonb ELSE st.needs_you END
    RETURNING st.group_buy_id
  )
  SELECT due.group_buy_id, due.orders, due.due
  FROM due
  LEFT JOIN looked ON looked.group_buy_id = due.group_buy_id
  ORDER BY due.group_buy_id;
END
$fn$;

-- cancel_storefront_order_unless_money(campaign, order number): the
-- auto-import pass's cancellation of a storefront order the storefront
-- cancelled. The check and the cancel are ONE call: the order's 42001 lock
-- (every payment writer takes it) is its own statement, then the payments
-- are read on a fresh snapshot, so a payment added or verified a moment
-- earlier is always seen. Outcomes: absent (no storefront copy here),
-- held (the copy holds a payment that is not rejected — cancelling would
-- take that money out of reconciliation, so a person decides; nothing is
-- written), held_cancelled (already cancelled here, yet it holds such a
-- payment — e.g. a stale import attached it after the cancel: that money is
-- outside reconciliation, a person decides), unchanged (already cancelled,
-- no money), cancelled. The Import button keeps syncOrderStatus.
CREATE OR REPLACE FUNCTION public.cancel_storefront_order_unless_money(p_group_buy_id BIGINT, p_order_number TEXT)
RETURNS TABLE (o_outcome TEXT, o_payments BIGINT, o_statuses TEXT)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_id     BIGINT;
  v_status TEXT;
  v_n      BIGINT;
  v_st     TEXT;
BEGIN
  SELECT o.id INTO v_id
  FROM public.orders o
  WHERE o.order_number = btrim(p_order_number) AND o.group_buy_id = p_group_buy_id
    AND COALESCE(o.raw_import->>'source', '') = 'storefront';
  IF v_id IS NULL THEN
    RETURN QUERY SELECT 'absent'::text, 0::bigint, NULL::text;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(42001, v_id::int);
  SELECT o.status::text INTO v_status FROM public.orders o WHERE o.id = v_id FOR UPDATE;
  SELECT count(*), string_agg(DISTINCT p.status::text, ', ') INTO v_n, v_st
  FROM public.payments p
  WHERE p.order_id = v_id AND p.status <> 'rejected';
  IF v_n > 0 THEN
    RETURN QUERY SELECT CASE WHEN v_status = 'cancelled' THEN 'held_cancelled' ELSE 'held' END, v_n, v_st;
    RETURN;
  END IF;
  IF v_status = 'cancelled' THEN
    RETURN QUERY SELECT 'unchanged'::text, 0::bigint, NULL::text;
    RETURN;
  END IF;
  UPDATE public.orders SET status = 'cancelled' WHERE id = v_id;
  RETURN QUERY SELECT 'cancelled'::text, 0::bigint, NULL::text;
END
$fn$;

-- Owner-only, like every Ops function: no role but the owner executes these
-- (the P2 Seller Portal role gets nothing new).
REVOKE ALL ON FUNCTION public.claim_order_import(BIGINT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_order_import(BIGINT, UUID, TEXT, TEXT, BOOLEAN, JSONB, BOOLEAN, JSONB, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_storefront_import_digests(BIGINT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.storefront_import_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_storefront_order_unless_money(BIGINT, TEXT) FROM PUBLIC;
