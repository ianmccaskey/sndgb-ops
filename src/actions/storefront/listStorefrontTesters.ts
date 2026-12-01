import { action } from '@uibakery/data';

/**
 * The members who see a campaign in tester preview (1790106300): one list
 * for every campaign. A tester whose p2collective.app account is gone is
 * left out, as set_campaign_visibility() leaves them out of its count.
 */
function listStorefrontTesters() {
  return action('listStorefrontTesters', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT t.auth_user_id::text AS auth_user_id, u.email, u.name, t.added_at, t.added_by
      FROM storefront.campaign_testers t
      JOIN neon_auth."user" u ON u.id = t.auth_user_id
      ORDER BY t.added_at, t.auth_user_id
    `,
  });
}

export default listStorefrontTesters;
