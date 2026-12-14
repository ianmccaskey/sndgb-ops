import { action } from '@uibakery/data';

/**
 * Orders eligible to pack/ship: reconciled (matched/over on verified
 * money) and not held. A pending hash on a paid order is not a gate.
 *
 * Multi-shipment model: an order can have MANY shipments (partial boxes,
 * one tracking each). Everything here derives from AGGREGATES over the
 * order's non-voided shipments (refund_status <> 'SUCCESS') — never a
 * "latest row". Per-line packing math:
 *   effective  = COALESCE(qty_override, qty), removed lines excluded
 *   attributed = SUM(shipment_items.qty) over non-voided shipments,
 *                drafts INCLUDED (a draft reserves its quantities)
 *   shipped    = same sum over FINALIZED rows only
 *   remaining  = GREATEST(effective - attributed, 0)
 * 'ready' = money-gated orders with remaining packable work — a partially
 * shipped order stays here (badged) until its last box is drafted.
 *
 * PERFORMANCE: the per-order item aggregate lives in a MATERIALIZED CTE,
 * scoped to the campaign (order_items only ever reference their own
 * campaign's group_buy_products — importUpsertOrder refuses cross-campaign
 * adoption). Inlined, the planner misestimated the recon filter to 1 row
 * and nested-loop re-ran the whole aggregate once PER ORDER: 4.9s on 618
 * orders (2.3M buffer hits). Materialized it runs once: ~45ms.
 *
 * Product filters: product_ids is a CSV of product ids ('' = off);
 * filter_mode 'contains' = order has REMAINING packable work on at least
 * one product in the set (other items allowed); 'only' = additionally no
 * remaining packable work OUTSIDE the set. Both key on remaining (not
 * line existence): the filters exist to batch PACKING work, so a line
 * already fully shipped/reserved neither qualifies an order nor
 * disqualifies it. Vendor-direct lines never count — not in your box.
 * Both modes read packable_json (exactly the remaining>0, non-direct,
 * non-digital, non-removed lines) instead of re-summing shipments per
 * order — same semantics, none of the correlated work.
 *
 * ship_speed (1790107100): an order the member paid to send by UPS 2nd Day
 * Air or Next Day Air, read live from storefront.orders; such orders sort
 * first and Fulfillment flags them (src/lib/shipSpeed.ts).
 *
 * A box may carry several orders (1790109100): an order's shipment state
 * reads every box it is IN (shipment_orders), its label cost only the boxes
 * it leads (one label, counted once). box_key (md5 of order_box_key, NULL
 * for an order that never shares a box) is equal for paid storefront orders
 * of one member to one name and address — every tab lists those orders as
 * one row under the earliest number (src/lib/orderPackages.ts, Ian
 * 2026-12-14), each product summed across them from packable_json (Ready),
 * shipped_json (Shipped) or items_json (the rest).
 *
 * ships_alone (1790109900): the member chose at checkout to ship the order
 * on its own and paid its own shipping, read live like the speed; its
 * box_key is NULL, so it never groups or shares a box.
 *
 * The Direct ship tab groups by box_key too (1790110800): a member's orders
 * to one name and address are one row, its kits summed from
 * direct_outstanding_json (sku, qty, vendor), and "Vendor shipped" records
 * each vendor's package across them (mark_direct_lines_shipped).
 */
