import { action } from '@uibakery/data';

/**
 * Claim the campaign's import lease (claim_order_import, 1790106200) before
 * an import touches anything — the Import button's run and the auto-import
 * pass's alike, so two tabs or two operators never import one campaign at
 * once. One row back: `token` set = the lease is this run's; `token` NULL =
 * another run holds it (holder, trigger, since and last renewal say whose).
 * A lease not renewed for 5 minutes is taken over.
 */
function claimOrderImport() {
  return action('claimOrderImport', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT o_token::text AS token, o_holder AS holder, o_trigger AS trigger,
             o_claimed_at AS claimed_at, o_renewed_at AS renewed_at
      FROM claim_order_import(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        NULLIF(btrim({{params.holder}}::text), ''),
        NULLIF(btrim({{params.trigger}}::text), '')
      )
    `,
  });
}

export default claimOrderImport;
