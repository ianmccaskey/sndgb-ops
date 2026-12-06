import { action } from '@uibakery/data';

/**
 * Add a wallet (eth/sol/base: token + one of OUR wallets; USDC or USDT, and
 * PYUSD too on eth/sol) or a cash handle
 * (cash: token = ZELLE/VENMO/PAYPAL, address = the handle) members can pay
 * on. A crypto option names a wallets row (1790106000): its address is
 * copied from that wallet, and the payment_option_wallet trigger refuses a
 * wallet on another network or a retired one with a plain sentence.
 * Options are never edited in place — a wrong one is retired (active =
 * false) and a new row added, so orders keep pointing at what they were
 * told to pay. Duplicate (rail, token, address) is refused by the unique
 * index.
 */
function addStorefrontPaymentOption() {
  return action('addStorefrontPaymentOption', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH inp AS (
        SELECT {{params.group_buy_id}}::bigint AS group_buy_id,
               {{params.rail}}::payment_rail AS rail,
               upper(btrim({{params.token}}::text)) AS token,
               btrim({{params.address}}::text) AS address,
               NULLIF(btrim({{params.wallet_id}}::text), '')::bigint AS wallet_id,
               NULLIF(btrim({{params.label}}::text), '') AS label,
               COALESCE(NULLIF({{params.sort}}::text, '')::int, 0) AS sort
      )
      INSERT INTO storefront.campaign_payment_options (group_buy_id, rail, token, address, wallet_id, label, active, sort)
      SELECT inp.group_buy_id, inp.rail, inp.token,
             -- the trigger copies the wallet's address onto a crypto option
             CASE WHEN inp.rail = 'cash' THEN inp.address ELSE '' END,
             CASE WHEN inp.rail = 'cash' THEN NULL ELSE inp.wallet_id END,
             inp.label, true, inp.sort
      FROM inp
      -- the token is what members are told to send: an allowlist, never free text
      -- (the same rule is a CHECK on the table, migrations 1790100800 / 1790108900:
      -- PYUSD on Ethereum and Solana, never on Base, where nothing counts it)
      WHERE (inp.rail IN ('eth', 'sol') AND inp.token IN ('USDC', 'USDT', 'PYUSD') AND inp.wallet_id IS NOT NULL)
         OR (inp.rail = 'base' AND inp.token IN ('USDC', 'USDT') AND inp.wallet_id IS NOT NULL)
         OR (inp.rail = 'cash' AND inp.token IN ('ZELLE', 'VENMO', 'PAYPAL') AND inp.address <> '')
      RETURNING id
    `,
  });
}

export default addStorefrontPaymentOption;
