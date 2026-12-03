-- Campaign images (Ian, 2026-12-02: "an image on the group buy card when it
-- appears to customers on the home screen ... the group buy page itself
-- would look nicer with a banner image and each of the products can have an
-- image as well. These images will be different for each buy and we want
-- the capability for the image to be static or a small mp4 loop").
--
-- Three slots per storefront campaign, each a still image (JPEG, PNG, WebP)
-- or a short loop (MP4, WebM). Movement comes only as a video, which the
-- storefront can pause off screen and hold still for members who ask for
-- reduced motion; GIF is not taken, and the storefront refuses an animated
-- WebP or PNG from its bytes (this database never sees the bytes):
--   * card    — on the campaign's card on Home and Group buys (and the
--               landing page's card layout)
--   * banner  — across the top of the campaign page
--   * product — beside each line, one per group_buy_products line
-- All three live in storefront.campaign_media_slots: one row per filled
-- slot (one card and one banner per campaign, one image per line; a
-- product row is bound to its campaign by the line's (id, group_buy_id)
-- key). They are NOT columns of campaign_settings: that row's BEFORE UPDATE
-- trigger stamps updated_at, the version the Storefront details form saves
-- against, so an image saved there would make an unsaved details edit in
-- another tab stale. campaign_settings.hero_media_id (1790100000) stays as
-- it is: never written, and no reader after this file.
--
-- The files live in the p2collective-media Spaces bucket like the sellers'
-- art: public-read under a random key, served through the CDN. UI Bakery
-- cannot sign a Spaces upload, and no secret is shared between the two
-- apps, so an upload is a ONE-TIME TICKET:
--   1. Ops (Campaign Setup) asks campaign_media_ticket() for a ticket naming
--      one slot of one campaign; the plain token goes back to that page once,
--      only its sha256 is kept, and it can be claimed for 15 minutes. Ops
--      mints a new ticket for every attempt.
--   2. The Ops page sends the file to p2collective.app with the token. The
--      storefront CLAIMS the ticket first (campaign_media_ticket_claim: one
--      claim per ticket, so a second request carrying it reads and stores
--      nothing), then checks the file's real type and size from its bytes,
--      stores it under campaigns/<campaign>/<slot>/<uuid>.<ext> and calls
--      attach_campaign_media().
--   3. attach_campaign_media() fills the slot within 10 minutes of the claim:
--      it consumes the ticket under its row lock, refuses a type, size, key
--      or pixel size outside the rules below (the database enforces them,
--      not only the storefront's own checks), records the media row, points
--      the slot at it and writes the audit row under the name of the Ops user
--      who asked for the ticket.
-- clear_campaign_media() empties a slot (Ops, audited) and first revokes
-- every unused ticket for it, so an upload still in flight when the image
-- was removed cannot put it back (the claim, the attach and the revoke meet
-- on the ticket's row lock, whichever comes first). attach and clear are the
-- only writers of campaign_media_slots.
--
-- Ticket minting and clearing stay owner-only (Ops connects as the owner);
-- the claim and the attach run as their owner and are granted to the
-- least-privilege storefront role when it exists (1790101500), like the
-- seller media functions of 1790101700.

ALTER TYPE storefront.media_kind ADD VALUE IF NOT EXISTS 'campaign_card';
ALTER TYPE storefront.media_kind ADD VALUE IF NOT EXISTS 'campaign_banner';
ALTER TYPE storefront.media_kind ADD VALUE IF NOT EXISTS 'campaign_product';

CREATE TABLE IF NOT EXISTS storefront.campaign_media_slots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_buy_id BIGINT NOT NULL REFERENCES storefront.campaign_settings(group_buy_id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK (slot IN ('card', 'banner', 'product')),
  group_buy_product_id BIGINT,
  media_id BIGINT NOT NULL REFERENCES storefront.media(id),
  set_by TEXT NOT NULL,
  set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT campaign_media_slots_line_fkey FOREIGN KEY (group_buy_product_id, group_buy_id)
    REFERENCES public.group_buy_products (id, group_buy_id) ON DELETE CASCADE,
  CONSTRAINT campaign_media_slots_line CHECK ((slot = 'product') = (group_buy_product_id IS NOT NULL))
);
-- one card and one banner per campaign; one image per line
CREATE UNIQUE INDEX IF NOT EXISTS campaign_media_slots_campaign_slot
  ON storefront.campaign_media_slots (group_buy_id, slot) WHERE slot <> 'product';
CREATE UNIQUE INDEX IF NOT EXISTS campaign_media_slots_line
  ON storefront.campaign_media_slots (group_buy_product_id) WHERE slot = 'product';

CREATE TABLE IF NOT EXISTS storefront.campaign_media_tickets (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  group_buy_id BIGINT NOT NULL REFERENCES storefront.campaign_settings(group_buy_id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK (slot IN ('card', 'banner', 'product')),
  group_buy_product_id BIGINT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the last moment the ticket can be CLAIMED
  expires_at TIMESTAMPTZ NOT NULL,
  -- the storefront took it for one request (before reading the file)
  claimed_at TIMESTAMPTZ,
  used_at TIMESTAMPTZ,
  media_id BIGINT REFERENCES storefront.media(id),
  -- set by clear_campaign_media on every unused ticket of the slot it empties
  revoked_at TIMESTAMPTZ,
  CONSTRAINT campaign_media_tickets_line_fkey FOREIGN KEY (group_buy_product_id, group_buy_id)
    REFERENCES public.group_buy_products (id, group_buy_id) ON DELETE CASCADE,
  CONSTRAINT campaign_media_tickets_line CHECK ((slot = 'product') = (group_buy_product_id IS NOT NULL)),
  CONSTRAINT campaign_media_tickets_used CHECK ((used_at IS NULL) = (media_id IS NULL)),
  CONSTRAINT campaign_media_tickets_used_after_claim CHECK (used_at IS NULL OR claimed_at IS NOT NULL),
  CONSTRAINT campaign_media_tickets_used_or_revoked CHECK (used_at IS NULL OR revoked_at IS NULL)
);

-- The byte cap of one file in one slot; NULL = a type no slot takes.
-- p2collective-app lib/campaigns/media-rules.ts mirrors these numbers so it
-- refuses before storing anything; this is the rule.
CREATE OR REPLACE FUNCTION storefront.campaign_media_max_bytes(p_slot text, p_mime text)
RETURNS bigint
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_slot NOT IN ('card', 'banner', 'product') THEN NULL
    WHEN p_mime IN ('image/jpeg', 'image/png', 'image/webp') THEN 2097152                       -- 2 MB
    WHEN p_mime IN ('video/mp4', 'video/webm') THEN
      CASE p_slot WHEN 'product' THEN 4194304 ELSE 8388608 END                                   -- 4 MB / 8 MB
  END
$fn$;

CREATE OR REPLACE FUNCTION storefront.campaign_media_ticket(p_group_buy_id bigint, p_slot text, p_line_id bigint, p_actor text)
RETURNS text
LANGUAGE plpgsql AS $fn$
DECLARE
  v_slot  text := lower(btrim(coalesce(p_slot, '')));
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_token text;
BEGIN
  IF v_slot NOT IN ('card', 'banner', 'product') THEN
    RAISE EXCEPTION 'Pick the card image, the banner or a product to add an image to.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:slot';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storefront.campaign_settings cs WHERE cs.group_buy_id = p_group_buy_id) THEN
    RAISE EXCEPTION 'Save the storefront details (the code) before adding images.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_slot = 'product' THEN
    IF p_line_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.group_buy_products gbp WHERE gbp.id = p_line_id AND gbp.group_buy_id = p_group_buy_id
    ) THEN
      RAISE EXCEPTION 'That product is not a line of this campaign any more. Reload the page.'
        USING ERRCODE = 'no_data_found';
    END IF;
  ELSIF p_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only a product image names a product.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- the slot's lock, shared with clear_campaign_media: a ticket is either
  -- minted before a removal (which then revokes it) or after it (an upload
  -- started after the removal stands), never unseen beside one
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'campaign_media_' || p_group_buy_id || ':' || v_slot || ':' || CASE WHEN v_slot = 'product' THEN p_line_id ELSE 0 END, 42050));

  -- tickets a day past their end are forgotten (the audit rows keep what was attached)
  DELETE FROM storefront.campaign_media_tickets t WHERE t.expires_at < now() - interval '1 day';

  -- 244 random bits; only the hash is kept
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO storefront.campaign_media_tickets (token_sha256, group_buy_id, slot, group_buy_product_id, created_by, expires_at)
  VALUES (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_group_buy_id, v_slot,
          CASE WHEN v_slot = 'product' THEN p_line_id END, v_actor, now() + interval '15 minutes');
  RETURN v_token;
