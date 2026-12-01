import { action } from '@uibakery/data';

/**
 * After an import, the digest of every storefront row whose results were
 * all ok (record_storefront_import_digests, 1790106200): rows is a JSON
 * array of {id, digest} — the storefront order id and the source_digest the
 * run imported. Only orders of this campaign are recorded. The auto-import
 * pass then leaves a row alone until the storefront changes it; a row left
 * out (red, held, or a failed recording) is simply looked at again.
 */
function recordStorefrontImportDigests() {
  return action('recordStorefrontImportDigests', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT record_storefront_import_digests(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        NULLIF({{params.rows}}::text, '')::jsonb
      ) AS recorded
    `,
  });
}

export default recordStorefrontImportDigests;
