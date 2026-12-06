-- The wallets each member has paid FROM, as a history the organizers read
-- (Ian, 2026-12-06: "I want to record a history of customer's wallet
-- addresses as they submit payments"; shown on P2 Collective Orders' member
-- record, an address lookup there and the Ops order sheet; app members only,
-- not base44).
--
-- Nothing new is written. The storefront already keeps, on every claim it
-- finds on-chain, each transfer INTO our receiving wallet with its sender,
-- token and amount, and what the wallet kept per token
-- (storefront.payments.onchain->'transfers' / 'gains', p2collective-app
-- lib/payments/classify.ts). Those senders, on the claims that stand, ARE the
-- history: from the first app payment (2026-11-05), for as long as the claim
-- row is kept, store and group-buy orders alike, with no second writer to
-- drift from it.
--
-- A sending address counts when the money came from the buyer:
--   * the claim is verified or mismatch (money arrived; a short payment still
--     came from them); pending (not read yet) and rejected claims do not;
--   * it is not an organizer's recorded swap (conversion_of): its sender is
--     a DEX or our own wallet;
--   * it is not flagged self_signed: the receiving wallet signed it, the
--     shop's own move;
--   * the address is not one of OUR wallets
--     (storefront.customer_wallet_is_ours, 1790107500: every public.wallets
--     row on the family, every shop's payout wallet except a shop the member
--     owns). A seller paying from their OWN shop's payout wallet pays with
--     their own money, the rule 1790107500 also uses for a saved wallet: it
--     stays in their history, marked own_shop, and the lookup names the shop.
--   * the transfer carried more than nothing of a token the wallet KEPT (the
--     stablecoins counted, else the native coin): a zero-value "address
--     poisoning" send, a hop that passed straight through and a signer that
--     sent nothing name nobody (the rule Ops' own lookup follows,
--     src/lib/verifyPayment.ts Payers, 1790107500).
-- The sender is the account the money LEFT. A withdrawal from an exchange
-- comes from the exchange's wallet, which many members share, so every
-- reader says how many other members paid from (or saved) the same address.
-- The signer is not recorded as the member's: on Solana it is often a fee
-- payer, and a relayer on Ethereum.
--
-- Members' saved pay-from wallets (storefront.customer_wallets, 1790107500)
-- show beside the history; this file needs 1790107500 applied first
-- (customer_wallet_key, customer_wallet_is_ours, chains 'evm' / 'sol').
--
-- Every reader is owner-only: the view and the functions are granted to no
-- role (the storefront and the seller portal never read another member's
-- wallets). Callers: P2 Collective Orders (listStoreMemberWallets,
-- lookupStoreWalletAddress) and SND GB Ops (getOrderPaymentSenders).

/**
 * Whether a JSON amount (as text) is a plain number above zero. One CASE, so
 * the cast runs only after the shape check: Postgres does not promise to
 * evaluate an AND's sides in order, and a malformed amount must read as
 * "not positive", never fail the read. The shape is bounded (40 digits each
 * side, a 3-digit exponent: at most 1e999, which numeric holds), so no
 * accepted value can overflow the cast either.
 */
