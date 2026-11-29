-- 1790105800: a crypto payment is verified against the wallet the ORDER was
-- told to pay (Ian, 2026-11-29: "I need to be able to change the wallet
-- address per buy").
--
-- Until now every on-chain check in this app netted the transaction against
-- ONE receiving wallet per network from Settings (app_settings
-- eth/base/sol_wallet_address). A storefront campaign shows its members its
-- own wallets (storefront.campaign_payment_options, set in Campaign Setup ->
-- Payment options), and each storefront order records the one it was told to
-- pay (storefront.orders.payment_option_id, bound to the order's campaign and
-- rail by orders_option_same_campaign_fk). So a payment to a buy's own wallet
-- read here as "no transfer to our wallet" and stayed pending.
--
-- public.order_receiving_wallets(order_id) is the ONE rule the readers (the
-- order sheet's Verify, Reconciliation's Verify, the auto-reconcile pass and
-- its cross-network re-point, the assistant's read-only lookup) and the
-- verification write (recordChainVerification re-proves the wallet its
-- lookup used) share. Per network (eth, base, sol) it names one wallet:
--
--   source 'order'    — the order is a storefront copy (the same three-way
--                       match the order-number registry proves at insert:
--                       storefront id, number and campaign; 1790100600) and
--                       its payment option is a crypto wallet of that
--                       network's family. An EVM option (eth or base) covers
--                       both EVM networks: one EVM address is the same
--                       account on both, which Settings already assumes (its
--                       ETH and Base wallets are one address) and the
--                       storefront's other-network read does too (be5e954).
--                       A Solana option covers sol.
--   source 'settings' — everything else: base44, pasted and manual orders,
--                       a storefront order on cash or with no option, a
--                       network outside its option's family. The Settings
--                       wallet for that network, NULL when it is empty.
--
-- The address is returned as stored (trimmed). EVM addresses compare
-- case-insensitively in the lookup (src/lib/txNet.ts), Solana exactly; the
-- write guard compares the string the lookup was handed, exactly.
--
-- Each network also carries `ours`: every address this app knows as one of
-- OUR wallets in that network's family — the Settings wallets, the wallets
-- table, and every campaign's payment options, retired ones included. With
-- more than one receiving wallet, money moved from one of ours into
-- another is no buyer's payment, and a member could claim its hash; so a
-- transaction any of them signed comes back needing a person, like one the
-- receiving wallet signed itself (the 2026-11-10 rule, widened).
-- `ours_digest` (md5 of the family's addresses, EVM lower-cased, sorted)
-- lets a writer re-prove that the list a lookup judged signers against is
-- still the list.
--
-- A payment option's identity can no longer change in place:
-- payment_option_identity_fixed refuses an UPDATE of group_buy_id, rail,
-- token or address — the rule Campaign Setup already followed (retire it,
-- add a new one). So the wallet an order was told to pay is a fact of the
-- order that nothing rewrites under it or under a lookup in flight.

CREATE OR REPLACE FUNCTION public.order_receiving_wallets(p_order_id bigint)
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  WITH opt AS (
    SELECT cpo.id, cpo.rail::text AS rail, cpo.token, btrim(cpo.address) AS address
    FROM public.orders o
    JOIN storefront.orders so
      ON so.id::text = o.raw_import->>'storefront_order_id'
     AND so.order_number = o.order_number
     AND so.group_buy_id = o.group_buy_id
    JOIN storefront.campaign_payment_options cpo
      ON cpo.id = so.payment_option_id
     AND cpo.group_buy_id = so.group_buy_id
    WHERE o.id = p_order_id
      AND o.raw_import->>'source' = 'storefront'
      AND cpo.rail::text IN ('eth', 'base', 'sol')
      AND btrim(cpo.address) <> ''
  ), net(network, family) AS (
    VALUES ('eth', 'evm'), ('base', 'evm'), ('sol', 'sol')
  ), known(family, address) AS (
    SELECT CASE WHEN s.key = 'sol_wallet_address' THEN 'sol' ELSE 'evm' END, btrim(s.value)
    FROM public.app_settings s
    WHERE s.key IN ('eth_wallet_address', 'base_wallet_address', 'sol_wallet_address')
    UNION
    SELECT CASE WHEN w.chain::text = 'sol' THEN 'sol' ELSE 'evm' END, btrim(w.address)
    FROM public.wallets w
    WHERE w.chain::text IN ('eth', 'base', 'sol') AND w.address IS NOT NULL
    UNION
    SELECT CASE WHEN c.rail::text = 'sol' THEN 'sol' ELSE 'evm' END, btrim(c.address)
    FROM storefront.campaign_payment_options c
    WHERE c.rail::text IN ('eth', 'base', 'sol')
  ), ours AS (
    SELECT k.family, jsonb_agg(DISTINCT k.address) AS addresses,
           -- what the lookup judged signers against, for the write to re-prove
           -- (EVM compared case-insensitively, Solana exactly, as the lookup does)
           md5(string_agg(DISTINCT CASE WHEN k.family = 'evm' THEN lower(k.address) ELSE k.address END, ','
                          ORDER BY CASE WHEN k.family = 'evm' THEN lower(k.address) ELSE k.address END)) AS digest
    FROM known k
    WHERE k.address IS NOT NULL AND k.address <> ''
    GROUP BY k.family
  )
  SELECT jsonb_object_agg(n.network, CASE
           WHEN opt.id IS NOT NULL THEN jsonb_build_object(
             'address', opt.address, 'source', 'order',
             'option_id', opt.id, 'option_rail', opt.rail, 'token', opt.token)
           ELSE jsonb_build_object('address', NULLIF(btrim(s.value), ''), 'source', 'settings')
         END || jsonb_build_object('ours', COALESCE(ours.addresses, '[]'::jsonb),
                                   'ours_digest', COALESCE(ours.digest, md5(''))))
  FROM net n
  LEFT JOIN opt ON (CASE WHEN opt.rail = 'sol' THEN 'sol' ELSE 'evm' END) = n.family
  LEFT JOIN public.app_settings s ON s.key = n.network || '_wallet_address'
  LEFT JOIN ours ON ours.family = n.family
$$;

COMMENT ON FUNCTION public.order_receiving_wallets(bigint) IS
  'Per network (eth, base, sol): the wallet an on-chain check of this order nets against — the storefront order''s payment option (an EVM option covers eth and base), else the Settings wallet — and `ours`, every address known as one of our wallets in that family. NULL order = Settings only. 1790105800.';

REVOKE ALL ON FUNCTION public.order_receiving_wallets(bigint) FROM PUBLIC;

-- The write-time proof (recordChainVerification, repointPendingPaymentNetwork
-- call it right after the order's 42001 lock). Each in its own statement, it
-- locks everything the answer depends on: the order row and its storefront
-- order row FOR SHARE (raw_import names the copy, payment_option_id the
-- wallet), and the three tables `ours` is read from — app_settings, wallets,
-- storefront.campaign_payment_options — IN SHARE MODE, which also stops a row
-- being ADDED to them (a new wallet of ours) until this transaction ends. A
-- change already in flight is waited for. Then it reads the entry AGAIN: the
-- function is VOLATILE, so that read takes a fresh snapshot and sees what such
-- a change committed, not what the calling statement's older snapshot showed.
-- The writer compares the address AND ours_digest with what its lookup used.
-- Those tables are small and written rarely (a Settings save, a wallet edit,
-- a payment option added or retired); such a write waits for at most this
-- one statement. Returns the network's entry of order_receiving_wallets, NULL
-- for an unknown order or network.
CREATE OR REPLACE FUNCTION public.lock_order_receiving_wallet(p_order_id bigint, p_network text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_source text;
  v_storefront_id text;
BEGIN
  IF p_network IS NULL OR p_network NOT IN ('eth', 'base', 'sol') THEN
    RETURN NULL;
  END IF;
  SELECT o.raw_import->>'source', o.raw_import->>'storefront_order_id'
    INTO v_source, v_storefront_id
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_source = 'storefront' AND v_storefront_id ~ '^[0-9]+$' THEN
    PERFORM 1 FROM storefront.orders so WHERE so.id = v_storefront_id::bigint FOR SHARE;
  END IF;
  LOCK TABLE public.app_settings, public.wallets, storefront.campaign_payment_options IN SHARE MODE;
  RETURN public.order_receiving_wallets(p_order_id) -> p_network;
END $$;

COMMENT ON FUNCTION public.lock_order_receiving_wallet(bigint, text) IS
  'Locks what an order''s receiving wallet on one network depends on (its order rows FOR SHARE; app_settings, wallets and campaign_payment_options IN SHARE MODE), then returns order_receiving_wallets(order) -> network read on a fresh snapshot. For writers that must re-prove the wallet and ours_digest a lookup used. 1790105800.';

REVOKE ALL ON FUNCTION public.lock_order_receiving_wallet(bigint, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION storefront.payment_option_identity_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.group_buy_id IS DISTINCT FROM OLD.group_buy_id
     OR NEW.rail IS DISTINCT FROM OLD.rail
     OR NEW.token IS DISTINCT FROM OLD.token
     OR NEW.address IS DISTINCT FROM OLD.address THEN
    RAISE EXCEPTION 'Payment option % cannot be changed in place — retire it and add a new one, so every order keeps the wallet it was told to pay.', OLD.id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION storefront.payment_option_identity_fixed() FROM PUBLIC;

DROP TRIGGER IF EXISTS payment_option_identity_fixed ON storefront.campaign_payment_options;
CREATE TRIGGER payment_option_identity_fixed
  BEFORE UPDATE OF group_buy_id, rail, token, address ON storefront.campaign_payment_options
  FOR EACH ROW EXECUTE FUNCTION storefront.payment_option_identity_fixed();
