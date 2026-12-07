import React, { useState } from 'react';
import { useLoadAction } from '@uibakery/data';
import listOrders from '@/actions/orders/listOrders';
import listNoAccountOrdersWithAccount from '@/actions/storefront/listNoAccountOrdersWithAccount';
import { useApp } from '@/app/AppContext';
import { rows } from '@/lib/rows';
import { fmtUSD, fmtDateTime } from '@/lib/fmt';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StatusPill } from '@/components/StatusPill';
import { OrderDetailSheet } from './OrderDetailSheet';
import { AddOrderDialog } from './AddOrderDialog';
import { MemberOrderDialog } from './MemberOrderDialog';
import { Button } from '@/components/ui/button';
import { ShoppingCart, PauseCircle, Plus } from 'lucide-react';

export type OrderListRow = {
  id: number; order_number: string; status: string; payment_rail: string | null;
  hold_shipping: boolean; contact_name: string | null; contact_email: string | null;
  discord_username: string | null; city: string | null; state_code: string | null;
  total_usd: string; placed_at: string | null; customer_name: string;
  recon_status: string | null; recon_label: string | null; effective_received_usd: string | null; diff_usd: string | null;
  pending_payment_count: string | null; items_summary: string; item_count: string;
  shipment_status: string | null; tracking_number: string | null;
};

