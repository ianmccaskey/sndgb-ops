import { action } from '@uibakery/data';

/**
 * Put a member on the tester list by the email of their p2collective.app
 * account (storefront.add_campaign_tester, 1790106300). An unknown email
 * refuses with a plain sentence; a member already on the list answers
 * changed = false. Audited by member id, never by email.
 */
function addStorefrontTester() {
  return action('addStorefrontTester', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT a.auth_user_id, a.changed
      FROM storefront.add_campaign_tester({{params.email}}::text, {{params.actor}}::text) a
    `,
  });
}

export default addStorefrontTester;
