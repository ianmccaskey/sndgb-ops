import { action } from '@uibakery/data';

/**
 * Settings → Receiving wallets → Add wallet (1790106000). network 'evm'
 * adds the address on ETH and on Base ("<name> · ETH", "<name> · Base"),
 * 'sol' adds it on Solana. Refusals are plain sentences from
 * public.add_receiving_wallet (bad address, already one of ours, name taken);
 * every row added is audited.
 */
function addReceivingWallet() {
  return action('addReceivingWallet', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT a.id, a.name, a.chain
      FROM public.add_receiving_wallet({{params.name}}::text, {{params.network}}::text,
                                       {{params.address}}::text, {{params.actor}}::text) a
    `,
  });
}

export default addReceivingWallet;
