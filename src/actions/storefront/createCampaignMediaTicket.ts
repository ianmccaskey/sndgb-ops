import { action } from '@uibakery/data';

/**
 * A one-time upload ticket for one image slot of a campaign
 * (storefront.campaign_media_ticket, 1790106700): slot 'card', 'banner' or
 * 'product' (with the line's group_buy_product_id). The page sends the file
 * to p2collective.app with it; the ticket lives 15 minutes, attaches one
 * file, and the attach is audited under `actor`. Refusals are plain
 * sentences (no storefront row yet, a line of another campaign).
 */
function createCampaignMediaTicket() {
  return action('createCampaignMediaTicket', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT storefront.campaign_media_ticket(
               NULLIF({{params.group_buy_id}}::text, '')::bigint,
               {{params.slot}}::text,
               NULLIF({{params.group_buy_product_id}}::text, '')::bigint,
               {{params.actor}}::text) AS ticket
    `,
  });
}

export default createCampaignMediaTicket;
