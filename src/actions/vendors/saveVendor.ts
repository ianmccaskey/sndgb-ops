import { action } from '@uibakery/data';

/**
 * Adds a vendor, or updates one by code. `in_house` (1790105900) marks stock
 * we already own: set when the vendor is added and never changed, so saving
 * an existing code with the other kind returns NO row (the caller says so)
 * instead of tripping the vendors_in_house_fixed trigger.
 */
function saveVendor() {
  return action('saveVendor', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      INSERT INTO vendors (code, name, notes, active, in_house)
      VALUES (
        UPPER(TRIM({{params.code}}::text)),
        {{params.name}}::text,
        NULLIF({{params.notes}}::text, ''),
        {{params.active}}::boolean,
        COALESCE(NULLIF({{params.in_house}}::text, '')::boolean, false)
      )
      ON CONFLICT (code) DO UPDATE SET
        name = EXCLUDED.name,
        notes = EXCLUDED.notes,
        active = EXCLUDED.active
      WHERE vendors.in_house = EXCLUDED.in_house
      RETURNING id, in_house
    `,
  });
}

export default saveVendor;
