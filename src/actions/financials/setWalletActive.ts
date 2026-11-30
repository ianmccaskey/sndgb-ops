import { action } from '@uibakery/data';

/**
 * Retire or reactivate a buy wallet — its ETH and Base rows together for an
 * EVM wallet (1790106000). Refused for a default wallet and for one an
 * active payment option still offers; audited. A retired wallet drops out
 * of wallet coverage and the Planner, so retire it once it is empty.
 */
function setWalletActive() {
  return action('setWalletActive', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT a.id, a.active
      FROM public.set_wallet_active({{params.wallet_id}}::bigint, {{params.active}}::boolean, {{params.actor}}::text) a
    `,
  });
}

export default setWalletActive;
