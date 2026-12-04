import { action } from '@uibakery/data';

/**
 * The p2collective.app member whose account uses this email, for Orders →
 * Add order on a storefront campaign (1790107300): the name and ship-to on
 * their account, whether the app would let them order in this campaign now
 * (suspended sign-in, the Group buys switch, the tester list for a campaign
 * in tester preview), and their live orders in this campaign (the order the
 * organizer fee rides on, and the "already has an open order" question).
 * No row when no account uses the email. Read-only; the storefront decides
 * again when it places the order, and the database resolves the member
 * again when the ticket is minted.
 */
function findStorefrontMember() {
  return action('findStorefrontMember', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT cp.auth_user_id::text AS auth_user_id, cp.email::text AS email, cp.display_name,
             -- digit-only text would come back as a number (src/actions/AGENTS.md): read through lib/dbText.ts
             '#' || cp.phone AS phone,
             cp.address_line1, cp.address_line2, cp.city, cp.state_code, '#' || cp.postal_code AS postal_code,
             (COALESCE(u.banned, false) AND (u."banExpires" IS NULL OR u."banExpires" > now())) AS suspended,
             COALESCE(ma.group_buys, true) AS group_buys_open,
             EXISTS (SELECT 1 FROM storefront.campaign_testers t WHERE t.auth_user_id = cp.auth_user_id) AS is_tester,
             COALESCE((
               SELECT json_agg(json_build_object('order_number', o.order_number, 'status', o.status::text,
                                                 'total_usd', o.total_usd, 'admin_fee_usd', o.admin_fee_usd,
                                                 'placed_at', o.placed_at, 'placed_by', o.placed_by)
                               ORDER BY o.placed_at, o.id)
               FROM storefront.orders o
               WHERE o.auth_user_id = cp.auth_user_id
                 AND o.group_buy_id = NULLIF({{params.group_buy_id}}::text, '')::bigint
                 AND o.status <> 'cancelled'
             ), '[]'::json) AS orders
      FROM storefront.customer_profiles cp
      LEFT JOIN neon_auth."user" u ON u.id = cp.auth_user_id
      LEFT JOIN storefront.member_access ma ON ma.auth_user_id = cp.auth_user_id
      WHERE cp.email = lower(btrim({{params.email}}::text))::citext
    `,
  });
}

export default findStorefrontMember;
