import { action } from '@uibakery/data';

/**
 * The images a campaign shows on p2collective.app (1790106700): its card
 * image, its banner and one per product line, each with the stored file's
 * key in the p2collective-media bucket, its type and size. Empty slots have
 * no row.
 */
function listCampaignMedia() {
  return action('listCampaignMedia', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.group_buy_id, s.slot, s.group_buy_product_id, m.id AS media_id, m.spaces_key, m.mime, m.bytes,
             m.width, m.height, s.set_by, s.set_at
      FROM storefront.campaign_media_slots s
      JOIN storefront.media m ON m.id = s.media_id
      WHERE s.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
      ORDER BY s.slot, s.group_buy_product_id
    `,
  });
}

export default listCampaignMedia;
