import { action } from '@uibakery/data';

/**
 * Marks money that landed in a buy's wallet with no hash pasted as handled,
 * with the organizer's reason (1790110000). Every rule is the function's;
 * a second mark returns the first one unchanged (`already`).
 */
function markWalletArrivalHandled() {
  return action('markWalletArrivalHandled', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT * FROM public.mark_wallet_arrival_handled(
        {{params.network}}::text, {{params.tx_hash}}::text, {{params.reason}}::text,
        {{params.summary}}::text, {{params.actor}}::text)
    `,
  });
}

export default markWalletArrivalHandled;
