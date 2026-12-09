import { action } from '@uibakery/data';

/**
 * Where each sender of a no-hash arrival has paid from before
 * (1790110000): for every address in `senders` (JSON [{chain: 'evm'|'sol',
 * address}]), the campaign's orders a standing payment from it paid, read
 * from the derived paid-from history (storefront.v_payment_senders,
 * 1790107900), and how many members have paid from it in all, because an
 * exchange's withdrawal wallet is shared. Evidence for the person matching
 * the money; it decides nothing and never reaches the assistant.
 */
function listArrivalSenderHistory() {
  return action('listArrivalSenderHistory', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH input AS (
        SELECT DISTINCT btrim(i->>'chain') AS chain, btrim(i->>'address') AS address,
               storefront.customer_wallet_key(btrim(i->>'chain'), btrim(i->>'address')) AS address_key
        FROM jsonb_array_elements(COALESCE(NULLIF({{params.senders}}::text, ''), '[]')::jsonb) i
        WHERE btrim(COALESCE(i->>'chain', '')) IN ('evm', 'sol') AND btrim(COALESCE(i->>'address', '')) <> ''
      )
      SELECT input.chain, input.address,
             (SELECT string_agg(DISTINCT s.order_number, ', ' ORDER BY s.order_number)
              FROM storefront.v_payment_senders s
              WHERE s.chain = input.chain AND s.address_key = input.address_key
                AND s.group_buy_id = {{params.group_buy_id}}::bigint) AS campaign_orders,
             (SELECT count(DISTINCT s.auth_user_id)
              FROM storefront.v_payment_senders s
              WHERE s.chain = input.chain AND s.address_key = input.address_key) AS members
      FROM input
    `,
  });
}

export default listArrivalSenderHistory;
