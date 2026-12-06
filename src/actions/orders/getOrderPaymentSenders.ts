import { action } from '@uibakery/data';

/**
 * Where a storefront order's payments came FROM (1790107900,
 * storefront.order_payment_senders), for the order sheet: one row per
 * standing claim (verified or short) and sending address that is not ours,
 * read from the address list the storefront recorded when it found the
 * transaction on-chain. `ops_payment_id` is the Ops payment the claim
 * imported as (same canonical hash; NULL until imported); `saved`: the
 * member saved this address on their account; `other_members`: how many
 * OTHER members paid from or saved it (an exchange's wallet reads as many);
 * `member_addresses`: how many addresses this member has paid from in all.
 * No row for a base44, pasted or manual order. Its own load, kept out of
 * getOrder: that row feeds the assistant's facts, and these are member
 * fields. Read-only; nothing gates, verifies or re-points a payment on it.
 * Addresses are '#'-guarded (strip with lib/dbText).
 */
function getOrderPaymentSenders() {
  return action('getOrderPaymentSenders', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.ops_payment_id, s.tx_hash, s.network, s.chain,
             '#' || s.address AS address, s.paid_at, s.saved, s.other_members, s.member_addresses
      FROM storefront.order_payment_senders(NULLIF({{params.order_id}}::text, '')::bigint) s
    `,
  });
}

export default getOrderPaymentSenders;
