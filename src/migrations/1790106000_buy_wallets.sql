-- 1790106000: every wallet of ours is a row in public.wallets, and a buy's
-- crypto payment option points at one (Ian 2026-11-30, "Yes, build it", on
-- the plan that followed 1790105800 per-buy receiving wallets).
--
-- 1790105800 made Ops verify a storefront order's payment against the
-- wallet its payment option named. Those option addresses were typed into
-- Campaign Setup and were not rows here, so every reader keyed on
-- public.wallets missed them: Reconciliation's rail cards (balance and drift),
-- Financials' wallet coverage, the Planner's wallet pool, and the wallet
-- pickers for vendor sends and refunds. And Settings copied ANY edited
-- eth/sol/base wallet row into the app_settings key base44 and manual orders
-- verify against.
--
-- Now:
--   * wallets.is_default marks the ONE wallet per network that base44,
--     pasted and manual orders are checked against (the old Settings
--     wallets). app_settings.<chain>_wallet_address mirrors it, written only
--     by the wallets trigger below; a direct write that disagrees is refused.
--   * A wallet is one (network, address); EVM addresses compare
--     case-insensitively. Its network never changes, and its address is set
--     once and never edited or cleared: its snapshots, the payments that
--     landed in it, the rail cards that name it and the `ours` list belong
--     to that address, so a new address is a new wallet (made the default
--     if it should be). It cannot be retired while an ACTIVE option points
--     at it. A default wallet cannot be retired or removed; another wallet
--     is made the default instead (set_default_wallet).
--   * campaign_payment_options.wallet_id: required on a crypto option, NULL
--     on a cash one, the wallet on the option's own network, active when the
--     option is. The option's address is copied from it (a writer that
--     passes only an address gets the matching wallet, or a refusal when the
--     address is not one of ours). Immutable with the rest of the option's
--     identity.
--   * The wallet writers the app calls (add_receiving_wallet,
--     set_default_wallet, set_wallet_active, set_wallet_address) serialise
--     on advisory lock 42005, refuse with plain sentences and audit every
--     change. Adding or retiring an EVM wallet acts on its ETH and Base rows
--     together (one address is one account on both, as the order rule in
--     1790105800 already assumes); making one the default does too.

-- ---------------------------------------------------------------------------
-- A. Default wallets and wallet shape
-- ---------------------------------------------------------------------------

ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;

-- The default on each network: the row whose address Settings holds (today
-- the one row on that chain); else the ONLY row on that chain (a fresh
-- setup, address NULL or adopted from Settings); else a new empty row when
-- the chain has none. Anything ambiguous aborts the migration.
DO $$
DECLARE
  c text;
  v_set text;
  v_n int;
  v_id bigint;
  v_addr text;
BEGIN
  FOREACH c IN ARRAY ARRAY['eth', 'base', 'sol'] LOOP
    IF EXISTS (SELECT 1 FROM public.wallets w WHERE w.chain::text = c AND w.is_default) THEN
      CONTINUE;
    END IF;
    SELECT NULLIF(btrim(s.value), '') INTO v_set FROM public.app_settings s WHERE s.key = c || '_wallet_address';
    IF v_set IS NOT NULL THEN
      SELECT w.id INTO v_id
      FROM public.wallets w
      WHERE w.chain::text = c AND w.address IS NOT NULL
        AND (CASE WHEN c IN ('eth', 'base') THEN lower(btrim(w.address)) = lower(v_set) ELSE btrim(w.address) = v_set END)
      ORDER BY w.id LIMIT 1;
      IF FOUND THEN
        UPDATE public.wallets w SET is_default = true, active = true WHERE w.id = v_id;
        CONTINUE;
      END IF;
    END IF;
    SELECT count(*) INTO v_n FROM public.wallets w WHERE w.chain::text = c;
    IF v_n = 0 THEN
      INSERT INTO public.wallets (name, chain, address, active, is_default)
      VALUES (upper(c) || ' Wallet', c::wallet_chain, v_set, true, true);
    ELSIF v_n = 1 THEN
      SELECT w.id, w.address INTO v_id, v_addr FROM public.wallets w WHERE w.chain::text = c;
      IF v_addr IS NOT NULL AND v_set IS NOT NULL THEN
        RAISE EXCEPTION '1790106000: the % wallet row and the Settings % wallet disagree; fix one first', c, c;
      END IF;
      UPDATE public.wallets w SET is_default = true, active = true, address = COALESCE(w.address, v_set) WHERE w.id = v_id;
    ELSE
      RAISE EXCEPTION '1790106000: several % wallet rows and none is the Settings % wallet; mark one is_default by hand first', c, c;
    END IF;
  END LOOP;
