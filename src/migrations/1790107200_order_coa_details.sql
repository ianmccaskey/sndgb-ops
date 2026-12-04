-- What a member wants printed on the COA they bought (Ian, 2026-12-04:
-- "Customers who order a COA need an additional section after ordering
-- where they can enter the Company/Customer name to be added to the COA, a
-- website or email address, and be able to upload a 300x300 logo image.
-- They should be prompted with this upon completing their order. They can
-- still access and edit this in their order confirmation."). Ian's answers
-- the same day:
--   * ONE set of details per ORDER: every COA line on it prints the same
--     name, website or email, and logo;
--   * OPTIONAL: p2collective.app asks right after the order is placed and
--     keeps asking on the order page until they are given; nothing about
--     them gates payment, and a COA with none goes to the lab plain;
--   * editable until the ORGANIZERS LOCK the campaign's details in Ops (COA
--     Reports → "Lock for the lab"), which they can reopen; the lock is
--     enforced here for every writer, not only by the pages;
--   * the logo is public-read under a random key, like the campaign images
--     and the sellers' art.
--
-- Group-buy orders only: no store listing or house product is a COA.
-- A COA line is a campaign line whose product's SKU is a COA
-- (public.is_coa_sku, 1790102000; every such product is digital).
--
--   * storefront.order_coa_details — one row per order: the name, the
--     website or email (one field, its kind derived), the logo's key and
--     size. Written only through storefront.order_coa_details_save()
--     (p2collective.app, with the member from its own session); the
--     BEFORE INSERT / UPDATE trigger holds the order to the same rule for
--     any other writer: live, holding a COA line, campaign not locked.
--   * storefront.campaign_coa_details_locks — a row = the campaign's details
--     went to the lab; written only by storefront.set_coa_details_locked()
--     (Ops, owner-only, audited).
--   * Locks (one-bigint 42070): every write of a campaign's details holds
--     'coa_details_' || group_buy_id SHARED, locking and reopening hold it
--     EXCLUSIVE, so a save in flight when the organizers lock either
--     commits first (and is in the list they export) or is refused; a save
--     then holds 'coa_details_order_' || order_id EXCLUSIVE, so two saves of
--     one order run one after the other even before its row exists.
--
-- The storefront checks the logo's bytes (a PNG of exactly 300 x 300 pixels,
-- not animated, at most 512 KB: the member's browser fits any image into
-- that square first), asks order_coa_logo_reserve() for the key, stores the
-- file under it (coa-logos/<campaign>/<uuid>.png) and calls the save, which
-- holds the same type, size, pixel and key rules and takes only a key
-- reserved for that order minutes ago. storefront.coa_logo_files records
-- every key before its upload and where it stands, so the worker deletes
-- any file nothing points at (see that table).
-- Audit rows say what changed, never the name, the website or email, or
-- the key. Rows are only ever deleted with their order, or by the
-- storefront's account-deletion scrub once a deleted member's order is
-- finished (the trigger guards inserts and updates, not deletes).

CREATE TABLE IF NOT EXISTS storefront.campaign_coa_details_locks (
  group_buy_id BIGINT PRIMARY KEY REFERENCES public.group_buys(id) ON DELETE CASCADE,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by TEXT NOT NULL CHECK (btrim(locked_by) <> '')
);

-- The name printed on the COA: a sentence saying what is wrong, or NULL.
-- p2collective-app lib/orders/coa-details-rules.ts mirrors it so the form
-- can say so before saving; this is the rule.
CREATE OR REPLACE FUNCTION storefront.coa_details_name_problem(p_name text)
RETURNS text
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_name IS NULL OR p_name = '' THEN 'Enter the company or customer name to print on the COA.'
    WHEN p_name <> btrim(p_name) THEN 'Take the spaces off the start and end of the name.'
    WHEN char_length(p_name) > 100 THEN 'Keep the name to 100 characters.'
    WHEN p_name ~ '[[:cntrl:]]' THEN 'Keep the name on one line.'
    WHEN p_name !~ '[[:alnum:]]' THEN 'The name needs at least one letter or number.'
  END
