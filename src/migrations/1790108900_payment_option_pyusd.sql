-- A group buy's payment option may ask for PYUSD on Ethereum or Solana.
--
-- Ian, 2026-12-06: "When adding a payment rail wallet its only allowing me to
-- choose USDC or USDT. We accept USDC, USDT, PYUSD on ethereum and solana. how
-- do I set this up properly so it will verify transactions for these"
--
-- Every verifier already counts PYUSD at face value on those two networks:
-- Ops' on-chain lookup (src/lib/moralis.ts and src/lib/helius.ts token maps,
-- src/lib/txNet.ts STABLES), and p2collective.app's claim check (lib/chains/*,
-- lib/payments/classify.ts STABLES) and wallet lane (lib/wallet/evm-transfer.ts
-- EVM_TOKENS; Solana's Token-2022 mint in lib/chains/solana-tokens.ts). Only
-- the option's token allowlist (1790100800) refused it; 1790106800 lifted the
-- same refusal for sellers' payout wallets.
--
-- PYUSD is not on Base in any of those lists, so a Base option stays USDC or
-- USDT: a member told to send PYUSD on Base would send money nothing counts.
-- The rule only widens, so every existing row passes the new CHECK.
-- Idempotent.

ALTER TABLE storefront.campaign_payment_options
  DROP CONSTRAINT IF EXISTS campaign_payment_options_token_check;
ALTER TABLE storefront.campaign_payment_options
  ADD CONSTRAINT campaign_payment_options_token_check CHECK (
    (rail IN ('eth', 'sol') AND token IN ('USDC', 'USDT', 'PYUSD'))
    OR (rail = 'base' AND token IN ('USDC', 'USDT'))
    OR (rail = 'cash' AND token IN ('ZELLE', 'VENMO', 'PAYPAL'))
  );

INSERT INTO claude_migrations_applied (filename)
SELECT '1790108900_payment_option_pyusd.sql'
WHERE NOT EXISTS (SELECT 1 FROM claude_migrations_applied WHERE filename = '1790108900_payment_option_pyusd.sql');