END $$;

-- From here Settings mirrors the defaults exactly (the guard below holds it).
INSERT INTO public.app_settings (key, value, updated_at)
SELECT w.chain::text || '_wallet_address', COALESCE(w.address, ''), now()
FROM public.wallets w
WHERE w.is_default
ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value, updated_at = now()
  WHERE public.app_settings.value IS DISTINCT FROM EXCLUDED.value;

CREATE UNIQUE INDEX IF NOT EXISTS wallets_one_default_per_chain ON public.wallets (chain) WHERE is_default;

-- One EVM address is one account on ETH and on Base (the order rule in
-- 1790105800 checks an EVM option's address on both), so every EVM wallet
-- has a row on each network: create the missing twin of any existing one.
INSERT INTO public.wallets (name, chain, address, active, is_default)
SELECT w.name || ' · ' || CASE WHEN t.chain = 'eth' THEN 'ETH' ELSE 'Base' END
         || CASE WHEN EXISTS (SELECT 1 FROM public.wallets n
                              WHERE n.name = w.name || ' · ' || CASE WHEN t.chain = 'eth' THEN 'ETH' ELSE 'Base' END)
                 THEN ' #' || w.id ELSE '' END,
       t.chain::wallet_chain, w.address, w.active, false
FROM public.wallets w
CROSS JOIN LATERAL (SELECT CASE WHEN w.chain::text = 'eth' THEN 'base' ELSE 'eth' END AS chain) t
WHERE w.chain::text IN ('eth', 'base') AND w.address IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.wallets x
                  WHERE x.chain::text = t.chain AND x.address IS NOT NULL AND lower(x.address) = lower(w.address));

-- Sticky: a wallet that was EVER the default. An order checked against
-- "the default" may have paid an earlier one, so a rail card shows every
-- wallet that has been the default for such orders (wallet_integrity keeps
-- it set; nothing clears it).
ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS ever_default boolean NOT NULL DEFAULT false;
UPDATE public.wallets SET ever_default = true WHERE is_default AND NOT ever_default;

ALTER TABLE public.wallets
  ADD CONSTRAINT wallets_default_shape
  CHECK (NOT is_default OR (chain::text IN ('eth', 'base', 'sol') AND active));

