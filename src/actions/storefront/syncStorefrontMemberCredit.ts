import { action } from '@uibakery/data';

/**
 * Keep a storefront order's member account credit on its copy here
 * (1790107400): the member spent credit on p2collective.app, which pays that
 * much of the order, so recon reads due = billed − credits and P&L books it
 * as "Customer credits" against this buy. The import calls this for every
 * storefront order it writes; the function reads the amount from the
 * storefront order itself (matched by id, campaign and number), never from
 * the caller, and is the only writer of the order's 'member_credit' row.
 * Idempotent: one row back, changed false when nothing moved; no row for an
 * order that is not a storefront order.
 */
function syncStorefrontMemberCredit() {
  return action('syncStorefrontMemberCredit', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.order_id, s.credit_usd, s.changed
      FROM public.sync_storefront_member_credit(
        NULLIF({{params.order_id}}::text, '')::bigint,
        {{params.actor}}::text
      ) s
    `,
  });
}

export default syncStorefrontMemberCredit;