CREATE OR REPLACE FUNCTION storefront.json_amount_positive(p_amount text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_amount ~ '^[0-9]{1,40}(\.[0-9]{1,40})?([eE][-+]?[0-9]{1,3})?$' THEN p_amount::numeric > 0 ELSE false END
$$;

/** Whether a JSON amount is a well-formed zero; a missing or malformed amount is NOT (its value is unknown). */
CREATE OR REPLACE FUNCTION storefront.json_amount_zero(p_amount text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_amount ~ '^[0-9]{1,40}(\.[0-9]{1,40})?([eE][-+]?[0-9]{1,3})?$' THEN p_amount::numeric = 0 ELSE false END
$$;

-- One row per (claim that stands, sending address that is not ours).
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
-- the network the transaction was found on (a claim may be read on the other EVM network), else the claim's rail
CROSS JOIN LATERAL (
  SELECT r.network, CASE WHEN r.network = 'sol' THEN 'sol' ELSE 'evm' END AS chain
  FROM (SELECT COALESCE(NULLIF(p.onchain->>'network', ''), p.rail::text) AS network) r
) n
-- the tokens behind the money: what the wallet KEPT (onchain.gains above 0), the stablecoins among them when
-- there are any, else the network's own coin (ETH on Ethereum and Base, SOL on Solana) and nothing else, the
-- rule Ops' countedTokens follows. The coin counts only when it is all the wallet kept: every other gain entry,
-- whatever its name or none, is a well-formed zero (an unreadable or unnamed one might have been the payment). A claim recorded before the storefront
-- kept gains (three, on 2026-11-05…10) has no proof of what stayed, so it names no sender: an empty list,
-- never "every transfer"
CROSS JOIN LATERAL (
  SELECT CASE
           WHEN jsonb_typeof(p.onchain->'gains') IS DISTINCT FROM 'array' THEN '{}'::text[]
           WHEN cardinality(st.positive) > 0 THEN st.positive
           WHEN st.other_kept THEN '{}'::text[]
           -- no stablecoin kept: the network's own coin alone, never another token that happened to arrive
           ELSE ARRAY(SELECT g->>'token' FROM jsonb_array_elements(gl.list) g
                      WHERE g->>'token' = CASE WHEN n.network = 'sol' THEN 'SOL' ELSE 'ETH' END
                        AND storefront.json_amount_positive(g->>'amount'))
         END AS tokens
  FROM (SELECT CASE WHEN jsonb_typeof(p.onchain->'gains') = 'array' THEN p.onchain->'gains' ELSE '[]'::jsonb END AS list) gl
  CROSS JOIN LATERAL (
    SELECT ARRAY(SELECT g->>'token' FROM jsonb_array_elements(gl.list) g
                 WHERE g->>'token' IN ('USDC', 'USDT', 'PYUSD') AND storefront.json_amount_positive(g->>'amount')) AS positive,
           -- anything else the wallet may have kept, whatever its name (or none): any entry that is not the
           -- network's coin and not a well-formed zero leaves the coin's sender unproven as the payer
           EXISTS (SELECT 1 FROM jsonb_array_elements(gl.list) g
                   WHERE COALESCE(g->>'token', '') <> CASE WHEN n.network = 'sol' THEN 'SOL' ELSE 'ETH' END
                     AND NOT storefront.json_amount_zero(g->>'amount')) AS other_kept
  ) st
) k
-- a sender is the `from` of a transfer INTO the wallet (onchain.transfers is the inbound list) that carried
-- more than nothing of one of those tokens: a zero-value "address poisoning" send names nobody, nor does a
-- hop that passed straight through (its token was not kept), nor a signer that sent nothing. And only when it
-- is clear whose money STAYED (Ops' keptAttributable), judged on the whole transaction rather than per token
-- (a token name that is missing, malformed or unknown can never make an outflow look like another token's):
--   (a) nothing left the wallet: onchain.outgoing is recorded and holds no entry that is not a well-formed
--       zero, so every sender's money of a kept token is still there; or
--   (b) one address alone: every inbound transfer that is not a well-formed zero, whatever its token, came from
--       the same named address (a missing sender counts as another), so whatever stayed was that address's
CROSS JOIN LATERAL (
  SELECT DISTINCT x.address
  FROM (
    SELECT btrim(t->>'from') AS address
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END
    ) t
    WHERE storefront.json_amount_positive(t->>'amount')
      AND btrim(COALESCE(t->>'from', '')) <> ''
      AND t->>'token' = ANY (k.tokens)
  ) x
  -- every list is read through a CASE that yields [] unless it is an array (an AND's sides run in no promised
  -- order, so a type check beside jsonb_array_elements would not stop it failing on an object or a string);
  -- the separate type check keeps a missing or malformed outgoing list from passing as "nothing left"
  WHERE (jsonb_typeof(p.onchain->'outgoing') = 'array'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                           CASE WHEN jsonb_typeof(p.onchain->'outgoing') = 'array' THEN p.onchain->'outgoing' ELSE '[]'::jsonb END) o
                         WHERE NOT storefront.json_amount_zero(o->>'amount')))
     OR (SELECT count(DISTINCT CASE WHEN btrim(COALESCE(t2->>'from', '')) = '' THEN '(no sender named)'
                                    ELSE storefront.customer_wallet_key(n.chain, t2->>'from') END)
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(p.onchain->'transfers') = 'array' THEN p.onchain->'transfers' ELSE '[]'::jsonb END) t2
         WHERE NOT storefront.json_amount_zero(t2->>'amount')) = 1
) s
WHERE p.status IN ('verified', 'mismatch')
  AND p.conversion_of IS NULL
  AND NOT ('self_signed' = ANY (p.flags))
  AND n.network IN ('eth', 'base', 'sol')
  AND btrim(s.address) <> ''
  AND NOT storefront.customer_wallet_is_ours(COALESCE(o.auth_user_id, so.buyer_auth_user_id), n.chain, s.address);

