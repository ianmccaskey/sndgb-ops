import { action } from '@uibakery/data';

/**
 * Give a DEFAULT wallet that has no address yet its first one (a fresh
 * setup) — 1790106000. Settings' wallet key follows by trigger. An address
 * is never edited or cleared: its balance history and payments belong to
 * it, so a new address is added as a new wallet and made the default.
 * Refused for a buy wallet, a wallet that already has an address, and an
 * address that is already another wallet; audited.
 */
function setWalletAddress() {
  return action('setWalletAddress', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT a.id, a.address
      FROM public.set_wallet_address({{params.wallet_id}}::bigint, {{params.address}}::text, {{params.actor}}::text) a
    `,
  });
}

export default setWalletAddress;
