import { action } from '@uibakery/data';

/**
 * Every wallet of ours (1790106000): the default per network (is_default,
 * what base44 and manual orders verify against) and each buy's own wallets,
 * with how many payment options point at it (any campaign; active ones
 * separately — a wallet still offered to members cannot be retired).
 */
function listWallets() {
  return action('listWallets', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT w.id, w.name, w.chain, w.address, w.active, w.is_default,
             s.balance_usd AS latest_balance_usd, s.native_balance AS latest_native_balance,
             s.taken_at AS latest_snapshot_at, s.source AS latest_source,
             s.breakdown AS latest_breakdown,
             (SELECT count(*) FROM storefront.campaign_payment_options c WHERE c.wallet_id = w.id) AS option_count,
             (SELECT count(*) FROM storefront.campaign_payment_options c WHERE c.wallet_id = w.id AND c.active) AS active_option_count
      FROM wallets w
      LEFT JOIN LATERAL (
        SELECT balance_usd, native_balance, taken_at, source, breakdown
        FROM wallet_snapshots ws WHERE ws.wallet_id = w.id
        ORDER BY taken_at DESC LIMIT 1
      ) s ON true
      ORDER BY w.id
    `,
  });
}

export default listWallets;
