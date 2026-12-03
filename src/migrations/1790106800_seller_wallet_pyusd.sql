-- A seller's payout wallet may take PYUSD, beside USDC and USDT.
--
-- Ian, 2026-12-03: "I want to be able to add PYUSD as a stable coin option
-- for payments in seller stores like Paige and Porgys. When I go to add
-- another wallet it only offers me USDC and USDT for tokens."
--
-- The store's buy side already takes PYUSD from any wallet a seller holds:
-- p2collective-app's destination picker lists one option per (network, token)
-- a seller has a live wallet for (lib/store/choose-rules.ts), its verifier
-- counts PYUSD at face value on Ethereum and Solana (lib/chains/*,
-- lib/payments/classify.ts STABLES, P2 Orders 1790001000 for the house), and
-- the wallet lane sends it (lib/wallet/evm-transfer.ts; Solana's Token-2022
-- mint in lib/wallet/sol-transaction.ts). Only adding the wallet refused it.
-- storefront.seller_wallets has no token CHECK; the refusal was this
-- function's own allowlist, which P2 Seller Portal reaches through
-- portal_add_wallet.
--
-- Only the token rule and its message change. The default settlement wallet
-- stays USDC only (pay-with-any-token settles USDC), so a PYUSD wallet is
-- never made the default, as with USDT. Same signature as 1790103600:
-- CREATE OR REPLACE keeps the owner-only grant (the REVOKE is repeated) and
-- portal_add_wallet, which calls this, needs no change. Idempotent.

CREATE OR REPLACE FUNCTION storefront.shop_add_wallet(p_seller_id bigint, p_actor text, p_rail text, p_token text, p_address text, p_label text, p_make_default text)
RETURNS SETOF storefront.shop_wallet_result
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, storefront, public, pg_temp AS $fn$
DECLARE v_rail text := lower(btrim(COALESCE(p_rail, ''))); v_token text := upper(btrim(COALESCE(p_token, '')));
        v_addr text := btrim(COALESCE(p_address, '')); v_label text := NULLIF(btrim(COALESCE(p_label, '')), '');
        v_mk boolean := lower(btrim(COALESCE(p_make_default, ''))) IN ('true', 'on', '1', 'yes');
        v_key text; v_same storefront.seller_wallets%ROWTYPE; v_def bigint; v_n int; v_isdef boolean; v_id bigint;
BEGIN
  PERFORM storefront.shop_lock_seller(p_seller_id);
  IF v_rail NOT IN ('eth', 'sol') THEN
    RAISE EXCEPTION 'Pick the network this wallet is on.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:rail';
  END IF;
  IF v_token NOT IN ('USDC', 'USDT', 'PYUSD') THEN
    RAISE EXCEPTION 'Pick USDC, USDT or PYUSD.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:token';
  END IF;
  IF char_length(COALESCE(v_label, '')) > 40 THEN
    RAISE EXCEPTION 'Keep the label to 40 characters.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:label';
  END IF;
  IF v_addr = '' THEN
    RAISE EXCEPTION 'Paste your wallet address.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;
  IF v_rail = 'sol' AND v_addr !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' THEN
    RAISE EXCEPTION '%', CASE WHEN v_addr ~ '^0x[0-9a-fA-F]{40}$'
      THEN 'That''s an Ethereum-style address. Pick Ethereum, or paste your Solana address.'
      ELSE 'A Solana address is 32–44 letters and numbers (never 0, O, I or l). Copy it again from your wallet.' END
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;
  IF v_rail = 'eth' AND v_addr !~ '^0x[0-9a-fA-F]{40}$' THEN
    RAISE EXCEPTION '%', CASE WHEN v_addr ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
      THEN 'That looks like a Solana address. Pick Solana, or paste your Ethereum address (0x…).'
      ELSE 'An Ethereum address is 0x followed by 40 letters and numbers (0–9, a–f). Copy it again from your wallet.' END
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;
  IF v_mk AND v_token <> 'USDC' THEN
    RAISE EXCEPTION 'Only a USDC wallet can be the default — pay-with-any-token settles in USDC.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:makeDefault';
  END IF;
  v_key := CASE WHEN v_rail = 'sol' THEN v_addr ELSE lower(v_addr) END;

  PERFORM 1 FROM storefront.seller_wallets w WHERE w.seller_id = p_seller_id ORDER BY w.id FOR UPDATE;
  SELECT w.* INTO v_same FROM storefront.seller_wallets w
   WHERE w.seller_id = p_seller_id AND w.rail::text = v_rail AND w.token = v_token
     AND (CASE WHEN w.rail = 'sol' THEN btrim(w.address) ELSE lower(btrim(w.address)) END) = v_key
   ORDER BY w.active DESC, w.id LIMIT 1;
  IF v_same.id IS NOT NULL AND v_same.active THEN
    RAISE EXCEPTION 'That wallet is already on your list.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END IF;
  SELECT count(*) INTO v_n FROM storefront.seller_wallets w WHERE w.seller_id = p_seller_id AND w.active AND w.rail <> 'cash';
  IF v_n >= 8 THEN
    RAISE EXCEPTION 'You can keep up to 8 wallets. Remove one you no longer use first.' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT w.id INTO v_def FROM storefront.seller_wallets w WHERE w.seller_id = p_seller_id AND w.is_default_settlement;
  v_isdef := v_token = 'USDC' AND (v_mk OR v_def IS NULL);
  IF v_isdef AND v_def IS NOT NULL THEN
    -- clear first: the one-default index is checked row by row
    UPDATE storefront.seller_wallets SET is_default_settlement = false WHERE id = v_def AND seller_id = p_seller_id;
  END IF;
  BEGIN
    IF v_same.id IS NOT NULL THEN
      UPDATE storefront.seller_wallets SET active = true, address = v_addr, label = v_label, is_default_settlement = v_isdef
       WHERE id = v_same.id AND seller_id = p_seller_id;
      v_id := v_same.id;
    ELSE
      INSERT INTO storefront.seller_wallets (seller_id, rail, token, address, label, is_default_settlement)
      VALUES (p_seller_id, v_rail::public.payment_rail, v_token, v_addr, v_label, v_isdef) RETURNING id INTO v_id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'That wallet is already on your list.' USING ERRCODE = 'invalid_parameter_value', HINT = 'field:address';
  END;
  PERFORM storefront.shop_audit('storefront.seller_wallets', v_id,
    CASE WHEN v_same.id IS NOT NULL THEN 'wallet_restored' ELSE 'wallet_added' END, p_actor, NULL,
    jsonb_build_object('rail', v_rail, 'token', v_token, 'address', v_addr, 'label', v_label, 'isDefault', v_isdef,
                       'previousDefault', CASE WHEN v_isdef THEN v_def END));
  RETURN QUERY SELECT v_id, v_isdef, v_same.id IS NOT NULL, CASE WHEN v_isdef THEN v_def END,
    CASE WHEN v_isdef THEN 'Wallet added as your default.' ELSE 'Wallet added.' END;
END
$fn$;
REVOKE EXECUTE ON FUNCTION storefront.shop_add_wallet(bigint, text, text, text, text, text, text) FROM PUBLIC;

INSERT INTO claude_migrations_applied (filename)
SELECT '1790106800_seller_wallet_pyusd.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790106800_seller_wallet_pyusd.sql');
