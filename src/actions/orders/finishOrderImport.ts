import { action } from '@uibakery/data';

/**
 * Give the import lease back and record what the run did
 * (finish_order_import, 1790106200): `imported` stamps the campaign's last
 * import (who, what started it, the counts in `summary`); `checked` (the
 * auto-import pass) stamps its look and replaces the "needs you" list;
 * `audit` writes one run row on the campaign when something was written.
 * Only the lease's own token finishes it — `finished` false means the lease
 * was taken over and nothing was recorded.
 */
function finishOrderImport() {
  return action('finishOrderImport', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT finish_order_import(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        NULLIF({{params.token}}::text, '')::uuid,
        NULLIF(btrim({{params.actor}}::text), ''),
        NULLIF(btrim({{params.trigger}}::text), ''),
        COALESCE(NULLIF({{params.imported}}::text, '')::boolean, false),
        NULLIF({{params.summary}}::text, '')::jsonb,
        COALESCE(NULLIF({{params.checked}}::text, '')::boolean, false),
        NULLIF({{params.needs_you}}::text, '')::jsonb,
        COALESCE(NULLIF({{params.audit}}::text, '')::boolean, false)
      ) AS finished
    `,
  });
}

export default finishOrderImport;