END
$fn$;

-- Take a live ticket for ONE request, before the file is read or stored:
-- what it may attach, or no row when it is unknown, already claimed, used,
-- revoked or past its claiming window.
CREATE OR REPLACE FUNCTION storefront.campaign_media_ticket_claim(p_token text)
RETURNS TABLE (group_buy_id bigint, slot text, group_buy_product_id bigint)
LANGUAGE sql VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
  UPDATE storefront.campaign_media_tickets t
     SET claimed_at = now()
   WHERE t.token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     AND t.claimed_at IS NULL
     AND t.used_at IS NULL
     AND t.revoked_at IS NULL
     AND t.expires_at > now()
  RETURNING t.group_buy_id, t.slot, t.group_buy_product_id
$fn$;

CREATE OR REPLACE FUNCTION storefront.attach_campaign_media(p_token text, p_spaces_key text, p_mime text, p_bytes bigint, p_width int, p_height int)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, storefront
AS $fn$
DECLARE
  t       storefront.campaign_media_tickets%ROWTYPE;
  v_ext   text;
  v_max   bigint;
  v_dir   text;
  v_media bigint;
  v_old   bigint;
BEGIN
  SELECT * INTO t FROM storefront.campaign_media_tickets x
   WHERE x.token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   FOR UPDATE;
  IF FOUND AND t.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'This image was removed in Ops while the file was uploading. Pick it again if it should still show.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- a file is attached only by the request that claimed the ticket, within 10 minutes of the claim
  IF NOT FOUND OR t.used_at IS NOT NULL OR t.claimed_at IS NULL OR t.claimed_at <= now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'This upload has expired or was already used. Pick the file again in Ops.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- the extension each accepted type must carry in its key
  v_ext := CASE p_mime
    WHEN 'image/jpeg' THEN 'jpg'
    WHEN 'image/png'  THEN 'png'
    WHEN 'image/webp' THEN 'webp'
    WHEN 'video/mp4'  THEN 'mp4'
    WHEN 'video/webm' THEN 'webm'
  END;
  v_max := storefront.campaign_media_max_bytes(t.slot, p_mime);
  IF v_ext IS NULL OR v_max IS NULL THEN
    RAISE EXCEPTION 'Upload a JPEG, PNG or WebP image, or an MP4 or WebM loop.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_bytes IS NULL OR p_bytes <= 0 OR p_bytes > v_max THEN
    RAISE EXCEPTION '%', format('Keep this file under %s MB.', v_max / 1048576)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (p_width IS NOT NULL AND (p_width < 1 OR p_width > 8192))
     OR (p_height IS NOT NULL AND (p_height < 1 OR p_height > 8192)) THEN
    RAISE EXCEPTION 'Keep the image under 8192 pixels on each side.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- campaigns/<campaign>/<card|banner|product-<line>>/<uuid>.<ext>, exactly
  v_dir := CASE t.slot WHEN 'product' THEN 'product-' || t.group_buy_product_id ELSE t.slot END;
  IF p_spaces_key IS NULL
     OR p_spaces_key !~ ('^campaigns/' || t.group_buy_id || '/' || v_dir
                         || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.' || v_ext || '$') THEN
    RAISE EXCEPTION 'media key does not match the campaign, slot and type' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO storefront.media (owner_auth_user_id, kind, spaces_key, mime, bytes, width, height)
  VALUES (NULL, ('campaign_' || t.slot)::storefront.media_kind, p_spaces_key, p_mime, p_bytes, p_width, p_height)
  RETURNING id INTO v_media;

  -- what the slot held (for the audit row); the ticket's composite key already ties a line to the campaign
  SELECT s.media_id INTO v_old FROM storefront.campaign_media_slots s
   WHERE s.group_buy_id = t.group_buy_id AND s.slot = t.slot
     AND s.group_buy_product_id IS NOT DISTINCT FROM t.group_buy_product_id
   FOR UPDATE;
  IF t.slot = 'product' THEN
    INSERT INTO storefront.campaign_media_slots (group_buy_id, slot, group_buy_product_id, media_id, set_by)
    VALUES (t.group_buy_id, t.slot, t.group_buy_product_id, v_media, t.created_by)
    ON CONFLICT (group_buy_product_id) WHERE slot = 'product' DO UPDATE
      SET media_id = EXCLUDED.media_id, set_by = EXCLUDED.set_by, set_at = now();
  ELSE
    INSERT INTO storefront.campaign_media_slots (group_buy_id, slot, group_buy_product_id, media_id, set_by)
    VALUES (t.group_buy_id, t.slot, NULL, v_media, t.created_by)
    ON CONFLICT (group_buy_id, slot) WHERE slot <> 'product' DO UPDATE
      SET media_id = EXCLUDED.media_id, set_by = EXCLUDED.set_by, set_at = now();
  END IF;

  UPDATE storefront.campaign_media_tickets SET used_at = now(), media_id = v_media WHERE id = t.id;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.campaign_settings', t.group_buy_id::text, 'campaign_media_set', t.created_by,
          CASE WHEN v_old IS NULL THEN NULL ELSE jsonb_build_object('slot', t.slot, 'media_id', v_old) END,
          jsonb_build_object('slot', t.slot, 'group_buy_product_id', t.group_buy_product_id, 'media_id', v_media,
                             'key', p_spaces_key, 'mime', p_mime, 'bytes', p_bytes));
  RETURN v_media;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.clear_campaign_media(p_group_buy_id bigint, p_slot text, p_line_id bigint, p_actor text)
