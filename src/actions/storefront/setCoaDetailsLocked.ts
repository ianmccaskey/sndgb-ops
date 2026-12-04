import { action } from '@uibakery/data';

/**
 * Lock a campaign's COA details for the lab, or reopen them to members
 * (1790107200). The function takes the campaign's details lock exclusively,
 * so every member save either committed first (and is in what is exported
 * after this) or is refused; audited coa_details_locked / _reopened.
 * changed = false when it already was as asked (another tab).
 */
function setCoaDetailsLocked() {
  return action('setCoaDetailsLocked', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT changed, locked_at, locked_by
      FROM storefront.set_coa_details_locked(
        NULLIF({{params.group_buy_id}}::text, '')::bigint,
        NULLIF({{params.locked}}::text, '')::boolean,
        {{params.actor}}::text)
    `,
  });
}

export default setCoaDetailsLocked;
