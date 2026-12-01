import { action } from '@uibakery/data';

/**
 * Take a member off the tester list (storefront.remove_campaign_tester,
 * 1790106300). No row back when they were not on it. A campaign in tester
 * preview stays in preview; with nobody on the list, nobody sees it.
 */
function removeStorefrontTester() {
  return action('removeStorefrontTester', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.auth_user_id, r.changed
      FROM storefront.remove_campaign_tester({{params.auth_user_id}}::text, {{params.actor}}::text) r
    `,
  });
}

export default removeStorefrontTester;