export function OrdersPage() {
  const { groupBuyId, groupBuy } = useApp();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [rail, setRail] = useState('all');
  const [recon, setRecon] = useState('all');
  const [openOrderId, setOpenOrderId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const enabled = groupBuyId != null;
  // Add order: on a base44-linked or unlinked campaign, a manual order that
  // exists only here (AddOrderDialog). A storefront campaign takes orders
  // from p2collective.app alone (one platform per campaign, 1790101100), so
  // there the order is placed ON p2collective.app for the customer's account
  // through a one-time ticket and imports like any other (MemberOrderDialog,
  // 1790107300).
  const isStorefront = !!groupBuy?.storefront_code;
  const canAdd = enabled;
  const [raw, loading, , reload] = useLoadAction(
    listOrders,
    [],
    { group_buy_id: groupBuyId, search, status, rail, recon },
    { enabled },
  );
  const orders = rows<OrderListRow>(raw);
  // orders placed from Ops with no account whose email an account uses now (1790107300): the customer signed
  // up after, so the order belongs in their account. Read on every visit and after the dialog closes.
  const [rawStray, , , reloadStray] = useLoadAction(
    listNoAccountOrdersWithAccount, [], { group_buy_id: groupBuyId }, { enabled: enabled && isStorefront },
  );
  const stray = rows<{ storefront_order_id: number; order_number: string; status: string; placed_by: string; order_id: number | null }>(rawStray);

  return (
    <div className="p-4 sm:p-6 space-y-4">
      {isStorefront && stray.length > 0 && (
        <div className="rounded-md border border-amber-400/40 bg-amber-400/10 p-3 text-sm space-y-1">
          <p className="font-semibold text-amber-200">
            {stray.length === 1 ? 'An order placed here with no account now matches' : `${stray.length} orders placed here with no account now match`} a p2collective.app account
          </p>
          <p className="text-xs text-amber-100">The customer signed up after it was placed, so it isn't in their account. Open it, cancel it on p2collective.app (while unpaid) and place it again with Add order.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            {stray.map(s => (
              s.order_id != null
                ? <Button key={s.storefront_order_id} size="sm" variant="outline" className="h-7 text-xs font-mono" onClick={() => setOpenOrderId(Number(s.order_id))}>{s.order_number}</Button>
                : <span key={s.storefront_order_id} className="text-xs font-mono text-amber-100" title="Not imported yet">{s.order_number} (importing)</span>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
            <ShoppingCart className="h-6 w-6 text-cyan-300" /> Orders
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {orders.length} orders · {groupBuy?.storefront_code ? 'imported from the storefront' : 'imported from the ordering app, or added here'}, reconciled here
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            placeholder="Search order #, name, email, discord…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="h-9 w-full sm:w-64"
          />
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="imported">imported</SelectItem>
              <SelectItem value="verified">verified</SelectItem>
              <SelectItem value="flagged">flagged</SelectItem>
              <SelectItem value="refunded">refunded</SelectItem>
              <SelectItem value="cancelled">cancelled</SelectItem>
            </SelectContent>
          </Select>
          <Select value={rail} onValueChange={setRail}>
            <SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All rails</SelectItem>
              <SelectItem value="eth">eth</SelectItem>
              <SelectItem value="sol">sol</SelectItem>
              <SelectItem value="base">base</SelectItem>
              <SelectItem value="cash">cash</SelectItem>
            </SelectContent>
          </Select>
          <Select value={recon} onValueChange={setRecon}>
            <SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All recon</SelectItem>
              <SelectItem value="matched">matched</SelectItem>
              <SelectItem value="short">short</SelectItem>
              <SelectItem value="over">over</SelectItem>
              <SelectItem value="awaiting">awaiting</SelectItem>
            </SelectContent>
          </Select>
          {canAdd && (
            <Button size="sm" className="h-9 gap-1" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" /> Add order
            </Button>
          )}
        </div>
      </div>

      {/* Phones: two-row entries with the essentials — no horizontal scrolling.
          Order # + total on the first row, customer + rail + recon on the second. */}
      <div className="md:hidden border rounded-lg divide-y">
        {loading && orders.length === 0 && (
          <p className="text-center text-muted-foreground py-8 text-sm">Loading…</p>
        )}
        {!loading && orders.length === 0 && (
          <p className="text-center text-muted-foreground py-8 text-sm">No orders yet — pull them on the Import page.</p>
        )}
        {orders.map(o => (
          <button
            key={o.id}
            type="button"
            onClick={() => setOpenOrderId(o.id)}
            className="w-full text-left px-3 py-2.5 active:bg-muted/60"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium whitespace-nowrap">
                {o.order_number}
                {o.hold_shipping && <PauseCircle className="inline w-3.5 h-3.5 ml-1 text-amber-300" />}
              </span>
              <span className="font-medium whitespace-nowrap">{fmtUSD(o.total_usd)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 mt-1">
              <span className="text-sm text-muted-foreground truncate">{o.customer_name}</span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="text-xs uppercase text-muted-foreground">{o.payment_rail || '—'}</span>
                <StatusPill value={o.recon_label || o.recon_status || 'awaiting'} />
              </span>
            </div>
          </button>
        ))}
      </div>

      {/* Tablets and up: the full table. */}
      <div className="hidden md:block border rounded-lg overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order #</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Items</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Rail</TableHead>
              <TableHead>Recon</TableHead>
              <TableHead className="text-right">Diff</TableHead>
              <TableHead>Shipment</TableHead>
              <TableHead>Placed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && orders.length === 0 && (
              <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground py-8">Loading…</TableCell></TableRow>
            )}
            {!loading && orders.length === 0 && (
              <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground py-8">No orders yet — paste an export on the Import page.</TableCell></TableRow>
            )}
            {orders.map(o => {
              const diff = parseFloat(o.diff_usd || '0');
              return (
                <TableRow key={o.id} className="cursor-pointer" onClick={() => setOpenOrderId(o.id)}>
                  <TableCell className="font-medium whitespace-nowrap">
                    {o.order_number}
                    {o.hold_shipping && <PauseCircle className="inline w-3.5 h-3.5 ml-1 text-amber-300" />}
                  </TableCell>
                  <TableCell>
                    <div className="font-medium">{o.customer_name}</div>
                    <div className="text-xs text-muted-foreground">{o.discord_username || o.contact_email || ''}</div>
                  </TableCell>
                  <TableCell className="max-w-[260px] truncate text-sm" title={o.items_summary}>{o.items_summary}</TableCell>
                  <TableCell className="text-right font-medium">{fmtUSD(o.total_usd)}</TableCell>
                  <TableCell>{o.payment_rail || '—'}</TableCell>
                  <TableCell><StatusPill value={o.recon_label || o.recon_status || 'awaiting'} /></TableCell>
                  <TableCell className={`text-right ${Math.abs(diff) > 1 ? (diff > 0 ? 'text-rose-400' : 'text-blue-300') : 'text-muted-foreground'}`}>
                    {Math.abs(diff) > 0.005 ? fmtUSD(diff) : '—'}
                  </TableCell>
                  <TableCell><StatusPill value={o.shipment_status} /></TableCell>
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtDateTime(o.placed_at)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <OrderDetailSheet orderId={openOrderId} onClose={() => { setOpenOrderId(null); reload(); if (isStorefront) reloadStray(); }} />
      {canAdd && !isStorefront && (
        <AddOrderDialog
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onCreated={id => { setAddOpen(false); reload(); setOpenOrderId(id); }}
        />
      )}
      {canAdd && isStorefront && (
        <MemberOrderDialog
          open={addOpen}
          onClose={() => { setAddOpen(false); reload(); reloadStray(); }}
          onOpenOrder={id => { setAddOpen(false); reload(); reloadStray(); setOpenOrderId(id); }}
        />
      )}
    </div>
  );
}
