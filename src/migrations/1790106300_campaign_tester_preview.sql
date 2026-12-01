-- A campaign can be shown to TESTERS ONLY on p2collective.app.
--
-- Ian, 2026-12-01: "is it possible for the purposes of testing without
-- having customer interference to either temporarily restrict everyone
-- except myself and Paige from seeing the group buys OR create a group buy
-- only myself and Paige can see", then "Yes, build it". Until now a campaign
-- was all-or-nothing: `campaign_settings.published` shows it to every
-- signed-in member, and the per-member Group buys switch (1790103500) is a
-- veto set one member at a time.
--
-- The design is fail-closed. A campaign in tester preview is NOT published:
--   * campaign_settings.tester_preview — true while the campaign is shown to
--     the testers and nobody else. CHECK campaign_settings_preview_unpublished
--     keeps it apart from `published` for every writer, so every reader that
--     knows only `published` (the public landing page, the COA library, an
--     older storefront build, anything written later without thinking of
--     this) keeps hiding the campaign. Only the storefront's campaign reads
--     and order placement look at the preview flag, and only for a member on
--     the tester list (p2collective-app lib/campaigns/visibility.ts).
--   * storefront.campaign_testers — the members who see a campaign in tester
--     preview. One list for every campaign (the organizers themselves), keyed
--     by the Neon Auth user id. Being a tester grants nothing else: the
--     Group buys switch still closes the section to a tester, an order still
--     needs an open campaign, and a published campaign reads the same for
--     everyone.
--
-- A campaign is therefore in exactly one of three states:
--   hidden   published = false, tester_preview = false   nobody
--   testers  published = false, tester_preview = true    the tester list
--   members  published = true,  tester_preview = false   every signed-in member
--
-- set_campaign_visibility(group buy, state, actor) is the ONLY writer of both
-- flags (it replaces the Campaign Setup action that flipped `published`):
--   * the settings row is read FOR UPDATE, so two clicks queue;
--   * 'testers' and 'members' need an active payment option, as publishing
--     always did, and the campaign KEEPS one while it is shown to anyone:
--     the constraint trigger of 1790100900 now protects a campaign in
--     tester preview exactly as a published one, for every writer (it
--     locks the settings row first, so a retirement and a visibility
--     change queue behind each other); 'testers' also needs someone on
--     the tester list;
--   * every refusal RAISEs a plain sentence; a move to the state the campaign
--     is already in writes nothing and answers changed = false;
--   * a change is audited (`campaign_visibility`, old → new state).
-- Orders placed during a preview are real orders: they take order numbers,
-- import into Ops and count in the campaign. Hiding the campaign again
-- leaves them visible and payable to whoever placed them, like any order of
-- an unpublished campaign.
--
-- add_campaign_tester(email, actor) / remove_campaign_tester(member, actor):
-- the member is found by the email of their p2collective.app account
-- (neon_auth."user"); audit rows carry the member id, never the email.
-- Owner-only, like every Campaign Setup write: the storefront reads the
-- table and the column and never writes them; the P2 Seller Portal role has
-- no grant on any of this.

ALTER TABLE storefront.campaign_settings
  ADD COLUMN IF NOT EXISTS tester_preview BOOLEAN NOT NULL DEFAULT false;

DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'campaign_settings_preview_unpublished'
      AND conrelid = 'storefront.campaign_settings'::regclass
  ) THEN
    ALTER TABLE storefront.campaign_settings
      ADD CONSTRAINT campaign_settings_preview_unpublished CHECK (NOT (published AND tester_preview));
  END IF;
END
$do$;

COMMENT ON COLUMN storefront.campaign_settings.tester_preview IS
  'True: shown on p2collective.app to storefront.campaign_testers only. Never true together with published. Written only by storefront.set_campaign_visibility().';

-- A campaign shown to ANYONE keeps an active payment option (1790100900
-- covered `published` only): testers would otherwise be shown a campaign
-- they cannot pay. Same function, same lock on the settings row; the
-- settings trigger now also fires when tester_preview is written.
CREATE OR REPLACE FUNCTION storefront.assert_published_has_active_option() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  gb BIGINT := COALESCE(NEW.group_buy_id, OLD.group_buy_id);
  pub BOOLEAN;
  pre BOOLEAN;
BEGIN
  SELECT cs.published, cs.tester_preview INTO pub, pre
  FROM storefront.campaign_settings cs WHERE cs.group_buy_id = gb FOR UPDATE;
  IF (COALESCE(pub, false) OR COALESCE(pre, false))
     AND NOT EXISTS (SELECT 1 FROM storefront.campaign_payment_options o WHERE o.group_buy_id = gb AND o.active) THEN
    RAISE EXCEPTION 'campaign % is % and would be left with no active payment option', gb,
      CASE WHEN COALESCE(pub, false) THEN 'published' ELSE 'shown to testers' END
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_published_needs_active_option';
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS published_needs_active_option ON storefront.campaign_settings;
CREATE CONSTRAINT TRIGGER published_needs_active_option
  AFTER INSERT OR UPDATE OF published, tester_preview ON storefront.campaign_settings
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW EXECUTE FUNCTION storefront.assert_published_has_active_option();