COMMENT ON VIEW storefront.v_payment_senders IS
  'Each standing app payment claim''s sending addresses that are not ours (1790107900): the history of the wallets members paid from. Owner-only.';

/**
 * Normalise a typed address for a lookup: its family from its shape (0x… is
 * EVM, anything else Solana) and the key the history compares on.
 */
CREATE OR REPLACE FUNCTION storefront.wallet_lookup_chain(p_address text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN btrim(COALESCE(p_address, '')) ~* '^0x' THEN 'evm' ELSE 'sol' END
$$;

/**
 * One member's wallets: every address they paid from (with the networks it
 * was used on, how many payments, first and last, their latest order
 * numbers) and every wallet they saved on their account, one row per
 * address. `other_members` counts the OTHER members who paid from or saved
 * the same address (an exchange's wallet reads as many); `own_shop`: it is
 * a payout wallet of a shop this member owns (their own money, which
 * 1790107500 lets them save; any OTHER shop's wallet never reaches the
 * history); `now_ours`: a wallet they saved has since become one of our
 * wallets or another shop's — shown so the team sees what they saved, but
 * never counted for anyone (`other_members` 0, and no lookup lists it).
 * Every reader rechecks a saved wallet's ownership NOW, as it rechecks a
 * sender's. Paid-from first,
 * newest use first; saved wallets never paid from last. `p_member` is the
 * Neon Auth user id as text: a malformed id finds nothing.
 */
CREATE OR REPLACE FUNCTION storefront.member_payment_wallets(p_member text)
RETURNS TABLE (
  chain text, address text, networks text[], payments integer,
  first_paid_at timestamptz, last_paid_at timestamptz, order_numbers text[],
  saved boolean, saved_at timestamptz, other_members integer, own_shop boolean,
  now_ours boolean
) LANGUAGE sql STABLE
SET search_path = pg_catalog, public, storefront AS $$
  WITH paid AS (
    SELECT v.chain, v.address_key,
           (array_agg(v.address ORDER BY v.paid_at))[1] AS address,
           array_agg(DISTINCT v.network) AS networks,
           count(DISTINCT v.payment_id)::integer AS payments,
           min(v.paid_at) AS first_paid_at,
           max(v.paid_at) AS last_paid_at
    FROM storefront.v_payment_senders v
    WHERE v.auth_user_id::text = p_member
    GROUP BY v.chain, v.address_key
  ), saved AS (
    SELECT cw.chain, storefront.customer_wallet_key(cw.chain, cw.address) AS address_key,
           cw.address, cw.updated_at AS saved_at,
           -- saved while it was theirs, one of ours (or another shop's) since: shown, never counted
           storefront.customer_wallet_is_ours(cw.auth_user_id, cw.chain, cw.address) AS now_ours
    FROM storefront.customer_wallets cw
    WHERE cw.auth_user_id::text = p_member
  ), joined AS (
    SELECT COALESCE(pd.chain, sv.chain) AS chain,
           COALESCE(pd.address_key, sv.address_key) AS address_key,
           COALESCE(pd.address, sv.address) AS address,
           COALESCE(pd.networks, '{}') AS networks,
           COALESCE(pd.payments, 0) AS payments,
           pd.first_paid_at, pd.last_paid_at,
           sv.address_key IS NOT NULL AS saved,
           sv.saved_at,
           COALESCE(sv.now_ours, false) AS now_ours
    FROM paid pd
    FULL JOIN saved sv ON sv.chain = pd.chain AND sv.address_key = pd.address_key
  )
  SELECT j.chain, j.address,
         ARRAY(SELECT x FROM unnest(j.networks) x ORDER BY x),
         j.payments, j.first_paid_at, j.last_paid_at,
         ARRAY(
           SELECT r.order_number FROM (
             SELECT v.order_number, max(v.paid_at) AS last
             FROM storefront.v_payment_senders v
             WHERE v.auth_user_id::text = p_member AND v.chain = j.chain AND v.address_key = j.address_key
             GROUP BY v.order_number
             ORDER BY last DESC
             LIMIT 10
           ) r ORDER BY r.last DESC
         ),
         j.saved, j.saved_at,
         CASE WHEN j.now_ours THEN 0 ELSE
           (SELECT count(*)::integer FROM (
              SELECT v.auth_user_id FROM storefront.v_payment_senders v
              WHERE v.chain = j.chain AND v.address_key = j.address_key
                AND v.auth_user_id IS NOT NULL AND v.auth_user_id::text <> p_member
              UNION
              SELECT cw.auth_user_id FROM storefront.customer_wallets cw
              WHERE cw.chain = j.chain AND storefront.customer_wallet_key(cw.chain, cw.address) = j.address_key
                AND cw.auth_user_id::text <> p_member
                AND NOT storefront.customer_wallet_is_ours(cw.auth_user_id, cw.chain, cw.address)
            ) others) END,
         EXISTS (SELECT 1 FROM storefront.seller_wallets sw
                 JOIN storefront.sellers s ON s.id = sw.seller_id
                 WHERE s.auth_user_id::text = p_member
                   AND sw.rail::text IN ('eth', 'base', 'sol')
                   AND (CASE WHEN sw.rail::text = 'sol' THEN 'sol' ELSE 'evm' END) = j.chain
                   AND storefront.customer_wallet_key(j.chain, sw.address) = j.address_key),
         j.now_ours
  FROM joined j
  ORDER BY j.last_paid_at DESC NULLS LAST, j.saved_at DESC NULLS LAST, j.address
$$;

/**
 * Who paid from, or saved, one address. One row per member (and one per
 * order placed for nobody's account, `member_id` NULL, named from the
 * order), with the networks, payment count, first and last payment, their
 * latest order numbers and whether they saved it. The typed address is
 * trimmed; EVM compares case-insensitively, Solana exactly. Our own wallets
 * are never in the history; `wallet_address_owner` says whose receiving
 * wallet an address is instead.
 */
CREATE OR REPLACE FUNCTION storefront.wallet_address_members(p_address text)
RETURNS TABLE (
  member_id text, member_name text, email text, chain text, address text,
  networks text[], payments integer, first_paid_at timestamptz, last_paid_at timestamptz,
  order_numbers text[], saved boolean
) LANGUAGE sql STABLE
SET search_path = pg_catalog, public, storefront AS $$
  WITH q AS (
    SELECT storefront.wallet_lookup_chain(p_address) AS chain,
           storefront.customer_wallet_key(storefront.wallet_lookup_chain(p_address), p_address) AS address_key
  ), hits AS (
    SELECT v.*,
           COALESCE(v.auth_user_id::text, 'order:' || v.order_kind || ':' || v.order_id) AS who
    FROM storefront.v_payment_senders v, q
    WHERE v.chain = q.chain AND v.address_key = q.address_key AND q.address_key <> ''
  ), paid AS (
    SELECT h.who, min(h.auth_user_id::text) AS member_id,
           min(h.order_kind) AS order_kind, min(h.order_id) AS order_id,
           (array_agg(h.address ORDER BY h.paid_at))[1] AS address,
           array_agg(DISTINCT h.network) AS networks,
           count(DISTINCT h.payment_id)::integer AS payments,
           min(h.paid_at) AS first_paid_at, max(h.paid_at) AS last_paid_at
    FROM hits h GROUP BY h.who
  ), saved AS (
    SELECT cw.auth_user_id::text AS who, cw.auth_user_id::text AS member_id, cw.address
    FROM storefront.customer_wallets cw, q
    WHERE cw.chain = q.chain AND storefront.customer_wallet_key(cw.chain, cw.address) = q.address_key AND q.address_key <> ''
      -- a saved wallet that has since become ours (or another shop's) is no longer theirs to list
      AND NOT storefront.customer_wallet_is_ours(cw.auth_user_id, cw.chain, cw.address)
  ), joined AS (
    SELECT COALESCE(pd.who, sv.who) AS who,
           COALESCE(pd.member_id, sv.member_id) AS member_id,
           pd.order_kind, pd.order_id,
           COALESCE(pd.address, sv.address) AS address,
           COALESCE(pd.networks, '{}') AS networks,
           COALESCE(pd.payments, 0) AS payments,
           pd.first_paid_at, pd.last_paid_at,
           sv.who IS NOT NULL AS saved
    FROM paid pd FULL JOIN saved sv ON sv.who = pd.who
  )
  SELECT j.member_id,
         CASE WHEN j.member_id IS NOT NULL
              THEN COALESCE(NULLIF(btrim(cp.display_name), ''), NULLIF(btrim(u.name), ''))
              ELSE NULLIF(btrim(go.contact_name), '') END,
         CASE WHEN j.member_id IS NOT NULL THEN u.email::text ELSE go.contact_email::text END,
         (SELECT q.chain FROM q),
         j.address,
         ARRAY(SELECT x FROM unnest(j.networks) x ORDER BY x),
         j.payments, j.first_paid_at, j.last_paid_at,
         ARRAY(
           SELECT r.order_number FROM (
             SELECT h.order_number, max(h.paid_at) AS last
             FROM hits h WHERE h.who = j.who
             GROUP BY h.order_number ORDER BY last DESC LIMIT 10
           ) r ORDER BY r.last DESC
         ),
         j.saved
  FROM joined j
  LEFT JOIN neon_auth."user" u ON u.id::text = j.member_id
  LEFT JOIN storefront.customer_profiles cp ON cp.auth_user_id::text = j.member_id
  LEFT JOIN storefront.orders go ON j.member_id IS NULL AND j.order_kind = 'group_buy' AND go.id = j.order_id
  ORDER BY j.last_paid_at DESC NULLS LAST, j.member_id
$$;

/**
 * Whose receiving wallet a typed address is, for the lookup: 'ours' (a
 * public.wallets row on the family, active or retired — no member's history
 * ever holds it), or 'shop' with the shop's name (a payout wallet in
 * storefront.seller_wallets — only that shop's OWN member can have paid
 * from it, as 1790107500 lets a member save their own shop's wallet), one
 * row per shop; no row for anything else.
 */
CREATE OR REPLACE FUNCTION storefront.wallet_address_owner(p_address text)
RETURNS TABLE (kind text, shop_name text, shop_member_id text)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, storefront AS $$
  WITH q AS (
    SELECT storefront.wallet_lookup_chain(p_address) AS chain,
           storefront.customer_wallet_key(storefront.wallet_lookup_chain(p_address), p_address) AS address_key
  )
  SELECT 'ours'::text, NULL::text, NULL::text
  FROM q
  WHERE q.address_key <> ''
    AND EXISTS (SELECT 1 FROM public.wallets w
                WHERE w.address IS NOT NULL
                  AND (CASE WHEN w.chain::text = 'sol' THEN 'sol' ELSE 'evm' END) = q.chain
                  AND w.chain::text IN ('eth', 'base', 'sol')
                  AND storefront.customer_wallet_key(q.chain, w.address) = q.address_key)
  UNION ALL
  SELECT 'shop'::text, s.display_name, s.auth_user_id::text
  FROM q
  JOIN storefront.seller_wallets sw
    ON (CASE WHEN sw.rail::text = 'sol' THEN 'sol' ELSE 'evm' END) = q.chain
   AND sw.rail::text IN ('eth', 'base', 'sol')
   AND storefront.customer_wallet_key(q.chain, sw.address) = q.address_key
  JOIN storefront.sellers s ON s.id = sw.seller_id
  WHERE q.address_key <> ''
  GROUP BY s.id, s.display_name, s.auth_user_id
$$;

/**
 * The Ops order sheet's read: for one Ops order of a storefront campaign
 * (matched to its storefront order by number and campaign, as the registry
 * proves it), each standing claim's sending address, the Ops payment row it
 * imported as (same canonical hash; NULL until imported), how many OTHER
 * members paid from or saved that address, whether this member saved it, and
 * how many addresses this member has paid from in all.
 */
CREATE OR REPLACE FUNCTION storefront.order_payment_senders(p_order_id bigint)
RETURNS TABLE (
  ops_payment_id bigint, tx_hash text, network text, chain text, address text,
  paid_at timestamptz, saved boolean, other_members integer, member_addresses integer
) LANGUAGE sql STABLE
SET search_path = pg_catalog, public, storefront AS $$
  WITH ord AS (
    SELECT so.id AS sf_order_id, so.auth_user_id, o.id AS ops_order_id
    FROM public.orders o
    JOIN storefront.orders so ON so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
    WHERE o.id = p_order_id
      AND COALESCE(o.raw_import->>'source', '') = 'storefront'
  )
  SELECT
    (SELECT pp.id FROM public.payments pp
      WHERE pp.order_id = ord.ops_order_id
        AND (CASE WHEN pp.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(pp.tx_hash) ELSE pp.tx_hash END) = v.tx_hash_canonical
      ORDER BY pp.id LIMIT 1),
    v.tx_hash_canonical, v.network, v.chain, v.address, v.paid_at,
    EXISTS (SELECT 1 FROM storefront.customer_wallets cw
            WHERE cw.auth_user_id = ord.auth_user_id AND cw.chain = v.chain
              AND storefront.customer_wallet_key(cw.chain, cw.address) = v.address_key),
    (SELECT count(*)::integer FROM (
       SELECT x.auth_user_id FROM storefront.v_payment_senders x
       WHERE x.chain = v.chain AND x.address_key = v.address_key
         AND x.auth_user_id IS NOT NULL AND x.auth_user_id IS DISTINCT FROM ord.auth_user_id
       UNION
       SELECT cw.auth_user_id FROM storefront.customer_wallets cw
       WHERE cw.chain = v.chain AND storefront.customer_wallet_key(cw.chain, cw.address) = v.address_key
         AND cw.auth_user_id IS DISTINCT FROM ord.auth_user_id
         AND NOT storefront.customer_wallet_is_ours(cw.auth_user_id, cw.chain, cw.address)
     ) others),
    CASE WHEN ord.auth_user_id IS NULL THEN NULL ELSE
      (SELECT count(DISTINCT (x.chain, x.address_key))::integer FROM storefront.v_payment_senders x
        WHERE x.auth_user_id = ord.auth_user_id) END
  FROM ord
  JOIN storefront.v_payment_senders v ON v.order_kind = 'group_buy' AND v.order_id = ord.sf_order_id
  ORDER BY v.paid_at, v.address
$$;

-- owner-only: no member, shop or storefront role reads another member's wallets
REVOKE ALL ON storefront.v_payment_senders FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.member_payment_wallets(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.wallet_address_members(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.wallet_address_owner(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.order_payment_senders(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.wallet_lookup_chain(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.json_amount_positive(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION storefront.json_amount_zero(text) FROM PUBLIC;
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
SELECT '1790107900_member_paid_from_history.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790107900_member_paid_from_history.sql');
