-- A member shop's listing carries its own lab reports (COAs).
--
-- Ian, 2026-12-07: "I need a way for the store sellers to add a COA to their
-- products." His answers the same day:
--   * the seller gives the LINK to the lab's own report (https), no upload —
--     the same rule as the house COAs, which show only reports with an https
--     link;
--   * each report carries what a house COA shows: the lab, the batch, the
--     test date, the tested mass (mg) and the purity (%) — all required —
--     and the endotoxin screening (pass / fail) when there was one, so the
--     store sums it up exactly like a house report ("61.8 mg · 99.94% ·
--     endotoxin pass");
--   * it is live as soon as it is added, marked in the store as posted by
--     the seller, and the organizers can take one down (and put it back)
--     from P2 Collective Orders → Sellers.
--
-- storefront.listing_coas: one row per report on one listing of an
-- INDIVIDUAL shop. Live = removed_at IS NULL AND taken_down_at IS NULL.
-- A listing linked to house stock (p2_product_id) never takes one: its
-- reports are the house's own batches (shop_lock_listing refuses it).
-- store_listings.coa_report_id (1790100000, never written for a member
-- listing) is left as it is; nothing here reads or writes it.
--
-- Writers, all through the functions below (every rule is here):
--   shop_add_listing_coa / shop_remove_listing_coa   (seller_id, actor, …)
--       the shop's own core, owner-only. The P2 Seller Portal reaches them
--       through portal_add_listing_coa / portal_remove_listing_coa (member
--       shops); P2 Collective Orders calls them directly for the
--       organizer-run shops (managed_in_ops), as Shop orders does.
--   listing_coa_take_down / listing_coa_put_back      (actor, coa id, …)
--       the organizers only (P2 Collective Orders → Sellers), owner-only.
-- Readers: shop_list_listing_coas (the portal's portal_list_listing_coas,
-- with the organizer `view`), P2 Collective Orders (the table, organizers),
-- p2collective-app (live rows only: the hall's "Lab report: On file", the
-- listing page and the COA library).
--
-- Locks: the add and remove take the shop (shop_lock_seller, FOR NO KEY
-- UPDATE) and then the listing row (shop_lock_listing, FOR UPDATE) — the
-- order every listing write already takes — then the report row. Take down
-- and put back take the listing row, then the report row, and never the
-- shop (a paused shop's report can still come down). So every write to one
-- listing's reports runs one after the other, and the duplicate-link and
-- 12-report checks read under that lock. No advisory lock.
--
-- A link the organizers took down from a shop cannot be added to that shop
-- again (they put it back instead), so a takedown is not undone by
-- re-posting it.

DO $mig$
BEGIN
  IF current_user <> 'neondb_owner' THEN
    RAISE EXCEPTION '1790109500 must be applied as neondb_owner (function ownership is the security model), not %', current_user;
  END IF;
END
$mig$;

-- ── the table ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS storefront.listing_coas (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  listing_id         bigint NOT NULL REFERENCES storefront.store_listings(id),
  lab                text NOT NULL,
  report_url         text NOT NULL,
  batch_label        text NOT NULL,
  tested_at          date NOT NULL,
  mass_mg            numeric(10,3) NOT NULL,
  purity_pct         numeric(5,2) NOT NULL,
  endotoxin          text,
  added_by           text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  removed_at         timestamptz,
  removed_by         text,
  taken_down_at      timestamptz,
  taken_down_by      text,
  taken_down_reason  text,
  CONSTRAINT listing_coas_lab CHECK (lab = btrim(lab) AND char_length(lab) BETWEEN 1 AND 80),
  CONSTRAINT listing_coas_report_url CHECK (
    char_length(report_url) <= 1000
    AND report_url ~ '^https://[^[:space:]/?#@]+[.][^[:space:]/?#@]+([/?#][^[:space:]]*)?$'),
  CONSTRAINT listing_coas_batch CHECK (batch_label = btrim(batch_label) AND char_length(batch_label) BETWEEN 1 AND 60),
  CONSTRAINT listing_coas_tested_at CHECK (tested_at >= DATE '2015-01-01'),
  CONSTRAINT listing_coas_mass CHECK (mass_mg > 0 AND mass_mg < 100000),
  CONSTRAINT listing_coas_purity CHECK (purity_pct > 0 AND purity_pct <= 100),
  CONSTRAINT listing_coas_endotoxin CHECK (endotoxin IS NULL OR endotoxin IN ('pass', 'fail')),
  CONSTRAINT listing_coas_added_by CHECK (btrim(added_by) <> ''),
  CONSTRAINT listing_coas_removed CHECK (
    (removed_at IS NULL AND removed_by IS NULL)
    OR (removed_at IS NOT NULL AND removed_by IS NOT NULL AND btrim(removed_by) <> '')),
  CONSTRAINT listing_coas_taken_down CHECK (
    (taken_down_at IS NULL AND taken_down_by IS NULL AND taken_down_reason IS NULL)
    OR (taken_down_at IS NOT NULL AND taken_down_by IS NOT NULL AND btrim(taken_down_by) <> ''
        AND taken_down_reason IS NOT NULL AND char_length(btrim(taken_down_reason)) BETWEEN 1 AND 500))
);

COMMENT ON TABLE storefront.listing_coas IS
  'Lab reports (COAs) a member shop posted on its own listing (1790109500): the lab''s https link, lab, batch, test date, tested mass, purity, endotoxin. Live = removed_at IS NULL AND taken_down_at IS NULL. Written only through shop_add_listing_coa / shop_remove_listing_coa / listing_coa_take_down / listing_coa_put_back.';
COMMENT ON COLUMN storefront.listing_coas.endotoxin IS
  'pass | fail when the report screened for endotoxin; NULL = not screened.';
COMMENT ON COLUMN storefront.listing_coas.taken_down_reason IS
  'Why the organizers took it down. The seller sees it in the P2 Seller Portal; members never do.';

CREATE INDEX IF NOT EXISTS listing_coas_listing_idx ON storefront.listing_coas (listing_id);
-- one live copy of a report per listing
CREATE UNIQUE INDEX IF NOT EXISTS listing_coas_live_url_uniq
  ON storefront.listing_coas (listing_id, lower(report_url))
  WHERE removed_at IS NULL AND taken_down_at IS NULL;

REVOKE ALL ON storefront.listing_coas FROM PUBLIC;

-- ── the seller's add ────────────────────────────────────────────────────────
-- Every field is checked before anything is written, each refusal a sentence
-- with HINT 'field:<name>' (lab, reportUrl, batch, testedAt, massMg,
-- purityPct, endotoxin). "61.8 mg" and "99.94 %" are accepted; mass keeps 3
-- decimals and purity 2 (rounded). The same link already live on the listing
-- with the same details returns that report again (a retried add), with
-- other details it refuses.

DROP FUNCTION IF EXISTS storefront.shop_add_listing_coa(bigint, text, text, text, text, text, text, text, text, text);
CREATE FUNCTION storefront.shop_add_listing_coa(p_seller_id bigint, p_actor text, p_listing_id text,
    p_lab text, p_report_url text, p_batch text, p_tested_at text, p_mass_mg text, p_purity_pct text, p_endotoxin text)
RETURNS TABLE (coa_id bigint, listing_id bigint, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_l storefront.store_listings%ROWTYPE;
  v_lab text := regexp_replace(btrim(COALESCE(p_lab, '')), '[[:space:]]+', ' ', 'g');
  v_url text := btrim(COALESCE(p_report_url, ''));
  v_batch text := regexp_replace(btrim(COALESCE(p_batch, '')), '[[:space:]]+', ' ', 'g');
  v_date_raw text := btrim(COALESCE(p_tested_at, ''));
  v_mass_raw text := regexp_replace(lower(btrim(COALESCE(p_mass_mg, ''))), '[[:space:]]*mg$', '');
  v_pur_raw text := regexp_replace(btrim(COALESCE(p_purity_pct, '')), '[[:space:]]*%$', '');
  v_endo text := lower(btrim(COALESCE(p_endotoxin, '')));
  v_date date;
  v_mass numeric(10,3);
  v_pur numeric(5,2);
  v_same storefront.listing_coas%ROWTYPE;
  v_id bigint;
BEGIN
  PERFORM storefront.shop_lock_seller(p_seller_id);
  v_l := storefront.shop_lock_listing(p_seller_id, storefront.shop_parse_id(p_listing_id, 'listing'));

  IF v_lab = '' THEN
    RAISE EXCEPTION 'Name the lab that ran the test.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lab';
  END IF;
  IF char_length(v_lab) > 80 THEN
    RAISE EXCEPTION 'Keep the lab''s name to 80 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:lab';
  END IF;

  IF v_url = '' THEN
    RAISE EXCEPTION 'Paste the link to the lab''s report.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reportUrl';
  END IF;
  IF char_length(v_url) > 1000
     OR v_url !~ '^https://[^[:space:]/?#@]+[.][^[:space:]/?#@]+([/?#][^[:space:]]*)?$' THEN
    RAISE EXCEPTION 'The report link must be a full https:// address, like https://lab.example/report/123.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reportUrl';
  END IF;

  IF v_batch = '' THEN
    RAISE EXCEPTION 'Give the batch or lot number on the report.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:batch';
  END IF;
  IF char_length(v_batch) > 60 THEN
    RAISE EXCEPTION 'Keep the batch number to 60 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:batch';
  END IF;

  IF v_date_raw ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    BEGIN
      v_date := v_date_raw::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      v_date := NULL;
    END;
  END IF;
  IF v_date IS NULL THEN
    RAISE EXCEPTION 'Give the date the lab tested it.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:testedAt';
  END IF;
  IF v_date > current_date + 1 THEN
    RAISE EXCEPTION 'The test date can''t be in the future.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:testedAt';
  END IF;
  IF v_date < DATE '2015-01-01' THEN
    RAISE EXCEPTION 'Check the test date: it''s before 2015.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:testedAt';
  END IF;

  IF v_mass_raw !~ '^[0-9]{1,5}([.][0-9]{1,4})?$' THEN
    RAISE EXCEPTION 'Give the tested mass in mg, like 61.8.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:massMg';
  END IF;
  v_mass := round(v_mass_raw::numeric, 3);
  IF v_mass <= 0 THEN
    RAISE EXCEPTION 'The tested mass must be more than 0 mg.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:massMg';
  END IF;
  IF v_mass >= 100000 THEN
    RAISE EXCEPTION 'Check the tested mass: give it in mg, under 100,000.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:massMg';
  END IF;

  IF v_pur_raw !~ '^[0-9]{1,3}([.][0-9]{1,4})?$' THEN
    RAISE EXCEPTION 'Give the purity as a percentage, like 99.4.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:purityPct';
  END IF;
  IF v_pur_raw::numeric > 100 OR round(v_pur_raw::numeric, 2) <= 0 THEN
    RAISE EXCEPTION 'The purity must be more than 0%% and at most 100%%.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:purityPct';
  END IF;
  v_pur := round(v_pur_raw::numeric, 2);

  IF v_endo = '' THEN
    v_endo := NULL;
  ELSIF v_endo NOT IN ('pass', 'fail') THEN
    RAISE EXCEPTION 'Pick pass, fail or not screened for endotoxin.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:endotoxin';
  END IF;

  -- a link the organizers took down from this shop stays down until they put it back
  IF EXISTS (SELECT 1 FROM storefront.listing_coas c
               JOIN storefront.store_listings l ON l.id = c.listing_id
              WHERE l.seller_id = p_seller_id AND c.taken_down_at IS NOT NULL
                AND lower(c.report_url) = lower(v_url)) THEN
    RAISE EXCEPTION 'The organizers took this report down from your shop. Message them if it should go back up.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reportUrl';
  END IF;

  -- already live on this listing: the same details are a retried add, other details refuse
  SELECT * INTO v_same FROM storefront.listing_coas c
   WHERE c.listing_id = v_l.id AND c.removed_at IS NULL AND c.taken_down_at IS NULL
     AND lower(c.report_url) = lower(v_url);
  IF FOUND THEN
    IF v_same.lab = v_lab AND v_same.batch_label = v_batch AND v_same.tested_at = v_date
       AND v_same.mass_mg = v_mass AND v_same.purity_pct = v_pur
       AND v_same.endotoxin IS NOT DISTINCT FROM v_endo THEN
      RETURN QUERY SELECT v_same.id, v_l.id, 'This report is already on the listing.'::text;
      RETURN;
    END IF;
    RAISE EXCEPTION 'This report is already on this listing. Remove it first to change its details.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reportUrl';
  END IF;

  IF (SELECT count(*) FROM storefront.listing_coas c
       WHERE c.listing_id = v_l.id AND c.removed_at IS NULL AND c.taken_down_at IS NULL) >= 12 THEN
    RAISE EXCEPTION 'A listing shows up to 12 lab reports. Remove an older one first.'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;

  INSERT INTO storefront.listing_coas (listing_id, lab, report_url, batch_label, tested_at, mass_mg, purity_pct, endotoxin, added_by)
  VALUES (v_l.id, v_lab, v_url, v_batch, v_date, v_mass, v_pur, v_endo, COALESCE(NULLIF(btrim(p_actor), ''), 'seller'))
  RETURNING id INTO v_id;

  PERFORM storefront.shop_audit('storefront.listing_coas', v_id, 'listing_coa_added', p_actor, NULL,
    jsonb_build_object('listingId', v_l.id, 'lab', v_lab, 'reportUrl', v_url, 'batch', v_batch, 'testedAt', v_date,
                       'massMg', v_mass, 'purityPct', v_pur, 'endotoxin', v_endo));
  RETURN QUERY SELECT v_id, v_l.id, 'Lab report added. It shows in the store now.'::text;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_add_listing_coa(bigint, text, text, text, text, text, text, text, text, text) FROM PUBLIC;

-- ── the seller's remove ─────────────────────────────────────────────────────
-- A removed report leaves the store and the seller's list; the row is kept.
-- Removing it again says so (no change). A report the organizers took down
-- is already out of the store and stays on the seller's list with the reason.

DROP FUNCTION IF EXISTS storefront.shop_remove_listing_coa(bigint, text, text);
CREATE FUNCTION storefront.shop_remove_listing_coa(p_seller_id bigint, p_actor text, p_coa_id text)
RETURNS TABLE (coa_id bigint, listing_id bigint, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_id bigint;
  v_listing bigint;
  v_l storefront.store_listings%ROWTYPE;
  v_c storefront.listing_coas%ROWTYPE;
BEGIN
  PERFORM storefront.shop_lock_seller(p_seller_id);
  v_id := storefront.shop_parse_id(p_coa_id, 'lab report');
  SELECT c.listing_id INTO v_listing
    FROM storefront.listing_coas c JOIN storefront.store_listings l ON l.id = c.listing_id
   WHERE c.id = v_id AND l.seller_id = p_seller_id;
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'That lab report isn''t on your list. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  v_l := storefront.shop_lock_listing(p_seller_id, v_listing);
  SELECT * INTO v_c FROM storefront.listing_coas c WHERE c.id = v_id FOR UPDATE;
  IF v_c.removed_at IS NOT NULL THEN
    RETURN QUERY SELECT v_c.id, v_l.id, 'Already removed.'::text;
    RETURN;
  END IF;
  IF v_c.taken_down_at IS NOT NULL THEN
    RAISE EXCEPTION 'The organizers already took this report down; it isn''t shown in the store.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE storefront.listing_coas c
     SET removed_at = now(), removed_by = COALESCE(NULLIF(btrim(p_actor), ''), 'seller')
   WHERE c.id = v_c.id;
  PERFORM storefront.shop_audit('storefront.listing_coas', v_c.id, 'listing_coa_removed', p_actor,
    jsonb_build_object('listingId', v_l.id, 'reportUrl', v_c.report_url, 'batch', v_c.batch_label), NULL);
  RETURN QUERY SELECT v_c.id, v_l.id, 'Lab report removed from the store.'::text;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_remove_listing_coa(bigint, text, text) FROM PUBLIC;

-- ── the seller's list ───────────────────────────────────────────────────────
-- Every report on the shop's listings that the seller has not removed: live
-- ones and those the organizers took down (with their reason, never who).
-- Newest test first within a listing.

DROP FUNCTION IF EXISTS storefront.shop_list_listing_coas(bigint);
CREATE FUNCTION storefront.shop_list_listing_coas(p_seller_id bigint)
RETURNS TABLE (id bigint, listing_id bigint, listing_title text, lab text, report_url text, batch_label text,
               tested_at date, mass_mg numeric, purity_pct numeric, endotoxin text, added_by text,
               created_at timestamptz, state text, taken_down_at timestamptz, taken_down_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT c.id, c.listing_id, l.title, c.lab, c.report_url, c.batch_label, c.tested_at, c.mass_mg, c.purity_pct,
         c.endotoxin, c.added_by, c.created_at,
         CASE WHEN c.taken_down_at IS NULL THEN 'live' ELSE 'taken_down' END,
         c.taken_down_at, c.taken_down_reason
    FROM storefront.listing_coas c
    JOIN storefront.store_listings l ON l.id = c.listing_id
   WHERE l.seller_id = p_seller_id AND c.removed_at IS NULL
   ORDER BY c.listing_id, c.tested_at DESC, c.id DESC
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_list_listing_coas(bigint) FROM PUBLIC;

-- ── the organizers' take down / put back ────────────────────────────────────
-- P2 Collective Orders → Sellers. Zero rows = already in that state (or the
-- seller removed it meanwhile); a refusal RAISEs a sentence.

DROP FUNCTION IF EXISTS storefront.listing_coa_take_down(text, bigint, text);
CREATE FUNCTION storefront.listing_coa_take_down(p_actor text, p_coa_id bigint, p_reason text)
RETURNS TABLE (coa_id bigint, taken_down_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_listing bigint;
  v_c storefront.listing_coas%ROWTYPE;
  v_at timestamptz := now();
BEGIN
  IF btrim(COALESCE(p_actor, '')) = '' THEN
    RAISE EXCEPTION 'Who is taking it down? Sign in again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'Say why it''s coming down. The seller sees this.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  IF char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Keep the reason to 500 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:reason';
  END IF;
  SELECT c.listing_id INTO v_listing FROM storefront.listing_coas c WHERE c.id = p_coa_id;
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'That lab report no longer exists. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM 1 FROM storefront.store_listings l WHERE l.id = v_listing FOR UPDATE;
  SELECT * INTO v_c FROM storefront.listing_coas c WHERE c.id = p_coa_id FOR UPDATE;
  IF v_c.removed_at IS NOT NULL OR v_c.taken_down_at IS NOT NULL THEN
    RETURN;
  END IF;
  UPDATE storefront.listing_coas c
     SET taken_down_at = v_at, taken_down_by = btrim(p_actor), taken_down_reason = v_reason
   WHERE c.id = v_c.id;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.listing_coas', v_c.id::text, 'listing_coa_taken_down', btrim(p_actor),
          jsonb_build_object('listingId', v_listing, 'reportUrl', v_c.report_url, 'batch', v_c.batch_label),
          jsonb_build_object('reason', v_reason));
  RETURN QUERY SELECT v_c.id, v_at;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.listing_coa_take_down(text, bigint, text) FROM PUBLIC;

DROP FUNCTION IF EXISTS storefront.listing_coa_put_back(text, bigint);
CREATE FUNCTION storefront.listing_coa_put_back(p_actor text, p_coa_id bigint)
RETURNS TABLE (coa_id bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_listing bigint;
  v_c storefront.listing_coas%ROWTYPE;
BEGIN
  IF btrim(COALESCE(p_actor, '')) = '' THEN
    RAISE EXCEPTION 'Who is putting it back? Sign in again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT c.listing_id INTO v_listing FROM storefront.listing_coas c WHERE c.id = p_coa_id;
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'That lab report no longer exists. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM 1 FROM storefront.store_listings l WHERE l.id = v_listing FOR UPDATE;
  SELECT * INTO v_c FROM storefront.listing_coas c WHERE c.id = p_coa_id FOR UPDATE;
  IF v_c.removed_at IS NOT NULL OR v_c.taken_down_at IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM storefront.listing_coas o
              WHERE o.listing_id = v_listing AND o.id <> v_c.id
                AND o.removed_at IS NULL AND o.taken_down_at IS NULL
                AND lower(o.report_url) = lower(v_c.report_url)) THEN
    RAISE EXCEPTION 'That report is on the listing again already.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE storefront.listing_coas c
     SET taken_down_at = NULL, taken_down_by = NULL, taken_down_reason = NULL
   WHERE c.id = v_c.id;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.listing_coas', v_c.id::text, 'listing_coa_put_back', btrim(p_actor),
          jsonb_build_object('takenDownAt', v_c.taken_down_at, 'takenDownBy', v_c.taken_down_by, 'reason', v_c.taken_down_reason),
          jsonb_build_object('listingId', v_listing, 'reportUrl', v_c.report_url));
  RETURN QUERY SELECT v_c.id;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.listing_coa_put_back(text, bigint) FROM PUBLIC;

-- ── portal wrappers (member shops) ──────────────────────────────────────────
-- Writes resolve the operator's own shop (portal_resolve_seller: an organizer
-- viewing read-only is refused); the read takes the tab's `view` like every
-- portal read since 1790104800.

DROP FUNCTION IF EXISTS storefront.portal_list_listing_coas(text, text);
CREATE FUNCTION storefront.portal_list_listing_coas(p_email text, p_view text)
RETURNS TABLE (id bigint, listing_id bigint, listing_title text, lab text, report_url text, batch_label text,
               tested_at date, mass_mg numeric, purity_pct numeric, endotoxin text, added_by text,
               created_at timestamptz, state text, taken_down_at timestamptz, taken_down_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT * FROM storefront.shop_list_listing_coas(storefront.portal_resolve_viewer(p_email, p_view))
$fn$;

DROP FUNCTION IF EXISTS storefront.portal_add_listing_coa(text, text, text, text, text, text, text, text, text);
CREATE FUNCTION storefront.portal_add_listing_coa(p_email text, p_listing_id text, p_lab text, p_report_url text,
    p_batch text, p_tested_at text, p_mass_mg text, p_purity_pct text, p_endotoxin text)
RETURNS TABLE (coa_id bigint, listing_id bigint, message text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT * FROM storefront.shop_add_listing_coa(storefront.portal_resolve_seller(p_email), storefront.portal_actor(p_email),
    p_listing_id, p_lab, p_report_url, p_batch, p_tested_at, p_mass_mg, p_purity_pct, p_endotoxin)
$fn$;

DROP FUNCTION IF EXISTS storefront.portal_remove_listing_coa(text, text);
CREATE FUNCTION storefront.portal_remove_listing_coa(p_email text, p_coa_id text)
RETURNS TABLE (coa_id bigint, listing_id bigint, message text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
  SELECT * FROM storefront.shop_remove_listing_coa(storefront.portal_resolve_seller(p_email), storefront.portal_actor(p_email), p_coa_id)
$fn$;

REVOKE EXECUTE ON FUNCTION storefront.portal_list_listing_coas(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.portal_add_listing_coa(text, text, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.portal_remove_listing_coa(text, text) FROM PUBLIC;

DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_seller_portal') THEN
    GRANT EXECUTE ON FUNCTION storefront.portal_list_listing_coas(text, text) TO p2_seller_portal;
    GRANT EXECUTE ON FUNCTION storefront.portal_add_listing_coa(text, text, text, text, text, text, text, text, text) TO p2_seller_portal;
    GRANT EXECUTE ON FUNCTION storefront.portal_remove_listing_coa(text, text) TO p2_seller_portal;
  END IF;
  -- the untracked 1790101500's storefront role reads live reports only through its own queries
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_storefront') THEN
    GRANT SELECT ON storefront.listing_coas TO p2_storefront;
  END IF;
END
$mig$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109500_listing_coas.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109500_listing_coas.sql');
