import { action } from '@uibakery/data';

/** Whether the campaign's COA details went to the lab (1790107200): one row while locked, none while members may change them. */
function getCoaDetailsLock() {
  return action('getCoaDetailsLock', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT l.group_buy_id, l.locked_at, l.locked_by
      FROM storefront.campaign_coa_details_locks l
      WHERE l.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
    `,
  });
}

export default getCoaDetailsLock;
