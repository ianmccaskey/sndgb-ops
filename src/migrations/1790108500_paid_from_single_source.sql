-- The paid-from history names a payment's sender only when ONE address sent
-- everything that came into the wallet in that transaction (correction of
-- 1790108400, applied live and kept as it is; Ian 2026-12-06: "record a history
-- of customer's wallet addresses as they submit payments").
--
-- 1790108300 / 1790108400 reasoned per token: which tokens the wallet kept,
-- whether anything left, which transfers could be the kept money. Each step had
-- a case where a malformed or unexpected entry let a second payer, a stranger's
-- dust or a swap counterparty slip past (Codex: an unreadable USDT gain beside a
-- readable USDC gain). The rule is now one test with no token reasoning at all:
-- EVERY inbound transfer that is not a well-formed zero, whatever its token or
-- name, must come from the same named address, and that address must have sent
-- a readable positive amount of a token the wallet kept (the kept-token list as
-- before: stablecoins gained above zero, else the network's coin when it is all
-- the wallet kept). Two senders of anything, an unnamed sender or an unreadable
-- entry name nobody. Zero-value "address poisoning" sends still name nobody and
-- block nothing. Claim filters and the our-wallet exclusion are unchanged.
--
-- On live data the history is identical (120 rows, 75 members, 65 addresses).
-- The sender is still the account the money LEFT: an exchange's withdrawal
-- wallet, or a service that delivers a swap, is named as that account, and
-- every reader shows how many other members share it. Columns and their order
-- are unchanged (CREATE OR REPLACE VIEW). Still owner-only.

CREATE OR REPLACE VIEW storefront.v_payment_senders AS
SELECT
  p.id AS payment_id,
  COALESCE(o.auth_user_id, so.buyer_auth_user_id) AS auth_user_id,
  CASE WHEN p.gb_order_id IS NOT NULL THEN 'group_buy' ELSE 'store' END AS order_kind,
  COALESCE(p.gb_order_id, p.store_order_id) AS order_id,
  COALESCE(o.order_number, so.order_number) AS order_number,
  o.group_buy_id,
  n.network,
  n.chain,
  btrim(s.address) AS address,
  storefront.customer_wallet_key(n.chain, s.address) AS address_key,
  p.tx_hash_canonical,
  p.status::text AS status,
  p.verified_usd,
  COALESCE(p.verified_at, p.created_at) AS paid_at
FROM storefront.payments p
LEFT JOIN storefront.orders o ON o.id = p.gb_order_id
LEFT JOIN storefront.store_orders so ON so.id = p.store_order_id
CROSS JOIN LATERAL (
  SELECT r.network, CASE WHEN r.network = 'sol' THEN 'sol' ELSE 'evm' END AS chain
  FROM (SELECT COALESCE(NULLIF(p.onchain->>'network', ''), p.rail::text) AS network) r
) n
CROSS JOIN LATERAL (
  SELECT CASE
           WHEN jsonb_typeof(p.onchain->'gains') IS DISTINCT FROM 'array' THEN '{}'::text[]
           WHEN cardinality(st.positive) > 0 THEN st.positive
           WHEN st.other_kept THEN '{}'::text[]
           ELSE ARRAY(SELECT g->>'token' FROM jsonb_array_elements(gl.list) g
                      WHERE g->>'token' = CASE WHEN n.network = 'sol' THEN 'SOL' ELSE 'ETH' END
                        AND storefront.json_amount_positive(g->>'amount'))
         END AS tokens
  FROM (SELECT CASE WHEN jsonb_typeof(p.onchain->'gains') = 'array' THEN p.onchain->'gains' ELSE '[]'::jsonb END AS list) gl
  CROSS JOIN LATERAL (
    SELECT ARRAY(SELECT g->>'token' FROM jsonb_array_elements(gl.list) g
                 WHERE g->>'token' IN ('USDC', 'USDT', 'PYUSD') AND storefront.json_amount_positive(g->>'amount')) AS positive,
           EXISTS (SELECT 1 FROM jsonb_array_elements(gl.list) g
                   WHERE COALESCE(g->>'token', '') <> CASE WHEN n.network = 'sol' THEN 'SOL' ELSE 'ETH' END
                     AND NOT storefront.json_amount_zero(g->>'amount')) AS other_kept
  ) st
) k
-- ONE sender or none: every inbound transfer that is not a well-formed zero, whatever its token (named,
-- unknown or missing), must come from a single named address, and that address must have sent a readable
-- positive amount of a kept token. Then the money in the wallet from this transaction is that address's,
-- whatever left again. Anything else (a second payer, a stranger's positive dust, a swap counterparty
-- beside the buyer, an unnamed sender, an unreadable entry) names nobody.
CROSS JOIN LATERAL (
  SELECT min(c.who) AS address
  FROM (
    SELECT CASE WHEN btrim(COALESCE(t->>'from', '')) = '' THEN NULL ELSE btrim(t->>'from') END AS who,
           CASE WHEN btrim(COALESCE(t->>'from', '')) = '' THEN '(no sender named)'
                ELSE storefront.customer_wallet_key(n.chain, t->>'from') END AS who_key
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END
    ) t
    WHERE NOT storefront.json_amount_zero(t->>'amount')
  ) c
  HAVING count(DISTINCT c.who_key) = 1
     AND bool_and(c.who IS NOT NULL)
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END) t3
                 WHERE t3->>'token' = ANY (k.tokens) AND storefront.json_amount_positive(t3->>'amount')
                   AND btrim(COALESCE(t3->>'from', '')) <> '')
) s
WHERE p.status IN ('verified', 'mismatch')
  AND p.conversion_of IS NULL
  AND NOT ('self_signed' = ANY (p.flags))
  AND n.network IN ('eth', 'base', 'sol')
  AND s.address IS NOT NULL
  AND NOT storefront.customer_wallet_is_ours(COALESCE(o.auth_user_id, so.buyer_auth_user_id), n.chain, s.address);

COMMENT ON VIEW storefront.v_payment_senders IS
  'Each standing app payment claim''s ONE sending address, when one address alone sent everything that came in and it is not ours (1790107900, 1790108300, 1790108400, 1790108500): the history of the wallets members paid from. Owner-only.';

REVOKE ALL ON storefront.v_payment_senders FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['p2_storefront', 'p2_seller_portal'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON storefront.v_payment_senders FROM %I', r);
    END IF;
  END LOOP;
END $$;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790108500_paid_from_single_source.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790108500_paid_from_single_source.sql');
