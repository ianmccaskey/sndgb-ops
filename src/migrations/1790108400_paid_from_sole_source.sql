-- The paid-from history's one sender must also be the only source of money when
-- anything left the wallet (correction of 1790108300, applied live and kept as
-- it is; Ian 2026-12-06: "record a history of customer's wallet addresses as
-- they submit payments").
--
-- 1790108300 counts only the inbound transfers that could be the KEPT money.
-- Money already in the receiving wallet can change token only if something
-- leaves it: a buyer's ETH / SOL converted into the kept stablecoin inside the
-- transaction would leave the conversion's counterparty as the only sender of
-- the kept money (Codex review). So when the wallet's outflow is not recorded,
-- or any outflow is not a well-formed zero, EVERY inbound transfer that is not
-- a well-formed zero, whatever its token, must come from that same one address;
-- otherwise nobody is named. With nothing leaving, nothing was converted and the
-- kept money's one sender stands. Everything else in 1790108300 is unchanged.
--
-- On live data the history is identical (the only standing claims that ever
-- recorded an outflow are organizer-recorded swaps, which the view already
-- leaves out). Columns and their order are unchanged (CREATE OR REPLACE VIEW).
-- Still owner-only.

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
-- ONE sender or none: the transfers that could be the kept money — a kept token's, or one whose token the
-- storefront never names (the inbound list holds only USDC, USDT, PYUSD, ETH and SOL; anything else, or none,
-- is unknown) — that are not a well-formed zero must all come from a single named address. Then whatever stayed
-- was that address's, whatever else came in or went out. Two such senders (a second payer, someone else's
-- positive dust, an unnamed or unreadable entry) name nobody.
CROSS JOIN LATERAL (
  SELECT min(c.who) AS address
  FROM (
    SELECT CASE WHEN btrim(COALESCE(t->>'from', '')) = '' THEN NULL ELSE btrim(t->>'from') END AS who,
           CASE WHEN btrim(COALESCE(t->>'from', '')) = '' THEN '(no sender named)'
                ELSE storefront.customer_wallet_key(n.chain, t->>'from') END AS who_key
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END
    ) t
    WHERE (t->>'token' = ANY (k.tokens) OR COALESCE(t->>'token', '') NOT IN ('USDC', 'USDT', 'PYUSD', 'ETH', 'SOL'))
      AND NOT storefront.json_amount_zero(t->>'amount')
  ) c
  HAVING count(DISTINCT c.who_key) = 1
     AND bool_and(c.who IS NOT NULL)
     -- the one sender carried a readable, positive amount of a kept token
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END) t3
                 WHERE t3->>'token' = ANY (k.tokens) AND storefront.json_amount_positive(t3->>'amount')
                   AND btrim(COALESCE(t3->>'from', '')) <> '')
     -- money changes token only if something leaves the wallet: when anything did (or the outflow is not
     -- recorded), every inbound transfer that is not a well-formed zero, whatever its token, must come from
     -- the same one address, or a conversion's counterparty could stand in for the buyer
     AND (
       (jsonb_typeof(p.onchain->'outgoing') = 'array'
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                          CASE WHEN jsonb_typeof(p.onchain->'outgoing') = 'array' THEN p.onchain->'outgoing' ELSE '[]'::jsonb END) o
                        WHERE NOT storefront.json_amount_zero(o->>'amount')))
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END) t4
                      WHERE NOT storefront.json_amount_zero(t4->>'amount')
                        AND (btrim(COALESCE(t4->>'from', '')) = ''
                             OR storefront.customer_wallet_key(n.chain, t4->>'from') <> min(c.who_key)))
     )
) s
WHERE p.status IN ('verified', 'mismatch')
  AND p.conversion_of IS NULL
  AND NOT ('self_signed' = ANY (p.flags))
  AND n.network IN ('eth', 'base', 'sol')
  AND s.address IS NOT NULL
  AND NOT storefront.customer_wallet_is_ours(COALESCE(o.auth_user_id, so.buyer_auth_user_id), n.chain, s.address);

COMMENT ON VIEW storefront.v_payment_senders IS
  'Each standing app payment claim''s ONE sending address, when one address alone sent its money and it is not ours (1790107900, 1790108300, 1790108400): the history of the wallets members paid from. Owner-only.';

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
SELECT '1790108400_paid_from_sole_source.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790108400_paid_from_sole_source.sql');
