import { action } from '@uibakery/data';

/**
 * Keep this run's import lease alive (every 30 s, before the next order).
 * Zero rows = the token no longer holds it (taken over after 5 minutes
 * without a renewal): the run stops before writing anything more.
 */
function renewOrderImport() {
  return action('renewOrderImport', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      UPDATE order_import_state
      SET lease_renewed_at = clock_timestamp()
      WHERE group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
        AND lease_token = NULLIF({{params.token}}::text, '')::uuid
      RETURNING group_buy_id
    `,
  });
}

export default renewOrderImport;