ALTER TABLE public.wallets
  ADD CONSTRAINT wallets_address_format
  CHECK (address IS NULL
         OR (chain::text IN ('eth', 'base') AND address ~ '^0x[0-9a-fA-F]{40}$')
         OR (chain::text = 'sol' AND address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')
         OR (chain::text = 'fiat' AND address = btrim(address) AND address <> ''));

CREATE UNIQUE INDEX IF NOT EXISTS wallets_chain_address ON public.wallets
  -- enum comparison, not ::text (an enum's text cast is not immutable)
  (chain, (CASE WHEN chain IN ('eth', 'base') THEN lower(address) ELSE address END))
  WHERE address IS NOT NULL;

-- ---------------------------------------------------------------------------
-- B. Settings mirrors the default wallet, and only the default wallet
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.wallets_default_to_settings() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.app_settings (key, value, updated_at)
  VALUES (NEW.chain::text || '_wallet_address', COALESCE(NEW.address, ''), now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value, updated_at = now()
    WHERE public.app_settings.value IS DISTINCT FROM EXCLUDED.value;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wallets_default_to_settings() FROM PUBLIC;

DROP TRIGGER IF EXISTS wallets_default_to_settings ON public.wallets;
CREATE TRIGGER wallets_default_to_settings
  AFTER INSERT OR UPDATE OF address, is_default ON public.wallets
  FOR EACH ROW WHEN (NEW.is_default)
  EXECUTE FUNCTION public.wallets_default_to_settings();

CREATE OR REPLACE FUNCTION public.app_settings_wallet_from_wallets() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_chain text;
  v_addr text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key IN ('eth_wallet_address', 'base_wallet_address', 'sol_wallet_address') THEN
      RAISE EXCEPTION 'The % receiving wallet setting mirrors the default wallet and cannot be removed.', upper(split_part(OLD.key, '_', 1))
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RETURN OLD;
  END IF;
  -- renaming a wallet key away would remove the setting as surely as a delete
  IF TG_OP = 'UPDATE' AND NEW.key IS DISTINCT FROM OLD.key
     AND OLD.key IN ('eth_wallet_address', 'base_wallet_address', 'sol_wallet_address') THEN
    RAISE EXCEPTION 'The % receiving wallet setting mirrors the default wallet and cannot be renamed.', upper(split_part(OLD.key, '_', 1))
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NEW.key NOT IN ('eth_wallet_address', 'base_wallet_address', 'sol_wallet_address') THEN
    RETURN NEW;
  END IF;
  v_chain := split_part(NEW.key, '_', 1);
  SELECT COALESCE(w.address, '') INTO v_addr
  FROM public.wallets w
  WHERE w.chain::text = v_chain AND w.is_default;
  IF NOT FOUND OR btrim(COALESCE(NEW.value, '')) IS DISTINCT FROM v_addr THEN
    RAISE EXCEPTION 'The % receiving wallet is set in Settings → Receiving wallets (the default wallet), not here.', upper(v_chain)
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  NEW.value := v_addr;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.app_settings_wallet_from_wallets() FROM PUBLIC;

DROP TRIGGER IF EXISTS app_settings_wallet_from_wallets ON public.app_settings;
CREATE TRIGGER app_settings_wallet_from_wallets
  BEFORE INSERT OR UPDATE OR DELETE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.app_settings_wallet_from_wallets();

-- ---------------------------------------------------------------------------
-- C. Payment options point at a wallet
-- ---------------------------------------------------------------------------

ALTER TABLE storefront.campaign_payment_options
  ADD COLUMN IF NOT EXISTS wallet_id bigint REFERENCES public.wallets (id);

UPDATE storefront.campaign_payment_options c
SET wallet_id = w.id
FROM public.wallets w
WHERE c.wallet_id IS NULL
  AND c.rail::text IN ('eth', 'base', 'sol')
  AND w.chain::text = c.rail::text
  AND w.address IS NOT NULL
  AND (CASE WHEN w.chain::text IN ('eth', 'base') THEN lower(w.address) = lower(btrim(c.address))
            ELSE w.address = btrim(c.address) END);

DO $$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (SELECT 1 FROM storefront.campaign_payment_options c
             WHERE c.rail::text IN ('eth', 'base', 'sol') AND c.wallet_id IS NULL) THEN
    RAISE EXCEPTION '1790106000: a crypto payment option names an address that is not a wallets row; add it as a wallet first';
  END IF;
  -- what the option trigger demands from now on must already hold: an
  -- ACTIVE option's wallet is active, and an EVM one has an active row on
  -- the other EVM network too
  SELECT string_agg(c.id::text, ', ') INTO v_bad
  FROM storefront.campaign_payment_options c
  JOIN public.wallets w ON w.id = c.wallet_id
  WHERE c.active
    AND (NOT w.active
         OR (w.chain::text IN ('eth', 'base') AND NOT EXISTS (
               SELECT 1 FROM public.wallets t
               WHERE t.chain::text IN ('eth', 'base') AND t.chain <> w.chain AND t.active
                 AND t.address IS NOT NULL AND lower(t.address) = lower(w.address))));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '1790106000: active payment option(s) % point at a retired wallet or one without an active ETH / Base twin; reactivate the wallet rows or retire the options first', v_bad;
  END IF;
END $$;

ALTER TABLE storefront.campaign_payment_options
  ADD CONSTRAINT campaign_payment_options_wallet_shape
  CHECK ((rail::text = 'cash' AND wallet_id IS NULL)
         OR (rail::text IN ('eth', 'base', 'sol') AND wallet_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS campaign_payment_options_wallet_idx
  ON storefront.campaign_payment_options (wallet_id) WHERE wallet_id IS NOT NULL;

CREATE OR REPLACE FUNCTION storefront.payment_option_wallet() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  w public.wallets%ROWTYPE;
  tw public.wallets%ROWTYPE;
  v_typed text := NULLIF(btrim(COALESCE(NEW.address, '')), '');
BEGIN
  IF NEW.rail::text = 'cash' THEN
    IF NEW.wallet_id IS NOT NULL THEN
      RAISE EXCEPTION 'A cash option pays a handle, not one of our wallets.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NOT NEW.active THEN
    RETURN NEW;  -- retiring an option needs nothing from its wallet
  END IF;

  IF NEW.wallet_id IS NULL THEN
    -- a writer that passes only an address gets the matching wallet of ours
    SELECT * INTO w
    FROM public.wallets x
    WHERE x.chain::text = NEW.rail::text
      AND x.address IS NOT NULL
      AND (CASE WHEN x.chain::text IN ('eth', 'base') THEN lower(x.address) = lower(v_typed)
                ELSE x.address = v_typed END)
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That address is not one of our % wallets. Add it in Settings → Receiving wallets first, then pick it here.', upper(NEW.rail::text)
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
  ELSE
    -- FOR SHARE: the wallet's address and active flag cannot change under
    -- this option until it commits (the wallets trigger re-reads after)
    SELECT * INTO w FROM public.wallets x WHERE x.id = NEW.wallet_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That wallet no longer exists.'
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
    IF w.chain::text <> NEW.rail::text THEN
      RAISE EXCEPTION 'Wallet "%" is on %, not %. Pick a % wallet for this option.', w.name, upper(w.chain::text), upper(NEW.rail::text), upper(NEW.rail::text)
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
    IF w.address IS NULL THEN
      RAISE EXCEPTION 'Wallet "%" has no address.', w.name
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
    IF v_typed IS NOT NULL AND NOT (CASE WHEN w.chain::text IN ('eth', 'base') THEN lower(w.address) = lower(v_typed)
                                         ELSE w.address = v_typed END) THEN
      RAISE EXCEPTION 'The address given is not the address of wallet "%".', w.name
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:wallet_id';
    END IF;
  END IF;

  IF NEW.active AND NOT w.active THEN
    RAISE EXCEPTION 'Wallet "%" is retired. Reactivate it in Settings → Receiving wallets, or pick another.', w.name
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:wallet_id';
  END IF;

  -- an EVM option is paid on ETH or Base (1790105800), so its address must
  -- be a wallet of ours on BOTH networks, live while the option is
  IF w.chain::text IN ('eth', 'base') THEN
    SELECT * INTO tw
    FROM public.wallets t
    WHERE t.chain::text IN ('eth', 'base') AND t.chain <> w.chain
      AND t.address IS NOT NULL AND lower(t.address) = lower(w.address)
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Wallet "%" has no row on the other EVM network. Members may pay an ETH or Base option on either, so add the address as an ETH + Base wallet in Settings → Receiving wallets.', w.name
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:wallet_id';
    END IF;
    IF NEW.active AND NOT tw.active THEN
      RAISE EXCEPTION 'Wallet "%" is retired on %. Reactivate it in Settings → Receiving wallets, or pick another.', tw.name, upper(tw.chain::text)
        USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:wallet_id';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.wallet_id := w.id;
    NEW.address := w.address;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION storefront.payment_option_wallet() FROM PUBLIC;

DROP TRIGGER IF EXISTS payment_option_wallet ON storefront.campaign_payment_options;
CREATE TRIGGER payment_option_wallet
  BEFORE INSERT OR UPDATE OF active ON storefront.campaign_payment_options
  FOR EACH ROW EXECUTE FUNCTION storefront.payment_option_wallet();

-- the wallet joins the option's fixed identity (1790105800)
CREATE OR REPLACE FUNCTION storefront.payment_option_identity_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.group_buy_id IS DISTINCT FROM OLD.group_buy_id
     OR NEW.rail IS DISTINCT FROM OLD.rail
     OR NEW.token IS DISTINCT FROM OLD.token
     OR NEW.address IS DISTINCT FROM OLD.address
     OR NEW.wallet_id IS DISTINCT FROM OLD.wallet_id THEN
    RAISE EXCEPTION 'Payment option % cannot be changed in place — retire it and add a new one, so every order keeps the wallet it was told to pay.', OLD.id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION storefront.payment_option_identity_fixed() FROM PUBLIC;

DROP TRIGGER IF EXISTS payment_option_identity_fixed ON storefront.campaign_payment_options;
CREATE TRIGGER payment_option_identity_fixed
  BEFORE UPDATE OF group_buy_id, rail, token, address, wallet_id ON storefront.campaign_payment_options
  FOR EACH ROW EXECUTE FUNCTION storefront.payment_option_identity_fixed();

-- ---------------------------------------------------------------------------
-- D. What a wallet may not do, for every writer
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.wallet_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_n int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.ever_default := NEW.ever_default OR NEW.is_default;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- an on-chain wallet is never removed: payments checked against the
    -- default reach it through Settings, not a foreign key, and its address
    -- stays one of `ours` and on the rail cards (ever_default) for good
    IF OLD.chain::text IN ('eth', 'base', 'sol') THEN
      RAISE EXCEPTION 'Wallet "%" cannot be removed: its payments and balance history belong to it. Retire it instead.', OLD.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RETURN OLD;  -- a fiat wallet with history is kept by its foreign keys
  END IF;

  IF NEW.chain IS DISTINCT FROM OLD.chain THEN
    RAISE EXCEPTION 'A wallet''s network cannot change. Add the wallet on the other network instead.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  NEW.ever_default := OLD.ever_default OR NEW.is_default;  -- never cleared

  -- A wallet IS its address: its snapshots, the payments that landed in
  -- it, the rail cards that name it (ever_default) and the `ours` list all
  -- belong to that address. So an address is set once (a row created
  -- without one may get one) and never edited or cleared; a new address is
  -- a new wallet, made the default if it should be.
  IF NEW.address IS DISTINCT FROM OLD.address AND OLD.address IS NOT NULL THEN
    RAISE EXCEPTION 'Wallet "%" keeps its address: its balance history and payments belong to it. Add the new address as a wallet, then make it the default if it should be.', OLD.name
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:address';
  END IF;

  IF OLD.active AND NOT NEW.active THEN
    IF OLD.is_default THEN
      RAISE EXCEPTION 'Wallet "%" is the default % wallet for base44 and manual orders. Make another wallet the default before retiring it.', OLD.name, upper(OLD.chain::text)
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    -- an option on this row OR its EVM twin (an EVM option is paid on both)
    SELECT count(*) INTO v_n
    FROM storefront.campaign_payment_options c
    WHERE c.active AND c.wallet_id IN (SELECT public.wallet_with_twin(OLD.id));
    IF v_n > 0 THEN
      RAISE EXCEPTION 'Wallet "%" is still offered to members by % active payment option(s). Retire those in Campaign Setup first.', OLD.name, v_n
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.wallet_integrity() FROM PUBLIC;

DROP TRIGGER IF EXISTS wallet_integrity ON public.wallets;
CREATE TRIGGER wallet_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.wallet_integrity();

-- ---------------------------------------------------------------------------
-- E. The writers the app calls (lock 42005, plain-sentence refusals, audited)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.wallet_address_ok(p_chain text, p_address text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_chain IN ('eth', 'base') THEN p_address ~ '^0x[0-9a-fA-F]{40}$'
    WHEN p_chain = 'sol' THEN p_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
    ELSE false
  END
$$;

-- the wallet and, for an EVM wallet, its row on the other EVM network
CREATE OR REPLACE FUNCTION public.wallet_with_twin(p_wallet_id bigint) RETURNS SETOF bigint
LANGUAGE sql STABLE AS $$
  SELECT w.id FROM public.wallets w WHERE w.id = p_wallet_id
  UNION
  SELECT t.id
  FROM public.wallets w
  JOIN public.wallets t
    ON w.chain::text IN ('eth', 'base') AND t.chain::text IN ('eth', 'base')
   AND t.chain <> w.chain
   AND w.address IS NOT NULL AND lower(t.address) = lower(w.address)
  WHERE w.id = p_wallet_id
$$;

CREATE OR REPLACE FUNCTION public.add_receiving_wallet(p_name text, p_network text, p_address text, p_actor text)
RETURNS TABLE (id bigint, name text, chain text)
LANGUAGE plpgsql AS $$
DECLARE
  v_name text := btrim(COALESCE(p_name, ''));
  v_addr text := btrim(COALESCE(p_address, ''));
  v_chains text[];
  v_chain text;
  v_label text;
  v_row_name text;
  v_clash text;
  v_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(42005, 0);
  IF v_name = '' OR length(v_name) > 60 THEN
    RAISE EXCEPTION 'Give the wallet a name (up to 60 characters).'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:name';
  END IF;
  IF p_network = 'evm' THEN
    v_chains := ARRAY['eth', 'base'];
  ELSIF p_network = 'sol' THEN
    v_chains := ARRAY['sol'];
  ELSE
    RAISE EXCEPTION 'Pick the network: ETH + Base, or Solana.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:network';
  END IF;
  IF NOT public.wallet_address_ok(v_chains[1], v_addr) THEN
    RAISE EXCEPTION 'That is not a valid % address.', CASE WHEN p_network = 'evm' THEN 'ETH / Base' ELSE 'Solana' END
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;

  FOREACH v_chain IN ARRAY v_chains LOOP
    SELECT w.name INTO v_clash
    FROM public.wallets w
    WHERE w.chain::text = v_chain AND w.address IS NOT NULL
      AND (CASE WHEN v_chain IN ('eth', 'base') THEN lower(w.address) = lower(v_addr) ELSE w.address = v_addr END);
    IF FOUND THEN
      RAISE EXCEPTION 'That address is already the wallet "%".', v_clash
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
    END IF;
    v_label := CASE v_chain WHEN 'eth' THEN 'ETH' WHEN 'base' THEN 'Base' ELSE 'SOL' END;
    v_row_name := v_name || ' · ' || v_label;
    IF EXISTS (SELECT 1 FROM public.wallets w WHERE lower(w.name) = lower(v_row_name)) THEN
      RAISE EXCEPTION 'A wallet named "%" already exists. Pick another name.', v_row_name
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:name';
    END IF;
  END LOOP;

  FOREACH v_chain IN ARRAY v_chains LOOP
    v_label := CASE v_chain WHEN 'eth' THEN 'ETH' WHEN 'base' THEN 'Base' ELSE 'SOL' END;
    v_row_name := v_name || ' · ' || v_label;
    INSERT INTO public.wallets (name, chain, address, active, is_default)
    VALUES (v_row_name, v_chain::wallet_chain, v_addr, true, false)
    RETURNING wallets.id INTO v_id;
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
    VALUES ('wallets', v_id::text, 'wallet_added', p_actor,
            jsonb_build_object('name', v_row_name, 'chain', v_chain, 'address', v_addr));
    id := v_id; name := v_row_name; chain := v_chain;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.add_receiving_wallet(text, text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.set_default_wallet(p_wallet_id bigint, p_actor text)
RETURNS TABLE (id bigint, chain text)
LANGUAGE plpgsql AS $$
DECLARE
  w public.wallets%ROWTYPE;
  v_target bigint;
  v_old public.wallets%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(42005, 0);
  SELECT * INTO w FROM public.wallets x WHERE x.id = p_wallet_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That wallet no longer exists.' USING ERRCODE = 'no_data_found';
  END IF;
  IF w.chain::text NOT IN ('eth', 'base', 'sol') THEN
    RAISE EXCEPTION 'Only an ETH, Base or Solana wallet can be a default receiving wallet.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT w.active OR w.address IS NULL THEN
    RAISE EXCEPTION 'Wallet "%" is retired or has no address, so it cannot be the default.', w.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- the ETH and Base defaults move together, or not at all
  IF w.chain::text IN ('eth', 'base') AND (SELECT count(*) FROM public.wallet_with_twin(p_wallet_id)) < 2 THEN
    RAISE EXCEPTION 'Wallet "%" has no row on the other EVM network, so it cannot be the default on both. Add the address as an ETH + Base wallet.', w.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  FOR v_target IN SELECT t FROM public.wallet_with_twin(p_wallet_id) t ORDER BY t LOOP
    SELECT * INTO w FROM public.wallets x WHERE x.id = v_target FOR UPDATE;
    IF NOT w.active THEN
      RAISE EXCEPTION 'Wallet "%" is retired on %. Reactivate it first.', w.name, upper(w.chain::text)
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF w.is_default THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_old FROM public.wallets x WHERE x.chain = w.chain AND x.is_default FOR UPDATE;
    IF FOUND THEN
      UPDATE public.wallets x SET is_default = false, updated_at = now() WHERE x.id = v_old.id;
    END IF;
    UPDATE public.wallets x SET is_default = true, updated_at = now() WHERE x.id = w.id;
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
    VALUES ('wallets', w.id::text, 'wallet_default_set', p_actor,
            CASE WHEN v_old.id IS NOT NULL THEN jsonb_build_object('wallet_id', v_old.id, 'name', v_old.name, 'address', v_old.address) END,
            jsonb_build_object('wallet_id', w.id, 'name', w.name, 'chain', w.chain::text, 'address', w.address));
    id := w.id; chain := w.chain::text;
    RETURN NEXT;
    v_old := NULL;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.set_default_wallet(bigint, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.set_wallet_active(p_wallet_id bigint, p_active boolean, p_actor text)
RETURNS TABLE (id bigint, active boolean)
LANGUAGE plpgsql AS $$
DECLARE
  w public.wallets%ROWTYPE;
  v_target bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(42005, 0);
  IF p_active IS NULL THEN
    RAISE EXCEPTION 'Say whether to retire or reactivate the wallet.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO w FROM public.wallets x WHERE x.id = p_wallet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That wallet no longer exists.' USING ERRCODE = 'no_data_found';
  END IF;
  IF w.chain::text IN ('eth', 'base') AND (SELECT count(*) FROM public.wallet_with_twin(p_wallet_id)) < 2 THEN
    RAISE EXCEPTION 'Wallet "%" has no row on the other EVM network; its ETH and Base rows retire and return together.', w.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- an EVM wallet's ETH and Base rows retire and return together; the
  -- wallets trigger refuses a default, or one an active option still offers
  FOR v_target IN SELECT t FROM public.wallet_with_twin(p_wallet_id) t ORDER BY t LOOP
    SELECT * INTO w FROM public.wallets x WHERE x.id = v_target FOR UPDATE;
    IF w.active = p_active THEN
      CONTINUE;
    END IF;
    UPDATE public.wallets x SET active = p_active, updated_at = now() WHERE x.id = w.id;
    INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
    VALUES ('wallets', w.id::text, CASE WHEN p_active THEN 'wallet_reactivated' ELSE 'wallet_retired' END, p_actor,
            jsonb_build_object('active', w.active), jsonb_build_object('active', p_active, 'name', w.name, 'chain', w.chain::text));
    id := w.id; active := p_active;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.set_wallet_active(bigint, boolean, text) FROM PUBLIC;

-- Settings → Receiving wallets gives a DEFAULT wallet that has no address
-- yet its first one (a fresh setup). An address is never edited or
-- cleared (wallet_integrity): a new address is a new wallet.
CREATE OR REPLACE FUNCTION public.set_wallet_address(p_wallet_id bigint, p_address text, p_actor text)
RETURNS TABLE (id bigint, address text)
LANGUAGE plpgsql AS $$
DECLARE
  w public.wallets%ROWTYPE;
  v_addr text := NULLIF(btrim(COALESCE(p_address, '')), '');
  v_clash text;
  v_other text;
  o public.wallets%ROWTYPE;
  v_twin_name text;
  v_twin_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(42005, 0);
  SELECT * INTO w FROM public.wallets x WHERE x.id = p_wallet_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That wallet no longer exists.' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT w.is_default THEN
    RAISE EXCEPTION 'Only a default wallet with no address is given one here. Add a new wallet instead.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF w.address IS NOT NULL THEN
    RAISE EXCEPTION 'Wallet "%" keeps its address. Add the new address as a wallet, then make it the default.', w.name
      USING ERRCODE = 'object_not_in_prerequisite_state', HINT = 'field:address';
  END IF;
  IF v_addr IS NULL OR NOT public.wallet_address_ok(w.chain::text, v_addr) THEN
    RAISE EXCEPTION 'That is not a valid % address.', upper(w.chain::text)
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;
  IF v_addr IS NOT NULL THEN
    SELECT x.name INTO v_clash
    FROM public.wallets x
    WHERE x.chain = w.chain AND x.id <> w.id AND x.address IS NOT NULL
      AND (CASE WHEN x.chain::text IN ('eth', 'base') THEN lower(x.address) = lower(v_addr) ELSE x.address = v_addr END);
    IF FOUND THEN
      RAISE EXCEPTION 'That address is already the wallet "%". Make that wallet the default instead.', v_clash
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
    END IF;
  END IF;
  UPDATE public.wallets x SET address = v_addr, updated_at = now() WHERE x.id = w.id;
  INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
  VALUES ('wallets', w.id::text, 'wallet_address_set', p_actor,
          jsonb_build_object('address', w.address), jsonb_build_object('address', v_addr, 'name', w.name, 'chain', w.chain::text));
  id := w.id; address := v_addr;
  RETURN NEXT;

  -- an EVM address is one account on ETH and Base: give it its row on the
  -- other network in the same call — the other default if that one has no
  -- address yet (both defaults then share it, as they do today), else a
  -- new non-default row
  IF w.chain::text IN ('eth', 'base') THEN
    v_other := CASE WHEN w.chain::text = 'eth' THEN 'base' ELSE 'eth' END;
    IF NOT EXISTS (SELECT 1 FROM public.wallets x
                   WHERE x.chain::text = v_other AND x.address IS NOT NULL AND lower(x.address) = lower(v_addr)) THEN
      SELECT * INTO o FROM public.wallets x WHERE x.chain::text = v_other AND x.is_default FOR UPDATE;
      IF FOUND AND o.address IS NULL THEN
        UPDATE public.wallets x SET address = v_addr, updated_at = now() WHERE x.id = o.id;
        INSERT INTO public.audit_log (table_name, row_pk, action, actor, old_data, new_data)
        VALUES ('wallets', o.id::text, 'wallet_address_set', p_actor,
                jsonb_build_object('address', NULL), jsonb_build_object('address', v_addr, 'name', o.name, 'chain', v_other));
        id := o.id; address := v_addr;
      ELSE
        v_twin_name := w.name || ' · ' || CASE WHEN v_other = 'eth' THEN 'ETH' ELSE 'Base' END;
        IF EXISTS (SELECT 1 FROM public.wallets x WHERE lower(x.name) = lower(v_twin_name)) THEN
          v_twin_name := v_twin_name || ' #' || w.id;
        END IF;
        INSERT INTO public.wallets (name, chain, address, active, is_default)
        VALUES (v_twin_name, v_other::wallet_chain, v_addr, true, false)
        RETURNING wallets.id INTO v_twin_id;
        INSERT INTO public.audit_log (table_name, row_pk, action, actor, new_data)
        VALUES ('wallets', v_twin_id::text, 'wallet_added', p_actor,
                jsonb_build_object('name', v_twin_name, 'chain', v_other, 'address', v_addr, 'twin_of', w.id));
        id := v_twin_id; address := v_addr;
      END IF;
      RETURN NEXT;
    END IF;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.set_wallet_address(bigint, text, text) FROM PUBLIC;

COMMENT ON COLUMN public.wallets.is_default IS
  'The ONE wallet per network (eth, base, sol) that base44, pasted and manual orders are verified against; app_settings.<chain>_wallet_address mirrors it (trigger). 1790106000.';
COMMENT ON COLUMN public.wallets.ever_default IS
  'True once the wallet has been the default on its network; never cleared. A rail card counts every such wallet for orders checked against the default, since their money may sit in an earlier one. 1790106000.';
COMMENT ON COLUMN storefront.campaign_payment_options.wallet_id IS
  'The wallet of ours a crypto option tells members to pay (NULL for cash); the option''s address is copied from it. Immutable. 1790106000.';
