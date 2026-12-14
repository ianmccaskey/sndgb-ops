/**
 * Fulfillment's Direct ship tab (1790110800, Ian 2026-12-13: "That should
 * all be one fulfillment order"): a member's orders to one name and address
 * are ONE row, one vendor package per vendor, instead of one row per order.
 *
 * The key is the queue's box_key (md5 of public.order_box_key, 1790109100):
 * storefront orders of one member, one campaign, one recipient name and
 * address. It is NULL for base44, pasted, manual and ships-alone orders
 * (1790109900), and each of those stays a row of its own. The database
 * decides who may share a package (mark_direct_lines_shipped refuses
 * anything else); this only lays the tab out. Pure: no React, no actions.
 */
import { fmtNum } from './fmt';

/** One outstanding vendor-direct line, as listFulfillmentQueue sends it. */
export type DirectLineSum = { sku: string; qty: number | string; vendor: string | null };
export type DirectRow = {
  id: number | string;
  order_number: string;
  box_key?: string | null;
  direct_outstanding_json?: DirectLineSum[] | null;
};
/** A row of the tab: its orders by number, the earliest first (the lead). */
export type DirectPackage<R> = { key: string; lead: R; members: R[] };

/**
 * The tab's rows in the queue's order: each package sits where its first
 * order came in the list, its orders sorted by number, the lowest leading.
 */
export function groupDirectPackages<R extends DirectRow>(rows: R[]): DirectPackage<R>[] {
  const out: DirectPackage<R>[] = [];
  const byKey = new Map<string, DirectPackage<R>>();
  for (const r of rows) {
    const key = r.box_key ? `box:${r.box_key}` : `order:${r.id}`;
    const g = byKey.get(key);
    if (g) g.members.push(r);
    else {
      const ng: DirectPackage<R> = { key, lead: r, members: [r] };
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

/**
 * What the vendors still owe a package: per vendor (by code, '' = none set),
 * each product's kits summed across its orders (in hundredths, so split kits
 * add up exactly), products by SKU.
 */
export function packageKits(members: DirectRow[]): { vendor: string; items: { sku: string; qty: number }[] }[] {
  const byVendor = new Map<string, Map<string, number>>();
  for (const m of members) {
    for (const l of m.direct_outstanding_json || []) {
      const v = l.vendor || '';
      const per = byVendor.get(v) ?? new Map<string, number>();
      byVendor.set(v, per);
      const hundredths = Math.round(Number(l.qty) * 100);
      if (Number.isFinite(hundredths)) per.set(l.sku, (per.get(l.sku) ?? 0) + hundredths);
    }
  }
  return Array.from(byVendor.keys()).sort().map(vendor => ({
    vendor,
    items: Array.from(byVendor.get(vendor)!.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([sku, h]) => ({ sku, qty: h / 100 })),
  }));
}

/** The tab's items cell: "T30 (20); T60 (25)", each vendor named when more than one ships. */
export function packageItemsText(members: DirectRow[]): string {
  const kits = packageKits(members);
  const list = (items: { sku: string; qty: number }[]) => items.map(i => `${i.sku} (${fmtNum(i.qty)})`).join('; ');
  if (kits.length === 0) return '';
  if (kits.length === 1) return list(kits[0].items);
  return kits.map(k => `${k.vendor || 'No vendor set'}: ${list(k.items)}`).join(' · ');
}
