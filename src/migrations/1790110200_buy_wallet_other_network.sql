-- 1790110200: a storefront order paid on a network other than the one it
-- picked is checked against the BUY's own wallet there.
--
-- Ian 2026-12-11, order 2026-E2-236: the member picked USDC on Ethereum and
-- paid 545.07 USDC on Solana, to the Solana wallet of this same buy. Verify
-- answered "No transfer to the SOL wallet in Settings (osS653…5pnU)": "it
-- looks like it is trying to verify in the old default sol wallet".
--
-- 1790105800 named the order's payment option for that option's own family
-- (EVM or Solana) and the Settings wallet for every other network. Since each
-- buy has its own wallets (1790106000) the Settings wallet is one no member
-- of such a buy is ever shown, so a payment that crossed families could never
-- be found, and its rail card pulled in the default wallets besides.
--
-- The rule now, per network, for a storefront order:
--   1. the option the order picked, for that option's family (unchanged);
--   2. else the buy's own option in that family: an active one before a
--      retired one, then the newest. Every option of a buy on one network
--      normally names one wallet (Elora & More 2.0: USDC, USDT and PYUSD on
--      one address). Where they name several, this picks one, and a payment
--      to another reads as "no transfer" with the checked address shown:
--      never as paid;
--   3. else (the buy has no wallet there) the Settings wallet, as before.
-- A cash order, or one with no option, starts at 2. base44, pasted and manual
-- orders are at 3 as always.
--
-- The answer keeps its shape, so the Ops release in production and the server
-- pass read it as they are: a wallet from rule 2 is source 'order' too, with
-- its option's id and rail and token NULL (the order was not told to send a
-- token there). Nothing else changes: the write still re-proves the address
-- and ours_digest under lock_order_receiving_wallet, whose SHARE lock on
-- campaign_payment_options already covers the options rule 2 reads; one hash is
-- still held by one order; and a transfer between our own wallets still needs
-- a person.

CREATE OR REPLACE FUNCTION public.order_receiving_wallets(p_order_id bigint)
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  WITH opt AS (
    -- one option per family: the order's own pick, else the buy's
    SELECT DISTINCT ON (f.family)
           f.family, cpo.id, cpo.rail::text AS rail, btrim(cpo.address) AS address,
           CASE WHEN cpo.id = so.payment_option_id THEN cpo.token END AS token
    FROM public.orders o
    JOIN storefront.orders so
      ON so.id::text = o.raw_import->>'storefront_order_id'
     AND so.order_number = o.order_number
     AND so.group_buy_id = o.group_buy_id
    JOIN storefront.campaign_payment_options cpo
      ON cpo.group_buy_id = so.group_buy_id
    CROSS JOIN LATERAL (SELECT CASE WHEN cpo.rail::text = 'sol' THEN 'sol' ELSE 'evm' END AS family) f
    WHERE o.id = p_order_id
      AND o.raw_import->>'source' = 'storefront'
      AND cpo.rail::text IN ('eth', 'base', 'sol')
      AND btrim(cpo.address) <> ''
    ORDER BY f.family, (cpo.id IS NOT DISTINCT FROM so.payment_option_id) DESC, cpo.active DESC, cpo.id DESC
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
  LEFT JOIN opt ON opt.family = n.family
  LEFT JOIN public.app_settings s ON s.key = n.network || '_wallet_address'
  LEFT JOIN ours ON ours.family = n.family
$$;

COMMENT ON FUNCTION public.order_receiving_wallets(bigint) IS
  'Per network (eth, base, sol): the wallet an on-chain check of this order nets against — the storefront order''s payment option (an EVM option covers eth and base), else the buy''s own option in that network''s family (active first, then newest), else the Settings wallet — and `ours`, every address known as one of our wallets in that family. NULL order = Settings only. 1790105800, 1790110200.';

REVOKE ALL ON FUNCTION public.order_receiving_wallets(bigint) FROM PUBLIC;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790110200_buy_wallet_other_network.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790110200_buy_wallet_other_network.sql');
