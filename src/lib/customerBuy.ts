/**
 * Everything one customer ordered in one campaign, added up across their
 * orders (Ian 2026-12-06: "I would also like to be able to see everything
 * someone ordered all at once even if it was in separate payments/orders").
 *
 * The rows come from `listCustomerBuyOrders`: one per order, with its lines.
 * Live orders (not cancelled or refunded) are added up per product: how many
 * were ordered, in which orders, and how many already went out (in a
 * finalized box, or marked shipped by the vendor for a vendor-direct line).
 * COA reports are digital: ordered, never shipped. Cancelled and refunded
 * orders are listed apart and add nothing.
 *
 * Shown only on the order sheet: nothing gates, prices or ships by it.
 */

export type BuyLine = {
  product_id: number | string;
  sku: string;
  name: string | null;
  qty: number | string;
  shipped: number | string;
  direct: boolean;
  direct_fulfilled: boolean;
  digital: boolean;
};

export type BuyOrder = {
  id: number | string;
  order_number: string;
  status: string;
  placed_at: string | null;
  is_this: boolean;
  /** may share this order's box (paid storefront orders, 1790109100) */
  same_box: boolean;
  /** to this order's recipient name and address */
  same_address: boolean;
  ships_to: string;
  hold_shipping: boolean;
  recon_status: string;
  due_usd: number | string;
  received_usd: number | string;
  pending_payment_count: number | string;
  lines: BuyLine[] | null;
};

export type ProductTotal = {
  productId: string;
  sku: string;
  name: string;
  /** units ordered across the live orders */
  qty: number;
  /** units already sent: in a finalized box, or the vendor shipped a direct line */
  sent: number;
  digital: boolean;
  /** units the vendor ships direct (part of qty) */
  directQty: number;
  byOrder: { orderNumber: string; qty: number }[];
};

export type CustomerBuy = {
  live: BuyOrder[];
  cancelled: BuyOrder[];
  products: ProductTotal[];
  kits: number;
  sentKits: number;
  dueUsd: number;
  receivedUsd: number;
};

/** money and quantities are summed in hundredths: 0.1 + 0.2 must stay 0.3 */
const hundredths = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export const isLiveOrder = (status: string): boolean => !/^(cancelled|refunded)$/i.test(String(status || '').trim());

export function summarizeCustomerBuy(rows: BuyOrder[]): CustomerBuy {
  const live = rows.filter(o => isLiveOrder(o.status));
  const cancelled = rows.filter(o => !isLiveOrder(o.status));
  const byProduct = new Map<string, { sku: string; name: string; qty: number; sent: number; digital: boolean; directQty: number; byOrder: Map<string, number> }>();
  let dueC = 0;
  let recvC = 0;
  for (const o of live) {
    dueC += hundredths(o.due_usd);
    recvC += hundredths(o.received_usd);
    for (const l of o.lines ?? []) {
      const key = String(l.product_id);
      const q = hundredths(l.qty);
      if (q <= 0) continue;
      const sent = l.digital ? 0 : l.direct ? (l.direct_fulfilled ? q : 0) : Math.min(hundredths(l.shipped), q);
      const cur = byProduct.get(key) ?? { sku: l.sku, name: l.name ?? l.sku, qty: 0, sent: 0, digital: !!l.digital, directQty: 0, byOrder: new Map() };
      cur.qty += q;
      cur.sent += sent;
      if (l.direct && !l.digital) cur.directQty += q;
      cur.byOrder.set(o.order_number, (cur.byOrder.get(o.order_number) ?? 0) + q);
      byProduct.set(key, cur);
    }
  }
  const products: ProductTotal[] = [...byProduct.entries()]
    .map(([productId, p]) => ({
      productId, sku: p.sku, name: p.name, qty: p.qty / 100, sent: p.sent / 100, digital: p.digital,
      directQty: p.directQty / 100,
      byOrder: [...p.byOrder.entries()].map(([orderNumber, q]) => ({ orderNumber, qty: q / 100 })),
    }))
    // kits first, COA reports after, each by SKU
    .sort((a, b) => Number(a.digital) - Number(b.digital) || a.sku.localeCompare(b.sku));
  const physical = products.filter(p => !p.digital);
  return {
    live, cancelled, products,
    kits: physical.reduce((s, p) => s + Math.round(p.qty * 100), 0) / 100,
    sentKits: physical.reduce((s, p) => s + Math.round(p.sent * 100), 0) / 100,
    dueUsd: dueC / 100,
    receivedUsd: recvC / 100,
  };
}