$fn$;

-- The website or email: 'email', 'website', or NULL when it is neither.
-- Mirrored by lib/orders/coa-details-rules.ts (contactKind); this is the rule.
CREATE OR REPLACE FUNCTION storefront.coa_details_contact_kind(p_contact text)
RETURNS text
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_contact IS NULL OR char_length(p_contact) > 200 OR p_contact ~ '[[:space:][:cntrl:]]' THEN NULL
    WHEN p_contact ~ '^[A-Za-z0-9._%+''-]+@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$' THEN 'email'
    WHEN p_contact ~ '^([Hh][Tt][Tt][Pp][Ss]?://)?([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}([/?#][!-~]*)?$' THEN 'website'
  END
$fn$;

CREATE TABLE IF NOT EXISTS storefront.order_coa_details (
  order_id BIGINT PRIMARY KEY,
  group_buy_id BIGINT NOT NULL,
  display_name TEXT NOT NULL,
  contact TEXT,
  contact_kind TEXT,
  logo_key TEXT,
  logo_bytes INT,
  logo_set_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT order_coa_details_order_fkey FOREIGN KEY (order_id, group_buy_id)
    REFERENCES storefront.orders (id, group_buy_id) ON DELETE CASCADE,
  CONSTRAINT order_coa_details_name CHECK (storefront.coa_details_name_problem(display_name) IS NULL),
  -- the derived kind is tested for NULL on its own: a bare "kind = f(contact)" would pass (NULL) for a value
  -- that is neither a website nor an email
  CONSTRAINT order_coa_details_contact CHECK (
    (contact IS NULL AND contact_kind IS NULL)
    OR (contact IS NOT NULL AND storefront.coa_details_contact_kind(contact) IS NOT NULL
        AND contact_kind = storefront.coa_details_contact_kind(contact))),
  CONSTRAINT order_coa_details_logo CHECK (
    (logo_key IS NULL AND logo_bytes IS NULL AND logo_set_at IS NULL)
    OR (logo_key IS NOT NULL AND logo_bytes IS NOT NULL AND logo_set_at IS NOT NULL
        AND logo_bytes BETWEEN 1 AND 524288
        AND logo_key ~ ('^coa-logos/' || group_buy_id
                        || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$')))
);
CREATE UNIQUE INDEX IF NOT EXISTS order_coa_details_logo_key ON storefront.order_coa_details (logo_key) WHERE logo_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_coa_details_campaign ON storefront.order_coa_details (group_buy_id);

-- Every logo file the storefront stores, recorded BEFORE it is stored, and
-- where it stands, so a file is never left in the bucket with nothing to
-- clean it up:
--   reserved  order_coa_logo_reserve() mints the key for an order open for
--             details; the storefront uploads under it (giving up after 60
--             seconds) and saves. A save attaches only a key reserved for
--             that order under 10 minutes ago by the wall clock after its
--             locks, never claimed, swept or used before.
--   in_use    kept by the trigger on order_coa_details for every writer:
--             true while a details row points at the key; released_at once
--             none does (replaced, removed, the row deleted with its order or
--             by the account-deletion scrub). A released key is never
--             attached again.
--   claimed   the storefront worker takes a file that is not in use, 15
--             minutes after it was reserved (coa_logo_files_claim, FOR
--             UPDATE SKIP LOCKED: a save holding the row is skipped, and a
--             save that comes after the claim is refused, so a key is either
--             attached or deleted, never both); a claim not stamped within
--             10 minutes is taken again.
--   swept     the bucket confirmed the first delete (coa_logo_file_swept);
--             the worker deletes it once more a day after it was reserved
--             and only then stamps deleted_at, so an upload that somehow
--             landed after the first delete still leaves the bucket.
-- No foreign key to the order: a file stays on record even if its order goes.
CREATE TABLE IF NOT EXISTS storefront.coa_logo_files (
  key TEXT PRIMARY KEY CHECK (key ~ '^coa-logos/[0-9]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'),
  order_id BIGINT NOT NULL,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  in_use BOOLEAN NOT NULL DEFAULT false,
  released_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ,
  swept_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT coa_logo_files_in_use CHECK (NOT in_use OR (released_at IS NULL AND claimed_at IS NULL AND swept_at IS NULL AND deleted_at IS NULL)),
  CONSTRAINT coa_logo_files_deleted_after_swept CHECK (deleted_at IS NULL OR swept_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS coa_logo_files_sweep ON storefront.coa_logo_files (reserved_at) WHERE deleted_at IS NULL AND NOT in_use;

-- Does the order hold a COA line? The one rule for both apps.
CREATE OR REPLACE FUNCTION storefront.order_has_coa(p_order_id bigint)
RETURNS boolean
LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (
    SELECT 1
      FROM storefront.order_items oi
      JOIN public.group_buy_products g ON g.id = oi.group_buy_product_id
      JOIN public.products p ON p.id = g.product_id
     WHERE oi.order_id = p_order_id AND oi.qty > 0 AND public.is_coa_sku(p.sku_code))
$fn$;

-- Where an order's COA details stand: 'open' (the member may give or change
-- them), 'locked' (the organizers sent the campaign's details to the lab),
-- 'cancelled', 'no_coa', or NULL for no such order. Read by the order page;
-- order_coa_details_guard() decides writes from it under the locks.
CREATE OR REPLACE FUNCTION storefront.order_coa_details_state(p_order_id bigint)
RETURNS text
LANGUAGE sql STABLE AS $fn$
  SELECT CASE
    WHEN o.status = 'cancelled' THEN 'cancelled'
    WHEN NOT storefront.order_has_coa(o.id) THEN 'no_coa'
    WHEN EXISTS (SELECT 1 FROM storefront.campaign_coa_details_locks l WHERE l.group_buy_id = o.group_buy_id) THEN 'locked'
    ELSE 'open'
  END
  FROM storefront.orders o
  WHERE o.id = p_order_id
$fn$;

-- Hold the campaign's details lock SHARED and the order's row FOR SHARE (a
-- cancel or a line change waits, or has committed and is seen), then refuse
-- unless the order is open for details. Returns the order's campaign.
CREATE OR REPLACE FUNCTION storefront.order_coa_details_guard(p_order_id bigint)
RETURNS bigint
LANGUAGE plpgsql AS $fn$
DECLARE
  v_gb    bigint;
  v_state text;
BEGIN
  SELECT o.group_buy_id INTO v_gb FROM storefront.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'We could not find that order on your account.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('coa_details_' || v_gb, 42070));
  PERFORM 1 FROM storefront.orders o WHERE o.id = p_order_id FOR SHARE;
  -- a fresh statement: sees a lock or a cancel that committed while this waited
  v_state := storefront.order_coa_details_state(p_order_id);
  IF v_state = 'cancelled' THEN
    RAISE EXCEPTION 'This order was cancelled, so there is no COA to print on.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  ELSIF v_state = 'no_coa' THEN
    RAISE EXCEPTION 'This order has no COA, so there is nothing to print a name on.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  ELSIF v_state = 'locked' THEN
    RAISE EXCEPTION 'The organizers have sent this buy''s COA details to the lab, so they can''t be changed here any more. Message the organizers if something needs fixing.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'locked';
  ELSIF v_state IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'We could not find that order on your account.' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_gb;
END
$fn$;

-- Every writer, not only the save below: an order's details are written
-- only while it is open for them, never move to another order, and point
-- only at a logo file reserved for that order and still attachable (the
-- file's row lock is where an attach and the worker's claim meet).
CREATE OR REPLACE FUNCTION storefront.order_coa_details_written()
RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  f storefront.coa_logo_files%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.order_id <> OLD.order_id OR NEW.group_buy_id <> OLD.group_buy_id) THEN
    RAISE EXCEPTION 'COA details stay with the order they were given for.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM storefront.order_coa_details_guard(NEW.order_id);
  -- a new pointer only: an UPDATE that keeps its key, and the INSERT half of an upsert that will keep
  -- the order's own current key (BEFORE INSERT runs on the proposed row before the conflict is found)
  IF NEW.logo_key IS NOT NULL
     AND (CASE WHEN TG_OP = 'INSERT'
               THEN NOT EXISTS (SELECT 1 FROM storefront.order_coa_details d
                                 WHERE d.order_id = NEW.order_id AND d.logo_key = NEW.logo_key)
               ELSE NEW.logo_key IS DISTINCT FROM OLD.logo_key END) THEN
    SELECT * INTO f FROM storefront.coa_logo_files x WHERE x.key = NEW.logo_key FOR UPDATE;
    IF NOT FOUND OR f.order_id <> NEW.order_id OR f.in_use OR f.released_at IS NOT NULL
       OR f.claimed_at IS NOT NULL OR f.swept_at IS NOT NULL OR f.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'That logo upload took too long. Pick the image again.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:logo';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS order_coa_details_written ON storefront.order_coa_details;
CREATE TRIGGER order_coa_details_written
  BEFORE INSERT OR UPDATE ON storefront.order_coa_details
  FOR EACH ROW EXECUTE FUNCTION storefront.order_coa_details_written();

-- Keep coa_logo_files.in_use true exactly while a details row points at the
-- key, for every writer and for a row deleted with its order.
CREATE OR REPLACE FUNCTION storefront.order_coa_details_logo_in_use()
RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.logo_key IS NOT NULL
     AND (TG_OP = 'DELETE' OR OLD.logo_key IS DISTINCT FROM NEW.logo_key) THEN
    UPDATE storefront.coa_logo_files SET in_use = false, released_at = clock_timestamp() WHERE key = OLD.logo_key;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.logo_key IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.logo_key IS DISTINCT FROM OLD.logo_key) THEN
    UPDATE storefront.coa_logo_files SET in_use = true WHERE key = NEW.logo_key;
  END IF;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS order_coa_details_logo_in_use ON storefront.order_coa_details;
CREATE TRIGGER order_coa_details_logo_in_use
  AFTER INSERT OR UPDATE OR DELETE ON storefront.order_coa_details
  FOR EACH ROW EXECUTE FUNCTION storefront.order_coa_details_logo_in_use();

-- The member's save (p2collective.app, the member from its own session).
-- p_logo: 'keep' what is stored, 'remove' it, or 'set' the file the
-- storefront just stored (key, type, bytes, pixels as it read them).
-- Returns the logo key this save let go of (replaced or removed), for the
-- storefront to delete; NULL when the logo did not change.
CREATE OR REPLACE FUNCTION storefront.order_coa_details_save(
  p_auth_user_id uuid, p_order_number text, p_display_name text, p_contact text,
  p_logo text, p_logo_key text, p_logo_mime text, p_logo_bytes int, p_logo_width int, p_logo_height int)
RETURNS TABLE (released_logo_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
DECLARE
  v_order   bigint;
  v_gb      bigint;
  v_name    text := btrim(coalesce(p_display_name, ''));
  v_contact text := nullif(btrim(coalesce(p_contact, '')), '');
  v_kind    text;
  v_problem text;
  v_old     storefront.order_coa_details%ROWTYPE;
  v_had     boolean;
  v_key     text;
  v_bytes   int;
  v_set_at  timestamptz;
  v_file    storefront.coa_logo_files%ROWTYPE;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT o.id INTO v_order FROM storefront.orders o
   WHERE o.order_number = p_order_number AND o.auth_user_id = p_auth_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'We could not find that order on your account.' USING ERRCODE = 'no_data_found';
  END IF;
  v_gb := storefront.order_coa_details_guard(v_order);

  v_problem := storefront.coa_details_name_problem(v_name);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = 'invalid_parameter_value', HINT = 'field:name';
  END IF;
  IF v_contact IS NOT NULL THEN
    v_kind := storefront.coa_details_contact_kind(v_contact);
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'Enter a website (like example.com) or an email address, or leave it empty.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:contact';
    END IF;
  END IF;

  -- one save of this order at a time, row or no row yet: a second first save waits here and then reads
  -- the row the first one wrote, so the logo it replaces is the one it releases
  PERFORM pg_advisory_xact_lock(hashtextextended('coa_details_order_' || v_order, 42070));
  SELECT * INTO v_old FROM storefront.order_coa_details d WHERE d.order_id = v_order FOR UPDATE;
  v_had := FOUND;

  CASE coalesce(p_logo, '')
    WHEN 'keep' THEN
      v_key := v_old.logo_key; v_bytes := v_old.logo_bytes; v_set_at := v_old.logo_set_at;
    WHEN 'remove' THEN
      v_key := NULL; v_bytes := NULL; v_set_at := NULL;
    WHEN 'set' THEN
      IF p_logo_mime IS DISTINCT FROM 'image/png' THEN
        RAISE EXCEPTION 'The logo must be a PNG image.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:logo';
      END IF;
      IF p_logo_width IS DISTINCT FROM 300 OR p_logo_height IS DISTINCT FROM 300 THEN
        RAISE EXCEPTION 'The logo must be exactly 300 × 300 pixels.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:logo';
      END IF;
      IF p_logo_bytes IS NULL OR p_logo_bytes < 1 OR p_logo_bytes > 524288 THEN
        RAISE EXCEPTION 'Keep the logo under 512 KB.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:logo';
      END IF;
      IF p_logo_key IS NULL OR p_logo_key !~ ('^coa-logos/' || v_gb
           || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$') THEN
        RAISE EXCEPTION 'logo key does not match the order''s campaign' USING ERRCODE = 'invalid_parameter_value';
      END IF;
      -- only a key this database minted for this order under 10 minutes ago, by the wall clock now that
      -- the locks are held (now() is when this transaction began), never used, released, claimed or swept;
      -- the row lock is where this meets the worker's claim
      SELECT * INTO v_file FROM storefront.coa_logo_files f WHERE f.key = p_logo_key FOR UPDATE;
      IF NOT FOUND OR v_file.order_id <> v_order OR v_file.in_use OR v_file.released_at IS NOT NULL
         OR v_file.claimed_at IS NOT NULL OR v_file.swept_at IS NOT NULL OR v_file.deleted_at IS NOT NULL
         OR v_file.reserved_at <= clock_timestamp() - interval '10 minutes' THEN
        RAISE EXCEPTION 'That logo upload took too long. Pick the image again.'
          USING ERRCODE = 'invalid_parameter_value', HINT = 'field:logo';
      END IF;
      v_key := p_logo_key; v_bytes := p_logo_bytes; v_set_at := now();
    ELSE
      RAISE EXCEPTION 'logo action must be keep, set or remove' USING ERRCODE = 'invalid_parameter_value';
  END CASE;

  INSERT INTO storefront.order_coa_details AS d
         (order_id, group_buy_id, display_name, contact, contact_kind, logo_key, logo_bytes, logo_set_at)
  VALUES (v_order, v_gb, v_name, v_contact, v_kind, v_key, v_bytes, v_set_at)
  ON CONFLICT (order_id) DO UPDATE
     SET display_name = EXCLUDED.display_name, contact = EXCLUDED.contact, contact_kind = EXCLUDED.contact_kind,
         logo_key = EXCLUDED.logo_key, logo_bytes = EXCLUDED.logo_bytes, logo_set_at = EXCLUDED.logo_set_at,
         updated_at = now();

  -- what changed, never what it says
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.order_coa_details', v_order::text, 'order_coa_details_saved', p_auth_user_id::text,
          CASE WHEN v_had THEN jsonb_build_object('contactKind', v_old.contact_kind, 'logo', v_old.logo_key IS NOT NULL) END,
          jsonb_build_object('first', NOT v_had,
                             'nameChanged', v_had AND v_old.display_name IS DISTINCT FROM v_name,
                             'contactKind', v_kind,
                             'contactChanged', v_had AND v_old.contact IS DISTINCT FROM v_contact,
                             'logo', CASE WHEN v_key IS NULL THEN CASE WHEN v_old.logo_key IS NULL THEN 'none' ELSE 'removed' END
                                          WHEN v_key IS DISTINCT FROM v_old.logo_key THEN 'set' ELSE 'kept' END));

  RETURN QUERY SELECT CASE WHEN v_old.logo_key IS DISTINCT FROM v_key THEN v_old.logo_key END;
END
$fn$;

-- The key a logo for the member's own order is stored under: minted and
-- recorded here before the storefront uploads anything, and only while the
-- order is open for details (the same guard as the save).
CREATE OR REPLACE FUNCTION storefront.order_coa_logo_reserve(p_auth_user_id uuid, p_order_number text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
DECLARE
  v_order bigint;
  v_gb    bigint;
  v_key   text;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT o.id INTO v_order FROM storefront.orders o
   WHERE o.order_number = p_order_number AND o.auth_user_id = p_auth_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'We could not find that order on your account.' USING ERRCODE = 'no_data_found';
  END IF;
  v_gb := storefront.order_coa_details_guard(v_order);
  v_key := 'coa-logos/' || v_gb || '/' || gen_random_uuid()::text || '.png';
  INSERT INTO storefront.coa_logo_files (key, order_id) VALUES (v_key, v_order);
  RETURN v_key;
END
$fn$;

-- The storefront worker's sweep, step 1: claim up to p_limit files to
-- delete: not in use, reserved 15 minutes ago (first delete) or a day ago
-- (the second, after which none can land again), not stamped deleted, and
-- not under a claim taken in the last 10 minutes. SKIP LOCKED passes over a
-- file a save holds; a save that comes after the claim is refused.
CREATE OR REPLACE FUNCTION storefront.coa_logo_files_claim(p_limit int)
RETURNS TABLE (key text)
LANGUAGE sql VOLATILE AS $fn$
  UPDATE storefront.coa_logo_files f
     SET claimed_at = clock_timestamp()
   WHERE f.key IN (
           SELECT x.key
             FROM storefront.coa_logo_files x
            WHERE x.deleted_at IS NULL AND NOT x.in_use
              AND (x.claimed_at IS NULL OR x.claimed_at < clock_timestamp() - interval '10 minutes')
              AND ((x.swept_at IS NULL AND x.reserved_at < clock_timestamp() - interval '15 minutes')
                OR (x.swept_at IS NOT NULL AND x.reserved_at < clock_timestamp() - interval '1 day'))
            ORDER BY x.reserved_at
            LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
            FOR UPDATE SKIP LOCKED)
     AND NOT f.in_use AND f.deleted_at IS NULL
  RETURNING f.key
$fn$;

-- Step 2, once the bucket confirmed the delete of a file this worker
-- claimed: the first delete stamps swept_at (the file comes round once more
-- a day after it was reserved), the second deleted_at. False when the claim
-- was not there any more.
CREATE OR REPLACE FUNCTION storefront.coa_logo_file_swept(p_key text)
RETURNS boolean
LANGUAGE sql VOLATILE AS $fn$
  WITH x AS (
    UPDATE storefront.coa_logo_files f
       SET swept_at = coalesce(f.swept_at, clock_timestamp()),
           deleted_at = CASE WHEN f.swept_at IS NOT NULL THEN clock_timestamp() END,
           claimed_at = NULL
     WHERE f.key = p_key AND f.claimed_at IS NOT NULL AND f.deleted_at IS NULL AND NOT f.in_use
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM x)
$fn$;

-- Ops (COA Reports): lock a campaign's details for the lab, or reopen them.
-- Exclusive on the campaign's details lock, so every save either committed
-- before the lock (and is in what the organizers export) or is refused.
CREATE OR REPLACE FUNCTION storefront.set_coa_details_locked(p_group_buy_id bigint, p_locked boolean, p_actor text)
RETURNS TABLE (changed boolean, locked_at timestamptz, locked_by text)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_actor   text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_row     storefront.campaign_coa_details_locks%ROWTYPE;
  v_coa     bigint;
  v_details bigint;
BEGIN
  IF p_locked IS NULL THEN
    RAISE EXCEPTION 'Say whether to lock or reopen the COA details.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.group_buys g WHERE g.id = p_group_buy_id) THEN
    RAISE EXCEPTION 'That campaign no longer exists. Reload the page.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('coa_details_' || p_group_buy_id, 42070));

  SELECT * INTO v_row FROM storefront.campaign_coa_details_locks l WHERE l.group_buy_id = p_group_buy_id;
  IF FOUND = p_locked THEN
    -- already as asked (another tab): the page re-reads
    RETURN QUERY SELECT false, v_row.locked_at, v_row.locked_by;
    RETURN;
  END IF;

  SELECT count(*) FILTER (WHERE storefront.order_has_coa(o.id)),
         count(*) FILTER (WHERE storefront.order_has_coa(o.id) AND d.order_id IS NOT NULL)
    INTO v_coa, v_details
    FROM storefront.orders o
    LEFT JOIN storefront.order_coa_details d ON d.order_id = o.id
   WHERE o.group_buy_id = p_group_buy_id AND o.status <> 'cancelled';

  IF p_locked THEN
    INSERT INTO storefront.campaign_coa_details_locks (group_buy_id, locked_by)
    VALUES (p_group_buy_id, v_actor)
    RETURNING * INTO v_row;
  ELSE
    DELETE FROM storefront.campaign_coa_details_locks l WHERE l.group_buy_id = p_group_buy_id;
    v_row := NULL;
  END IF;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.campaign_coa_details_locks', p_group_buy_id::text,
          CASE WHEN p_locked THEN 'coa_details_locked' ELSE 'coa_details_reopened' END, v_actor, NULL,
          jsonb_build_object('ordersWithCoa', v_coa, 'ordersWithDetails', v_details));

  RETURN QUERY SELECT true, v_row.locked_at, v_row.locked_by;
END
$fn$;

REVOKE EXECUTE ON FUNCTION storefront.order_coa_details_save(uuid, text, text, text, text, text, text, int, int, int) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.set_coa_details_locked(bigint, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_coa_details_guard(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_coa_logo_reserve(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.coa_logo_files_claim(int) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.coa_logo_file_swept(text) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_storefront') THEN
    GRANT EXECUTE ON FUNCTION storefront.order_coa_details_save(uuid, text, text, text, text, text, text, int, int, int) TO p2_storefront;
    GRANT EXECUTE ON FUNCTION storefront.order_coa_logo_reserve(uuid, text) TO p2_storefront;
    GRANT EXECUTE ON FUNCTION storefront.coa_logo_files_claim(int), storefront.coa_logo_file_swept(text) TO p2_storefront;
    GRANT SELECT, UPDATE ON storefront.coa_logo_files TO p2_storefront;
    GRANT SELECT ON storefront.order_coa_details, storefront.campaign_coa_details_locks TO p2_storefront;
    -- the account-deletion scrub drops a deleted member's details once their order is finished
    GRANT DELETE ON storefront.order_coa_details TO p2_storefront;
  END IF;
END $$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790107200_order_coa_details.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790107200_order_coa_details.sql');
