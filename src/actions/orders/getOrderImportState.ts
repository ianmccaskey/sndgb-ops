import { action } from '@uibakery/data';

/**
 * A campaign's import state (order_import_state, 1790106200), for Campaign
 * Setup and the Import page: the last import that wrote anything (when, by
 * whom or which pass, its counts), the auto-import pass's last look and
 * what it left for a person, when Ops last compared the campaign with the
 * storefront, and the import running now (a lease renewed in the last
 * 5 minutes). No row = nothing has imported or looked yet.
 */
function getOrderImportState() {
  return action('getOrderImportState', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT s.group_buy_id, s.imported_at, s.imported_by, s.imported_trigger, s.import_summary,
             s.checked_at, s.needs_you, s.looked_at,
             CASE WHEN s.lease_token IS NOT NULL AND s.lease_renewed_at > clock_timestamp() - interval '5 minutes'
                  THEN s.lease_holder END AS running_by,
             CASE WHEN s.lease_token IS NOT NULL AND s.lease_renewed_at > clock_timestamp() - interval '5 minutes'
                  THEN s.lease_trigger END AS running_trigger,
             CASE WHEN s.lease_token IS NOT NULL AND s.lease_renewed_at > clock_timestamp() - interval '5 minutes'
                  THEN s.lease_claimed_at END AS running_since
      FROM order_import_state s
      WHERE s.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
    `,
  });
}

export default getOrderImportState;
