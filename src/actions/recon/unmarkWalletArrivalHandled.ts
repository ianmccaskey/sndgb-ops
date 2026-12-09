import { action } from '@uibakery/data';

/** Puts a handled wallet arrival back on the no-hash list, audited (1790110000). */
function unmarkWalletArrivalHandled() {
  return action('unmarkWalletArrivalHandled', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT * FROM public.unmark_wallet_arrival_handled(
        {{params.network}}::text, {{params.tx_hash}}::text, {{params.actor}}::text)
    `,
  });
}

export default unmarkWalletArrivalHandled;
