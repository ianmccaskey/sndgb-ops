import { action } from '@uibakery/data';

/**
 * Campaign Setup → "Open for orders": sets the campaign's status to `open`
 * and NOTHING else. updateGroupBuy writes the whole row from the form, so a
 * one-click shortcut built on it would put back the name, fees and dates
 * this tab loaded over whatever another tab saved since. Returns no row when
 * the campaign is already open (or gone); the caller just re-reads.
 */
function openGroupBuyForOrders() {
  return action('openGroupBuyForOrders', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      UPDATE group_buys SET status = 'open'::group_buy_status
      WHERE id = NULLIF({{params.id}}::text, '')::bigint
        AND status <> 'open'::group_buy_status
      RETURNING id
    `,
  });
}

export default openGroupBuyForOrders;
