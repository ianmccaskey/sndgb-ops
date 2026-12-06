import { useMemo } from 'react';
import { useLoadAction } from '@uibakery/data';
import listCustomerBuyOrders from '@/actions/orders/listCustomerBuyOrders';
import { rows } from '@/lib/rows';
import { summarizeCustomerBuy } from '@/lib/customerBuy';
import type { BuyOrder } from '@/lib/customerBuy';
import { fmtNum, fmtUSD } from '@/lib/fmt';
import { StatusPill } from '@/components/StatusPill';
import { useReloadOnOpen } from '@/hooks/use-reload-on-open';

/**
 * Everything this order's customer ordered in the campaign, across all their
 * orders (Ian 2026-12-06), on the order sheet. Its own load
 * (listCustomerBuyOrders), never part of getOrder, whose row feeds the
 * assistant; added up by src/lib/customerBuy.ts. Shown only when the
 * customer has more than one order here.
 */
export function CustomerBuyCard({ orderId, open }: { orderId: number | null; open: boolean }) {
  const [raw, loading, , reload] = useLoadAction(listCustomerBuyOrders, [], { order_id: orderId }, { enabled: open && orderId != null });
  useReloadOnOpen(orderId, reload);
  const buy = useMemo(() => (loading ? null : summarizeCustomerBuy(rows<BuyOrder>(raw))), [raw, loading]);
  if (!buy || buy.live.length + buy.cancelled.length < 2) return null;
  const others = buy.live.filter(o => !o.is_this).length;
  const elsewhere = buy.live.filter(o => !o.same_address && !o.is_this);
  const thisOne = buy.live.find(o => o.is_this);
  // only storefront orders share a box (1790109100): say so only where it is true
  const canShare = buy.live.some(o => !o.is_this && o.same_box);

  return (
    <details className="rounded border border-sky-500/40 bg-sky-500/5 p-2 group">
      <summary className="cursor-pointer list-none flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-xs font-semibold uppercase text-sky-200">All orders from this customer in this buy</span>
        <span className="text-xs text-muted-foreground">
          {buy.live.length} {buy.live.length === 1 ? 'order' : 'orders'} ({others} besides this one) · {fmtNum(buy.kits)} kits, {fmtNum(buy.sentKits)} sent · due {fmtUSD(buy.dueUsd)}, received {fmtUSD(buy.receivedUsd)}
        </span>
        <span className="ml-auto text-[11px] text-sky-300 group-open:hidden">show</span>
        <span className="ml-auto text-[11px] text-sky-300 hidden group-open:inline">hide</span>
      </summary>

      <div className="mt-2 space-y-3 text-xs">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="font-medium py-1 pr-2">Product</th>
                <th className="font-medium py-1 pr-2 text-right">Ordered</th>
                <th className="font-medium py-1 pr-2 text-right">Sent</th>
                <th className="font-medium py-1">In orders</th>
              </tr>
            </thead>
            <tbody>
              {buy.products.map(p => (
                <tr key={p.productId} className="border-t border-border/40 align-top">
                  <td className="py-1 pr-2">
                    <span className="font-medium">{p.sku}</span>
                    {p.name && p.name !== p.sku && <span className="text-muted-foreground"> {p.name}</span>}
                    {p.digital && <span className="ml-1 rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1 py-0.5 uppercase">digital</span>}
                    {p.directQty > 0 && <span className="ml-1 rounded bg-violet-400/10 text-violet-300 text-[10px] font-semibold px-1 py-0.5 uppercase" title={`${fmtNum(p.directQty)} shipped by the vendor`}>direct {fmtNum(p.directQty)}</span>}
                  </td>
                  <td className="py-1 pr-2 text-right font-medium">{fmtNum(p.qty)}</td>
                  <td className={`py-1 pr-2 text-right ${p.digital ? 'text-muted-foreground' : p.sent >= p.qty ? 'text-emerald-300' : p.sent > 0 ? 'text-amber-300' : ''}`}>
                    {p.digital ? '—' : fmtNum(p.sent)}
                  </td>
                  <td className="py-1 text-muted-foreground">{p.byOrder.map(b => `${b.orderNumber} ×${fmtNum(b.qty)}`).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-0.5">
          {buy.live.map(o => (
            <div key={String(o.id)} className={`flex flex-wrap items-center gap-1.5 ${o.is_this ? 'font-semibold' : ''}`}>
              <span className="whitespace-nowrap">{o.order_number}</span>
              {o.is_this && <span className="text-[10px] text-muted-foreground uppercase">this order</span>}
              <StatusPill value={o.status} />
              <span className="text-muted-foreground">{o.recon_status} · due {fmtUSD(o.due_usd)} · received {fmtUSD(o.received_usd)}</span>
              {Number(o.pending_payment_count) > 0 && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">pending hash</span>}
              {o.hold_shipping && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">held</span>}
              {!o.is_this && !o.same_address && <span className="text-amber-300" title="Ships to another name or address than this order">to {o.ships_to || 'no address'}</span>}
            </div>
          ))}
          {buy.cancelled.length > 0 && (
            <p className="text-muted-foreground">Cancelled or refunded, not counted: {buy.cancelled.map(o => o.order_number).join(', ')}</p>
          )}
        </div>

        {(elsewhere.length > 0 || canShare) && (
          <p className="text-[11px] text-muted-foreground">
            {elsewhere.length > 0 && `${elsewhere.length} of the other orders ${elsewhere.length === 1 ? 'goes' : 'go'} to another name or address, so ${elsewhere.length === 1 ? 'it ships' : 'they ship'} in a box of ${elsewhere.length === 1 ? 'its' : 'their'} own. `}
            {canShare && thisOne && "Paid orders to this order's name and address can go in one box: the Ship dialog offers them."}
          </p>
        )}
      </div>
    </details>
  );
}
