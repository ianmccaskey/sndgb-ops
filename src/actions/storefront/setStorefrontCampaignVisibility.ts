import { action } from '@uibakery/data';

/**
 * Who sees a campaign on p2collective.app: 'hidden' (nobody), 'testers'
 * (the tester list only) or 'members' (every signed-in member). The ONLY
 * writer of campaign_settings.published and .tester_preview, through
 * storefront.set_campaign_visibility() (1790106300): it touches no other
 * column, so a stale page can never carry old copy into the flip, and the
 * setup save (upsertStorefrontCampaign) never carries a stale flag the
 * other way.
 *
 * 'testers' and 'members' need an active payment option, 'testers' needs
 * someone on the tester list; every refusal is a plain sentence the page
 * shows. A move to the state the campaign is already in answers
 * changed = false. Audited (campaign_visibility).
 */
function setStorefrontCampaignVisibility() {
  return action('setStorefrontCampaignVisibility', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT v.group_buy_id, v.state, v.changed
      FROM storefront.set_campaign_visibility(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        {{params.state}}::text,
        {{params.actor}}::text
      ) v
    `,
  });
}

export default setStorefrontCampaignVisibility;