RETURNS TABLE (changed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_slot  text := lower(btrim(coalesce(p_slot, '')));
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_old   bigint;
BEGIN
  IF v_slot NOT IN ('card', 'banner', 'product') THEN
    RAISE EXCEPTION 'Pick the card image, the banner or a product to remove the image from.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:slot';
  END IF;
  -- Removing means "no image": an upload for this slot still in flight (another
  -- tab) must not put one back. The slot's lock comes first (shared with
  -- minting: a ticket being minted is committed before the revoke below reads
  -- the tickets). Then the tickets are revoked as their own statement: a claim
  -- or an attach holding a ticket's row lock is waited for (an attach that
  -- committed leaves it used, and the DELETE below, a fresh statement, sees
  -- the slot it filled); a claim or an attach that comes later finds the
  -- ticket revoked.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'campaign_media_' || p_group_buy_id || ':' || v_slot || ':' || CASE WHEN v_slot = 'product' THEN coalesce(p_line_id, 0) ELSE 0 END, 42050));
  UPDATE storefront.campaign_media_tickets t
     SET revoked_at = now()
   WHERE t.group_buy_id = p_group_buy_id AND t.slot = v_slot
     AND (v_slot <> 'product' OR t.group_buy_product_id = p_line_id)
     AND t.used_at IS NULL AND t.revoked_at IS NULL;
  DELETE FROM storefront.campaign_media_slots s
   WHERE s.group_buy_id = p_group_buy_id AND s.slot = v_slot
     AND (v_slot <> 'product' OR s.group_buy_product_id = p_line_id)
  RETURNING s.media_id INTO v_old;

  IF v_old IS NULL THEN
    RETURN QUERY SELECT false;   -- nothing there (removed in another tab): the page re-reads
    RETURN;
  END IF;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.campaign_settings', p_group_buy_id::text, 'campaign_media_cleared', v_actor,
          jsonb_build_object('slot', v_slot, 'group_buy_product_id', CASE WHEN v_slot = 'product' THEN p_line_id END, 'media_id', v_old),
          NULL);
  RETURN QUERY SELECT true;
END
$fn$;

REVOKE EXECUTE ON FUNCTION storefront.campaign_media_ticket(bigint, text, bigint, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.clear_campaign_media(bigint, text, bigint, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.campaign_media_ticket_claim(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.attach_campaign_media(text, text, text, bigint, int, int) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_storefront') THEN
    GRANT EXECUTE ON FUNCTION storefront.campaign_media_ticket_claim(text) TO p2_storefront;
    GRANT EXECUTE ON FUNCTION storefront.attach_campaign_media(text, text, text, bigint, int, int) TO p2_storefront;
    GRANT SELECT ON storefront.campaign_media_slots TO p2_storefront;
  END IF;
END $$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790106700_campaign_media.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790106700_campaign_media.sql');
