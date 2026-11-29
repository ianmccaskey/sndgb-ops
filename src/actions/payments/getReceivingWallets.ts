import { action } from '@uibakery/data';

/**
 * The receiving wallets an on-chain lookup nets against
 * (public.order_receiving_wallets, 1790105800), read fresh at click time:
 *  - order_id given: that order, if it is in this campaign (the order
 *    sheet's Verify and the sheet's assistant);
 *  - else the order in this campaign that holds tx_hash on a payment that
 *    is not rejected (a hash is held by ONE order here), for the assistant
 *    on a screen with no order;
 *  - no such order: the Settings wallets (`order_number` NULL).
 * `holders` counts the orders matched; more than one means the caller must
 * not pick (it never happens while one hash is held by one order).
 * One row always.
 */
function getReceivingWallets() {
  return action('getReceivingWallets', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH inp AS (
        SELECT {{params.group_buy_id}}::bigint AS group_buy_id,
               NULLIF({{params.order_id}}::text, '')::bigint AS order_id,
               NULLIF(btrim({{params.tx_hash}}::text), '') AS tx_hash
      ), target AS (
        SELECT o.id, o.order_number
        FROM inp
        JOIN orders o ON o.id = inp.order_id AND o.group_buy_id = inp.group_buy_id
        UNION
        SELECT o.id, o.order_number
        FROM inp
        JOIN payments p
          ON inp.order_id IS NULL AND inp.tx_hash IS NOT NULL
         AND p.status <> 'rejected'
         AND p.tx_hash IS NOT NULL
         -- EVM hashes compare case-insensitively, Solana signatures exactly:
         -- the stored side canonicalised as payments_tx_hash_uniq does
         AND (CASE WHEN p.tx_hash ~ '^0x[0-9a-fA-F]{64}$' THEN lower(p.tx_hash) ELSE p.tx_hash END)
           = (CASE WHEN inp.tx_hash ~* '^0x[0-9a-f]{64}$' THEN lower(inp.tx_hash) ELSE inp.tx_hash END)
        JOIN orders o ON o.id = p.order_id AND o.group_buy_id = inp.group_buy_id
      ), one AS (
        SELECT CASE WHEN COUNT(*) = 1 THEN MIN(id) END AS id, COUNT(*) AS holders FROM target
      )
      SELECT (SELECT t.order_number FROM target t WHERE t.id = one.id) AS order_number,
             one.holders,
             public.order_receiving_wallets(one.id) AS wallets
      FROM one
    `,
  });
}

export default getReceivingWallets;
