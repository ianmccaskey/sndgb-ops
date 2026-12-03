import { action } from '@uibakery/data';

/**
 * Empty one image slot of a campaign (storefront.clear_campaign_media,
 * 1790106700): members stop seeing it at their next page load. changed =
 * false when the slot was already empty (removed in another tab). Audited.
 */
function clearCampaignMedia() {
  return action('clearCampaignMedia', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT c.changed
      FROM storefront.clear_campaign_media(
             NULLIF({{params.group_buy_id}}::text, '')::bigint,
             {{params.slot}}::text,
             NULLIF({{params.group_buy_product_id}}::text, '')::bigint,
             {{params.actor}}::text) c
    `,
  });
}

export default clearCampaignMedia;
