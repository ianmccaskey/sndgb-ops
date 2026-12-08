-- The organizers' take down and put back of a listing's lab report take the
-- SHOP first, like the seller's add; put back respects the 12-report limit.
--
-- Codex review of 1790109500 (2026-12-08):
--   * listing_coa_take_down locked only the report's listing, while
--     shop_add_listing_coa locks the shop and then ITS listing. The add's
--     shop-wide "the organizers took this link down" check could therefore
--     read before a take down of the same link on ANOTHER listing committed,
--     and post a live copy after it. Now take down and put back lock the
--     shop row (FOR NO KEY UPDATE, the mode shop_lock_seller takes) before
--     the listing and the report, so they and the seller's add / remove run
--     one after another per shop, in one lock order: shop → listing →
--     report. The add's check is its own statement after its locks, so it
--     reads a take down that committed while it waited.
--   * listing_coa_put_back checked the duplicate link but not the live
--     count: a listing filled to 12 while one report was down went to 13 on
--     put back. It now refuses at 12 with a sentence.
--
-- The shop lock here is taken directly, not through shop_lock_seller, which
-- refuses a paused shop: a paused shop's report can still come down or go
-- back. Signatures and results are unchanged (CREATE OR REPLACE keeps the
-- owner-only grants of 1790109500).

DO $mig$
BEGIN
  IF current_user <> 'neondb_owner' THEN
    RAISE EXCEPTION '1790109600 must be applied as neondb_owner (function ownership is the security model), not %', current_user;
  END IF;
  IF to_regprocedure('storefront.listing_coa_take_down(text,bigint,text)') IS NULL THEN
    RAISE EXCEPTION '1790109600 needs 1790109500_listing_coas.sql first';
  END IF;
END
$mig$;

CREATE OR REPLACE FUNCTION storefront.listing_coa_take_down(p_actor text, p_coa_id bigint, p_reason text)
RETURNS TABLE (coa_id bigint, taken_down_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_listing bigint;
  v_seller bigint;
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
  SELECT c.listing_id, l.seller_id INTO v_listing, v_seller
    FROM storefront.listing_coas c JOIN storefront.store_listings l ON l.id = c.listing_id
   WHERE c.id = p_coa_id;
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'That lab report no longer exists. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  -- shop → listing → report, the order every write to a listing's reports takes
  PERFORM 1 FROM storefront.sellers s WHERE s.id = v_seller FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION storefront.listing_coa_put_back(p_actor text, p_coa_id bigint)
RETURNS TABLE (coa_id bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE
  v_listing bigint;
  v_seller bigint;
  v_c storefront.listing_coas%ROWTYPE;
BEGIN
  IF btrim(COALESCE(p_actor, '')) = '' THEN
    RAISE EXCEPTION 'Who is putting it back? Sign in again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT c.listing_id, l.seller_id INTO v_listing, v_seller
    FROM storefront.listing_coas c JOIN storefront.store_listings l ON l.id = c.listing_id
   WHERE c.id = p_coa_id;
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'That lab report no longer exists. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM 1 FROM storefront.sellers s WHERE s.id = v_seller FOR NO KEY UPDATE;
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
  IF (SELECT count(*) FROM storefront.listing_coas o
       WHERE o.listing_id = v_listing AND o.removed_at IS NULL AND o.taken_down_at IS NULL) >= 12 THEN
    RAISE EXCEPTION 'That listing already shows 12 lab reports, the most it can. One has to be removed before this goes back.'
      USING ERRCODE = 'program_limit_exceeded';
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

INSERT INTO claude_migrations_applied (filename)
SELECT '1790109600_listing_coa_shop_lock.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790109600_listing_coa_shop_lock.sql');