function listFulfillmentQueue() {
  return action('listFulfillmentQueue', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH sel AS (
        SELECT unnest(string_to_array(NULLIF({{params.product_ids}}::text, ''), ','))::bigint AS pid
      ), it AS MATERIALIZED (
        -- all packing math uses the EFFECTIVE quantity; locally-removed
        -- lines vanish from fulfillment entirely, and DIGITAL products
        -- (COA certificates) never enter packing math at all — they are
        -- delivered digitally, not boxed
        SELECT oi.order_id,
               string_agg(p.sku_code || ' (' || COALESCE(oi.qty_override, oi.qty) || ')', '; ' ORDER BY p.sku_code)
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital) AS items_summary,
               COALESCE(SUM(COALESCE(oi.qty_override, oi.qty)) FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital), 0) AS item_count,
               -- the same lines as a list, so a row of several orders sums
               -- each product across them on the tabs that show what was
               -- ordered (Packed, Shipped, On hold, All)
               jsonb_agg(jsonb_build_object('sku', p.sku_code, 'qty', COALESCE(oi.qty_override, oi.qty)))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital) AS items_json,
               -- what is STILL to pack after existing shipments/drafts
               string_agg(p.sku_code || ' (' || GREATEST(COALESCE(oi.qty_override, oi.qty) - att.attributed, 0) || ')', '; ' ORDER BY p.sku_code)
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital
                         AND COALESCE(oi.qty_override, oi.qty) - att.attributed > 0) AS remaining_summary,
               COALESCE(SUM(GREATEST(COALESCE(oi.qty_override, oi.qty) - att.attributed, 0))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital), 0) AS remaining_packable_qty,
               COALESCE(SUM(LEAST(att.shipped, COALESCE(oi.qty_override, oi.qty)))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital), 0) AS shipped_packable_qty,
               -- per-product remaining for the client-side session pool
               jsonb_agg(jsonb_build_object('product_id', p.id, 'sku', p.sku_code,
                                            'remaining', GREATEST(COALESCE(oi.qty_override, oi.qty) - att.attributed, 0)))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital
                         AND COALESCE(oi.qty_override, oi.qty) - att.attributed > 0) AS packable_json,
               -- per-product FINALIZED shipped units (same LEAST clamp as
               -- shipped_packable_qty) — feeds the Shipped tab's per-product
               -- totals strip; drafts are reservations, not shipped evidence
               jsonb_agg(jsonb_build_object('product_id', p.id, 'sku', p.sku_code,
                                            'shipped', LEAST(att.shipped, COALESCE(oi.qty_override, oi.qty))))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital
                         AND att.shipped > 0) AS shipped_json,
               -- per-line FINALIZED evidence for the upstream check, keyed
               -- by the ordering app's product id — includes fully-drafted
               -- lines (packable_json drops them), because a draft is not
               -- shipped evidence
               jsonb_agg(jsonb_build_object('ext', cpl.external_id,
                                            'effective', COALESCE(oi.qty_override, oi.qty),
                                            'shipped', LEAST(att.shipped, COALESCE(oi.qty_override, oi.qty))))
                 FILTER (WHERE NOT oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital
                         AND cpl.external_id IS NOT NULL) AS upstream_check_json,
               -- digital lines are excluded from the DIRECT side too: even a
               -- (mis)flagged digital+direct combination is not vendor
               -- shipping work and must not enter the direct queue or the
               -- bulk-stamp id list
               string_agg(p.sku_code || ' (' || COALESCE(oi.qty_override, oi.qty) || ')', '; ' ORDER BY p.sku_code)
                 FILTER (WHERE oi.direct_ship AND oi.removed_at IS NULL AND NOT p.digital) AS direct_items_summary,
               -- what the vendor STILL owes — the direct tab's row text and
               -- the bulk button's confirm show this, so the confirmation
               -- lists exactly the lines the bulk action will stamp
               string_agg(p.sku_code || ' (' || COALESCE(oi.qty_override, oi.qty) || ')', '; ' ORDER BY p.sku_code)
                 FILTER (WHERE oi.direct_ship AND oi.direct_fulfilled_at IS NULL AND oi.removed_at IS NULL AND NOT p.digital) AS direct_outstanding_summary,
               -- the ids behind that summary — the bulk button passes them
               -- back so the stamp is anchored to exactly what was confirmed
               string_agg(oi.id::text, ',' ORDER BY oi.id)
                 FILTER (WHERE oi.direct_ship AND oi.direct_fulfilled_at IS NULL AND oi.removed_at IS NULL AND NOT p.digital) AS direct_outstanding_ids,
               -- the same lines with their vendor, so the Direct ship tab
               -- sums a member's orders to one address into one package per
               -- vendor (1790110800)
               jsonb_agg(jsonb_build_object('sku', p.sku_code, 'qty', COALESCE(oi.qty_override, oi.qty),
                                            'vendor', COALESCE(v.code, '')))
                 FILTER (WHERE oi.direct_ship AND oi.direct_fulfilled_at IS NULL AND oi.removed_at IS NULL AND NOT p.digital) AS direct_outstanding_json,
               -- digital lines are neutral for the all-direct classification
               bool_and(oi.direct_ship) FILTER (WHERE oi.removed_at IS NULL AND NOT p.digital) AS all_direct,
               bool_or(oi.direct_ship AND oi.direct_fulfilled_at IS NULL AND oi.removed_at IS NULL AND NOT p.digital) AS direct_outstanding
        FROM order_items oi
        JOIN group_buy_products gbp ON gbp.id = oi.group_buy_product_id
        JOIN products p ON p.id = gbp.product_id
        LEFT JOIN vendors v ON v.id = gbp.vendor_id
        -- ordering-app product id in this campaign (1790101900), keying
        -- the upstream shipped check
        LEFT JOIN campaign_product_links cpl
          ON cpl.group_buy_id = gbp.group_buy_id AND cpl.product_id = p.id
        LEFT JOIN LATERAL (
          SELECT COALESCE(sum(si.qty), 0) AS attributed,
                 COALESCE(sum(si.qty) FILTER (WHERE sh.finalized_at IS NOT NULL), 0) AS shipped
          FROM shipment_items si
          JOIN shipments sh ON sh.id = si.shipment_id
          WHERE si.order_item_id = oi.id
            AND COALESCE(sh.refund_status, '') <> 'SUCCESS'
        ) att ON true
        WHERE gbp.group_buy_id = {{params.group_buy_id}}::bigint
        GROUP BY oi.order_id
      )
      SELECT o.id, o.order_number, o.external_id, c.display_name AS customer_name,
             o.contact_name, o.contact_email::text AS contact_email, o.contact_phone,
             o.address_line1, o.address_line2, o.city, o.state_code, o.postal_code,
             o.hold_shipping, o.customer_note, o.admin_note,
             o.shipping_insurance_usd, o.shipping_insurance_override_usd,
             r.recon_status,
             -- unresolved hashes on a paid order: shown, never a gate
             COALESCE(r.pending_payment_count, 0) AS pending_payment_count,
             -- items WE pack; vendor-direct lines live in direct_items_summary
             COALESCE(it.items_summary, '') AS items_summary,
             COALESCE(it.item_count, 0) AS item_count,
             COALESCE(it.items_json, '[]'::jsonb) AS items_json,
             COALESCE(it.remaining_summary, '') AS remaining_summary,
             COALESCE(it.remaining_packable_qty, 0) AS remaining_packable_qty,
             COALESCE(it.shipped_packable_qty, 0) AS shipped_packable_qty,
             COALESCE(it.packable_json, '[]'::jsonb) AS packable_json,
             COALESCE(it.shipped_json, '[]'::jsonb) AS shipped_json,
             COALESCE(it.upstream_check_json, '[]'::jsonb) AS upstream_check_json,
             COALESCE(it.direct_items_summary, '') AS direct_items_summary,
             COALESCE(it.direct_outstanding_summary, '') AS direct_outstanding_summary,
             COALESCE(it.direct_outstanding_ids, '') AS direct_outstanding_ids,
             COALESCE(it.direct_outstanding_json, '[]'::jsonb) AS direct_outstanding_json,
             COALESCE(it.all_direct, false) AS all_direct,
             COALESCE(it.direct_outstanding, false) AS direct_outstanding,
             -- derived order-level shipment state (NULL = nothing active)
             CASE
               WHEN COALESCE(s.ship_count, 0) = 0 THEN NULL
               WHEN COALESCE(it.shipped_packable_qty, 0) > 0
                    AND COALESCE(it.remaining_packable_qty, 0) > 0 THEN 'partial'
               ELSE CASE s.max_rank WHEN 5 THEN 'delivered' WHEN 4 THEN 'reshipped'
                                    WHEN 3 THEN 'shipped' WHEN 2 THEN 'packed' ELSE 'pending' END
             END AS shipment_state,
             COALESCE(s.ship_count, 0) AS shipment_count,
             COALESCE(s.has_draft, false) AS has_draft,
             COALESCE(s.draft_needs_recovery, false) AS draft_needs_recovery,
             COALESCE(s.push_outstanding, false) AS push_outstanding,
             -- a cancelled box whose ordering-app reset has not verified:
             -- the ordering app may still call the order shipped
             EXISTS (SELECT 1 FROM shipments sc
                     WHERE sc.order_id = o.id AND sc.cancelled_at IS NOT NULL
                       AND sc.upstream_reset_at IS NULL) AS upstream_reset_outstanding,
             COALESCE(s.tracking_numbers, '') AS tracking_numbers,
             COALESCE(s.label_cost_total, 0) AS label_cost_total,
             -- carrier-said delivery progress (tracking snapshots refreshed
             -- from Shippo on the Shipped tab) — separate truth from the
             -- operator status machine above
             COALESCE(s.finalized_count, 0) AS finalized_count,
             COALESCE(s.delivered_count, 0) AS delivered_count,
             COALESCE(s.returned_count, 0) AS returned_count,
             COALESCE(s.attention_count, 0) AS attention_count,
             s.attention_substatus,
             COALESCE(s.out_for_delivery_count, 0) AS out_for_delivery_count,
             COALESCE(s.moving_count, 0) AS moving_count,
             s.next_eta,
             s.last_delivered_at,
             -- the label the member paid for (1790107100), read live from the
             -- storefront order the registry matches by number and campaign;
             -- 'standard' for base44, pasted and manual orders
             COALESCE(sp.ship_speed, 'standard') AS ship_speed,
             COALESCE(sp.expedite_fee_usd, 0) AS expedite_fee_usd,
             COALESCE(sp.ships_alone, false) AS ships_alone,
             -- equal for orders that may share one box (1790109100)
             md5(order_box_key(o)) AS box_key
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN v_order_reconciliation r ON r.order_id = o.id
      LEFT JOIN it ON it.order_id = o.id
      LEFT JOIN LATERAL (
        SELECT so.ship_speed, so.expedite_fee_usd, so.ships_alone
        FROM storefront.orders so
        WHERE COALESCE(o.raw_import->>'source', '') = 'storefront'
          AND so.order_number = o.order_number AND so.group_buy_id = o.group_buy_id
      ) sp ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS ship_count,
               bool_or(sh.finalized_at IS NULL) AS has_draft,
               -- a draft whose Shippo POST was dispatched but never finalized
               -- may carry a PAID label — surface it loudly
               bool_or(sh.finalized_at IS NULL AND sh.purchase_attempted_at IS NOT NULL) AS draft_needs_recovery,
               bool_or(sh.status = 'packed') AS any_packed,
               bool_or(sh.status IN ('shipped','delivered','reshipped')) AS any_shipped,
               string_agg(sh.carrier || ' ' || sh.tracking_number, ', ' ORDER BY sh.created_at)
                 FILTER (WHERE sh.tracking_number IS NOT NULL) AS tracking_numbers,
               -- only an order the ordering app knows has anything to push:
               -- storefront and manual orders have no external_id, and their
               -- boxes would read "not pushed" forever
               bool_or(sh.finalized_at IS NOT NULL AND sh.b44_pushed_at IS NULL
                       AND sh.status IN ('shipped','delivered','reshipped')
                       AND o.external_id IS NOT NULL) AS push_outstanding,
               -- one label per box: counted on the order the box was made from
               COALESCE(sum(sh.label_cost_usd) FILTER (WHERE sh.order_id = o.id), 0) AS label_cost_total,
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL) AS finalized_count,
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL AND sh.tracking_status = 'DELIVERED') AS delivered_count,
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL AND sh.tracking_status = 'RETURNED') AS returned_count,
               max(sh.tracking_status_date) FILTER (WHERE sh.tracking_status = 'DELIVERED') AS last_delivered_at,
               -- the in-between story: attention states a customer is about
               -- to message about; out-for-delivery today; and the earliest
               -- carrier ETA among boxes still moving
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL
                                AND (sh.tracking_status = 'FAILURE'
                                     OR sh.tracking_substatus IN ('delivery_attempted', 'address_issue', 'package_damaged',
                                                                  'return_to_sender', 'package_lost', 'package_undeliverable', 'package_held'))) AS attention_count,
               max(sh.tracking_substatus) FILTER (WHERE sh.finalized_at IS NOT NULL
                                AND (sh.tracking_status = 'FAILURE'
                                     OR sh.tracking_substatus IN ('delivery_attempted', 'address_issue', 'package_damaged',
                                                                  'return_to_sender', 'package_lost', 'package_undeliverable', 'package_held'))) AS attention_substatus,
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL
                                AND sh.tracking_substatus = 'out_for_delivery'
                                AND COALESCE(sh.tracking_status, '') NOT IN ('DELIVERED', 'RETURNED')) AS out_for_delivery_count,
               -- a polled box with TRANSIT but no carrier ETA must still
               -- badge as moving (tracking_status is poll-written only, so
               -- gating on it keeps never-polled rows honestly blank)
               count(*) FILTER (WHERE sh.finalized_at IS NOT NULL
                                AND sh.tracking_status IN ('PRE_TRANSIT', 'TRANSIT')) AS moving_count,
               min(sh.eta) FILTER (WHERE sh.finalized_at IS NOT NULL
                                AND COALESCE(sh.tracking_status, '') NOT IN ('DELIVERED', 'RETURNED')) AS next_eta,
               max(CASE sh.status WHEN 'delivered' THEN 5 WHEN 'reshipped' THEN 4
                                  WHEN 'shipped' THEN 3 WHEN 'packed' THEN 2 ELSE 1 END) AS max_rank
        FROM shipments sh
        -- a cancelled box (recorded shipped by mistake, 1790103200) is not
        -- a shipment: no state, no push, no tracking, no label on the row
        -- every box this order is in, shared ones too (1790109100)
        WHERE sh.id IN (SELECT so.shipment_id FROM shipment_orders so WHERE so.order_id = o.id)
          AND COALESCE(sh.refund_status, '') <> 'SUCCESS'
          AND sh.cancelled_at IS NULL
      ) s ON true
      WHERE o.group_buy_id = {{params.group_buy_id}}::bigint
        AND o.status NOT IN ('cancelled','refunded')
        -- product filters read the CTE's packable_json: exactly the lines
        -- with REMAINING packable work (drafts included in attributed) —
        -- identical semantics to the old per-order shipment re-sums
        AND (COALESCE({{params.product_ids}}::text, '') = ''
          OR (EXISTS (
                SELECT 1 FROM jsonb_array_elements(COALESCE(it.packable_json, '[]'::jsonb)) e
                WHERE (e->>'product_id')::bigint IN (SELECT pid FROM sel))
              AND ({{params.filter_mode}}::text <> 'only'
                OR NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(COALESCE(it.packable_json, '[]'::jsonb)) e2
                    WHERE (e2->>'product_id')::bigint NOT IN (SELECT pid FROM sel)))))
        AND ({{params.stage}}::text = 'all'
          -- ready requires fully collected (matched — or OVER: an overpaid
          -- order is fully collected and shippable). A pending hash does
          -- NOT hold a paid order back (1790102900): received counts only
          -- verified money, so matched already means verified money covers
          -- what is due; the row carries pending_payment_count as a badge.
          -- Fully-direct orders leave the pack list — they are the
          -- 'direct' stage. Remaining work (not "no shipment yet") is the
          -- membership test: a partially shipped order STAYS ready until its
          -- last packable unit is drafted, and returns if a refund voids one.
          OR ({{params.stage}}::text = 'ready' AND NOT o.hold_shipping AND r.recon_status IN ('matched', 'over')
              AND NOT COALESCE(it.all_direct, false)
              AND COALESCE(it.remaining_packable_qty, 0) > 0)
          -- same money gates as ready, but for VENDOR-shipped lines: any order
          -- (fully direct or mixed) with a direct line the vendor hasn't
          -- shipped yet. Deliberately NOT gated on the local shipment rows —
          -- a mixed order's local half packing/shipping must not hide its
          -- outstanding vendor half. Rows leave via "Mark vendor shipped".
          OR ({{params.stage}}::text = 'direct' AND NOT o.hold_shipping AND r.recon_status IN ('matched', 'over')
              AND COALESCE(it.direct_outstanding, false))
          OR ({{params.stage}}::text = 'held' AND o.hold_shipping)
          OR ({{params.stage}}::text = 'packed' AND COALESCE(s.any_packed, false))
          OR ({{params.stage}}::text = 'shipped' AND COALESCE(s.any_shipped, false)))
      -- orders paid for a faster label head every list, so they are packed first
      ORDER BY (COALESCE(sp.ship_speed, 'standard') <> 'standard') DESC, o.order_number
      LIMIT 1000
    `,
  });
}

export default listFulfillmentQueue;
