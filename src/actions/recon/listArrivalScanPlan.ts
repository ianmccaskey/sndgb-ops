import { action } from '@uibakery/data';

/**
 * The wallets Reconciliation scans for money that arrived with no hash
 * pasted (1790110000, src/lib/walletArrivals.ts): one row per network and
 * address the campaign's crypto payment options name, retired options
 * included (a late payment still lands there). An EVM option's address is
 * scanned on Ethereum AND Base, as public.order_receiving_wallets checks it
 * on both. `since` is an hour before the campaign's first storefront order:
 * nothing before it pays this buy. `ours` is the same list of our wallets an
 * order's on-chain check judges signers against (order_receiving_wallets
 * with no order), so a move between our own wallets reads as ours here too.
 * `other_campaigns` names any other campaign whose options use the same
 * address: an arrival there may be for either. No rows for a campaign
 * without crypto options (base44 orders pay the shared Settings wallets).
 */
function listArrivalScanPlan() {
  return action('listArrivalScanPlan', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH opt AS (
        SELECT CASE WHEN c.rail::text = 'sol' THEN 'sol' ELSE 'evm' END AS family,
               btrim(c.address) AS address,
               string_agg(DISTINCT c.token, ', ' ORDER BY c.token) AS tokens,
               bool_or(c.active) AS active
        FROM storefront.campaign_payment_options c
        WHERE c.group_buy_id = {{params.group_buy_id}}::bigint
          AND c.rail::text IN ('eth', 'base', 'sol')
          AND btrim(COALESCE(c.address, '')) <> ''
        GROUP BY 1, 2
      ), first_order AS (
        SELECT min(so.placed_at) AS at
        FROM storefront.orders so
        WHERE so.group_buy_id = {{params.group_buy_id}}::bigint
      ), nets(network, family) AS (
        VALUES ('eth', 'evm'), ('base', 'evm'), ('sol', 'sol')
      ), ours AS (
        SELECT e.key AS network, e.value -> 'ours' AS ours
        FROM jsonb_each(public.order_receiving_wallets(NULL)) e
      )
      SELECT n.network, opt.address, opt.tokens, opt.active,
             (fo.at - interval '1 hour') AS since,
             COALESCE(ours.ours, '[]'::jsonb) AS ours,
             (SELECT w.name FROM public.wallets w
              WHERE w.chain::text = n.network
                AND CASE WHEN n.family = 'evm' THEN lower(btrim(w.address)) = lower(opt.address) ELSE btrim(w.address) = opt.address END
              ORDER BY w.is_default DESC, w.id LIMIT 1) AS wallet_name,
             (SELECT string_agg(DISTINCT g.name, ', ' ORDER BY g.name)
              FROM storefront.campaign_payment_options c2
              JOIN public.group_buys g ON g.id = c2.group_buy_id
              WHERE c2.group_buy_id <> {{params.group_buy_id}}::bigint
                AND c2.rail::text IN ('eth', 'base', 'sol')
                AND (CASE WHEN c2.rail::text = 'sol' THEN 'sol' ELSE 'evm' END) = n.family
                AND CASE WHEN n.family = 'evm' THEN lower(btrim(c2.address)) = lower(opt.address) ELSE btrim(c2.address) = opt.address END
             ) AS other_campaigns
      FROM opt
      JOIN nets n ON n.family = opt.family
      CROSS JOIN first_order fo
      LEFT JOIN ours ON ours.network = n.network
      WHERE fo.at IS NOT NULL
      ORDER BY CASE n.network WHEN 'sol' THEN 0 WHEN 'eth' THEN 1 ELSE 2 END, opt.address
    `,
  });
}

export default listArrivalScanPlan;
