/**
 * Fulfillment lists a member's orders to one name and address as ONE row,
 * under the earliest order number, instead of one row per order: the Direct
 * ship tab since 1790110800 (Ian 2026-12-13: "That should all be one
 * fulfillment order"), every other tab since 2026-12-14 (Ian: "I only see one
 * fulfillment order per customer address and all the additional orders are
 * listed in that. Use the first order as the one shown in the list").
 *
 * The key is the queue's box_key (md5 of public.order_box_key, 1790109100):
 * storefront orders of one member, one campaign, one recipient name and
 * address. It is NULL for base44, pasted, manual and ships-alone orders
 * (1790109900), and each of those stays a row of its own. The database
 * decides who may share a box (create_shipment_draft) or a vendor package
 * (mark_direct_lines_shipped); this only lays the page out. Pure: no React,
 * no actions.
 */
import { fmtNum } from './fmt';

/** One outstanding vendor-direct line, as listFulfillmentQueue sends it. */
export type DirectLineSum = { sku: string; qty: number | string; vendor: string | null };
/** One product line of an order: what is left to pack, shipped or ordered. */
export type LineSum = { sku: string; qty: number | string };
export type PackageRow = {
  id: number | string;
  order_number: string;
  box_key?: string | null;
  direct_outstanding_json?: DirectLineSum[] | null;
};
/** A row of the page: its orders by number, the earliest first (the lead). */
export type OrderPackage<R> = { key: string; lead: R; members: R[] };

/**
 * The page's rows in the queue's order: each package sits where its first
 * order came in the list, its orders sorted by number, the lowest leading.
 * `keyOf` may narrow the box key (a tab whose orders are not all packable
 * now keeps those that are apart from those that are not); null = alone.
 */
export function groupOrderPackages<R extends PackageRow>(
  rows: R[], keyOf: (r: R) => string | null = r => r.box_key ?? null,
): OrderPackage<R>[] {
  const out: OrderPackage<R>[] = [];
  const byKey = new Map<string, OrderPackage<R>>();
  for (const r of rows) {
    const k = r.box_key ? keyOf(r) : null;
    const key = k ? `box:${k}` : `order:${r.id}`;
    const g = byKey.get(key);
    if (g) g.members.push(r);
    else {
      const ng: OrderPackage<R> = { key, lead: r, members: [r] };
      byKey.set(key, ng);
      out.push(ng);
    }
  }
  for (const g of out) {
    g.members.sort((a, b) => a.order_number.localeCompare(b.order_number));
    g.lead = g.members[0];
  }
  return out;
}

/** Each product's quantity summed across lists of lines, in hundredths so split kits add up exactly, by SKU. */
function sumBySku(lines: LineSum[]): { sku: string; qty: number }[] {
  const per = new Map<string, number>();
  for (const l of lines) {
    const hundredths = Math.round(Number(l.qty) * 100);
    if (Number.isFinite(hundredths)) per.set(l.sku, (per.get(l.sku) ?? 0) + hundredths);
  }
  return Array.from(per.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sku, h]) => ({ sku, qty: h / 100 }));
}

const listText = (items: { sku: string; qty: number }[]) =>
  items.filter(i => i.qty > 0).map(i => `${i.sku} (${fmtNum(i.qty)})`).join('; ');

/** A package's items cell on the tabs we pack: "R30 (8); T30 (10)", each product summed across its orders. */
export function packageLinesText<R>(members: R[], linesOf: (m: R) => LineSum[] | null | undefined): string {
  return listText(sumBySku(members.flatMap(m => linesOf(m) || [])));
}

/**
 * What the vendors still owe a package: per vendor (by code, '' = none set),
 * each product's kits summed across its orders, products by SKU.
 */
export function packageKits(members: PackageRow[]): { vendor: string; items: { sku: string; qty: number }[] }[] {
  const byVendor = new Map<string, LineSum[]>();
  for (const m of members) {
    for (const l of m.direct_outstanding_json || []) {
      const v = l.vendor || '';
      byVendor.set(v, [...(byVendor.get(v) ?? []), l]);
    }
  }
  return Array.from(byVendor.keys()).sort().map(vendor => ({ vendor, items: sumBySku(byVendor.get(vendor)!) }));
}

/** The Direct ship tab's items cell: "T30 (20); T60 (25)", each vendor named when more than one ships. */
export function packageItemsText(members: PackageRow[]): string {
  const kits = packageKits(members);
  if (kits.length === 0) return '';
  if (kits.length === 1) return listText(kits[0].items);
  return kits.map(k => `${k.vendor || 'No vendor set'}: ${listText(k.items)}`).join(' · ');
}