CREATE TABLE IF NOT EXISTS storefront.campaign_testers (
  auth_user_id UUID PRIMARY KEY,
  added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  added_by     TEXT NOT NULL CHECK (btrim(added_by) <> '')
);

COMMENT ON TABLE storefront.campaign_testers IS
  'Members who see a campaign in tester preview (campaign_settings.tester_preview). Written only by add_campaign_tester / remove_campaign_tester.';

CREATE OR REPLACE FUNCTION storefront.set_campaign_visibility(
  p_group_buy_id bigint, p_state text, p_actor text
)
RETURNS TABLE (group_buy_id bigint, state text, changed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_state     text := lower(btrim(coalesce(p_state, '')));
  v_actor     text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_published boolean;
  v_preview   boolean;
  v_old       text;
BEGIN
  IF v_state NOT IN ('hidden', 'testers', 'members') THEN
    RAISE EXCEPTION 'Pick who sees the campaign: nobody, testers only, or every member.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:state';
  END IF;

  SELECT cs.published, cs.tester_preview INTO v_published, v_preview
  FROM storefront.campaign_settings cs
  WHERE cs.group_buy_id = p_group_buy_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Save this campaign''s setup first.'
      USING ERRCODE = 'no_data_found';
  END IF;
  v_old := CASE WHEN v_published THEN 'members' WHEN v_preview THEN 'testers' ELSE 'hidden' END;

  IF v_state = v_old THEN
    RETURN QUERY SELECT p_group_buy_id, v_old, false;
    RETURN;
  END IF;

  IF v_state <> 'hidden' AND NOT EXISTS (
    SELECT 1 FROM storefront.campaign_payment_options po
    WHERE po.group_buy_id = p_group_buy_id AND po.active
  ) THEN
    RAISE EXCEPTION 'Add at least one active payment option first: nobody could pay otherwise.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF v_state = 'testers' AND NOT EXISTS (
    SELECT 1 FROM storefront.campaign_testers t
    JOIN neon_auth."user" u ON u.id = t.auth_user_id
  ) THEN
    RAISE EXCEPTION 'Add at least one tester first: nobody would see the campaign.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  UPDATE storefront.campaign_settings cs
     SET published = (v_state = 'members'),
         tester_preview = (v_state = 'testers')
   WHERE cs.group_buy_id = p_group_buy_id;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.campaign_settings', p_group_buy_id::text, 'campaign_visibility', v_actor,
          jsonb_build_object('state', v_old),
          jsonb_build_object('state', v_state));

  RETURN QUERY SELECT p_group_buy_id, v_state, true;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.add_campaign_tester(p_email text, p_actor text)
RETURNS TABLE (auth_user_id text, changed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_ids   uuid[];
  v_rows  integer;
BEGIN
  IF v_email = '' THEN
    RAISE EXCEPTION 'Enter the email the tester signs in to p2collective.app with.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:email';
  END IF;
  SELECT array_agg(u.id) INTO v_ids FROM neon_auth."user" u WHERE lower(btrim(u.email)) = v_email;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'No p2collective.app account uses that email. The tester signs up there first.'
      USING ERRCODE = 'no_data_found', HINT = 'field:email';
  END IF;
  IF array_length(v_ids, 1) > 1 THEN
    RAISE EXCEPTION 'More than one p2collective.app account uses that email; nothing was added.'
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:email';
  END IF;

  INSERT INTO storefront.campaign_testers (auth_user_id, added_by)
  VALUES (v_ids[1], v_actor)
  -- by constraint name: a bare column would be ambiguous with the OUT column
  ON CONFLICT ON CONSTRAINT campaign_testers_pkey DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows > 0 THEN
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
    VALUES ('storefront.campaign_testers', v_ids[1]::text, 'campaign_tester_added', v_actor,
            NULL, jsonb_build_object('tester', true));
  END IF;

  RETURN QUERY SELECT v_ids[1]::text, v_rows > 0;
END
$fn$;

CREATE OR REPLACE FUNCTION storefront.remove_campaign_tester(p_auth_user_id text, p_actor text)
RETURNS TABLE (auth_user_id text, changed boolean)
LANGUAGE plpgsql AS $fn$
DECLARE
  v_key   text := lower(btrim(coalesce(p_auth_user_id, '')));
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'admin');
  v_id    uuid;
BEGIN
  DELETE FROM storefront.campaign_testers t
   WHERE t.auth_user_id::text = v_key
  RETURNING t.auth_user_id INTO v_id;
  IF v_id IS NULL THEN
    RETURN;   -- not on the list (already removed in another tab): the page re-reads
  END IF;

  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('storefront.campaign_testers', v_id::text, 'campaign_tester_removed', v_actor,
          jsonb_build_object('tester', true), NULL);

  RETURN QUERY SELECT v_id::text, true;
END
$fn$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790106300_campaign_tester_preview.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790106300_campaign_tester_preview.sql');
