-- A member may save the wallets they pay from (Ian, 2026-12-06: "I want
-- the ability for customer's to record their wallet address for ethereum
-- and solana in their account settings. This will be used by us to help
-- verify payments").
--
-- storefront.customer_wallets (1790100000) was laid down for NEAR Intents
-- refund-to addresses that nothing ever wrote: it is empty, read only by
-- the account export and scrubbed by account deletion. It becomes this
-- record, written by p2collective.app's account page with the member from
-- its own session:
--   * chain is 'evm' (one 0x address: the same account on Ethereum and
--     Base) or 'sol'; ONE per member per chain;
--   * the address is well formed (0x + 40 hex, not the zero address;
--     base58, 32–44 characters — the storefront also decodes it to 32
--     bytes);
--   * never one of OUR receiving wallets (storefront.customer_wallet_is_ours):
--     any public.wallets row on Ethereum, Base or Solana (Settings
--     defaults and buy wallets, retired ones too), or a shop's
--     seller_wallets row unless the member owns that shop. A member who
--     pastes the address they paid TO gets a sentence instead of a saved
--     wallet that makes every payment look like their own.
-- Optional, and nothing gates, verifies or rejects a payment on it: Ops
-- shows a storefront order's member wallets on the order sheet and, when it
-- verifies a hash, says whether the money came from the saved wallet.
-- Audit rows (the storefront's `customer_wallets_updated`) name the chains
-- that changed, never an address.

ALTER TABLE storefront.customer_wallets
  DROP CONSTRAINT customer_wallets_chain_check,
  DROP CONSTRAINT customer_wallets_auth_user_id_chain_address_key;

ALTER TABLE storefront.customer_wallets
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD CONSTRAINT customer_wallets_chain_check CHECK (chain IN ('evm', 'sol')),
  ADD CONSTRAINT customer_wallets_address_shape CHECK (
    (chain = 'evm' AND address ~ '^0x[0-9a-fA-F]{40}$' AND address !~ '^0x0{40}$')
    OR (chain = 'sol' AND address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$')),
  ADD CONSTRAINT customer_wallets_one_per_chain UNIQUE (auth_user_id, chain);

COMMENT ON TABLE storefront.customer_wallets IS
  'The wallets a member pays from, saved on their p2collective.app account (1790107500): evm (Ethereum and Base) or sol, one each. Shown to the organizers to help match payments; never gates one.';

-- EVM addresses compare case-insensitively, Solana addresses exactly
CREATE OR REPLACE FUNCTION storefront.customer_wallet_key(p_chain text, p_address text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_chain = 'evm' THEN lower(btrim(p_address)) ELSE btrim(p_address) END
$$;

CREATE INDEX IF NOT EXISTS customer_wallets_by_address
  ON storefront.customer_wallets (chain, storefront.customer_wallet_key(chain, address));

/**
 * Whether an address on a chain family is one of our receiving wallets, for
 * this member: every public.wallets row on that family (active or retired:
 * money we hold sat there), and every shop's seller_wallets row except a
 * shop the member owns. SECURITY DEFINER so any writer's trigger can read
 * both tables.
 */
CREATE OR REPLACE FUNCTION storefront.customer_wallet_is_ours(p_auth_user_id uuid, p_chain text, p_address text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, storefront AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.wallets w
           WHERE w.address IS NOT NULL
             AND CASE p_chain
                   WHEN 'evm' THEN w.chain::text IN ('eth', 'base') AND lower(btrim(w.address)) = lower(btrim(p_address))
                   WHEN 'sol' THEN w.chain::text = 'sol' AND btrim(w.address) = btrim(p_address)
                   ELSE false
                 END)
      OR EXISTS (
           SELECT 1
           FROM storefront.seller_wallets sw
           JOIN storefront.sellers s ON s.id = sw.seller_id
           WHERE s.auth_user_id IS DISTINCT FROM p_auth_user_id
             AND CASE p_chain
                   WHEN 'evm' THEN sw.rail::text IN ('eth', 'base') AND lower(btrim(sw.address)) = lower(btrim(p_address))
                   WHEN 'sol' THEN sw.rail::text = 'sol' AND btrim(sw.address) = btrim(p_address)
                   ELSE false
                 END)
$$;

CREATE OR REPLACE FUNCTION storefront.customer_wallets_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id OR NEW.chain IS DISTINCT FROM OLD.chain) THEN
    RAISE EXCEPTION 'A saved wallet stays with its member and network. Remove it and save the new one.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  NEW.address := btrim(NEW.address);
  IF storefront.customer_wallet_is_ours(NEW.auth_user_id, NEW.chain, NEW.address) THEN
    RAISE EXCEPTION 'That is a wallet payments are sent to (one of ours or a shop''s). Enter the wallet you pay from.'
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:' || NEW.chain;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.updated_at := now();
  ELSIF NEW.address IS DISTINCT FROM OLD.address THEN
    NEW.updated_at := now();
  ELSE
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS customer_wallets_guard ON storefront.customer_wallets;
CREATE TRIGGER customer_wallets_guard
  BEFORE INSERT OR UPDATE ON storefront.customer_wallets
  FOR EACH ROW EXECUTE FUNCTION storefront.customer_wallets_guard();

-- it reads our wallets for its caller: only the writers get it
REVOKE EXECUTE ON FUNCTION storefront.customer_wallet_is_ours(uuid, text, text) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p2_storefront') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON storefront.customer_wallets TO p2_storefront;
    GRANT EXECUTE ON FUNCTION storefront.customer_wallet_is_ours(uuid, text, text) TO p2_storefront;
  END IF;
END $$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790107500_member_pay_from_wallets.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790107500_member_pay_from_wallets.sql');
