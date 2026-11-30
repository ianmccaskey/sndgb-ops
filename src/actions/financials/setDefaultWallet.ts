import { action } from '@uibakery/data';

/**
 * Make a wallet (and, for an EVM wallet, its row on the other EVM network)
 * the default that base44, pasted and manual orders verify against
 * (1790106000). Settings' wallet keys follow by trigger; audited.
 */
function setDefaultWallet() {
  return action('setDefaultWallet', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT d.id, d.chain
      FROM public.set_default_wallet({{params.wallet_id}}::bigint, {{params.actor}}::text) d
    `,
  });
}

export default setDefaultWallet;
