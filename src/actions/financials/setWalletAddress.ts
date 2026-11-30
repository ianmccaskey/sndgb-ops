import { action } from '@uibakery/data';

/**
 * Edit a DEFAULT wallet's address in place (1790106000) — what base44,
 * pasted and manual orders verify against; Settings' wallet key follows by
 * trigger. Refused for a buy wallet (add a new one), for one a payment
 * option points at (members were told to pay it), and for an address that
 * is already another wallet; audited. Empty clears it.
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
