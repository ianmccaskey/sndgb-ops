import React, { useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listBulkPriceCredits from '@/actions/campaign/listBulkPriceCredits';
import creditBulkPrices from '@/actions/campaign/creditBulkPrices';
import { useApp } from '@/app/AppContext';
import { fmtNum, fmtUSD } from '@/lib/fmt';
import { rows } from '@/lib/rows';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Due = {
  lead_order_number: string; member_name: string; member_handle: string | null; orders: string | null;
  product: string; kits: string; bulk_min_kits: number | string; bulk_price_usd: string;
  owed_usd: string; credited_usd: string; due_usd: string;
  /** the whole list as one value: crediting is refused if the list is any other now */
  list_digest: string;
};

/**
 * Bulk price credit not given yet (1790110600): orders whose kits reached a
 * line's bulk minimum (add-ons count) with kits paid for at the higher price,
 * before anything new was written for them on p2collective.app (which settles
 * its own order). One click gives every one of them what it is owed, as
 * account credit (`creditBulkPrices`), at the total this list showed; each
 * member is emailed like any credit the team gives. Hidden when nothing is due.
 */
export function BulkPriceCredits({ groupBuyId }: { groupBuyId: number }) {
  const { userName } = useApp();
  const [raw, loading, , reload] = useLoadAction(listBulkPriceCredits, [], { group_buy_id: groupBuyId });
  const [doCredit] = useMutateAction(creditBulkPrices);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const due = rows<Due>(raw);
  const totalCents = due.reduce((s, d) => s + Math.round(Number(d.due_usd) * 100), 0);
  const total = (totalCents / 100).toFixed(2);
  const members = new Set(due.map(d => d.lead_order_number)).size;

  const credit = async () => {
    setBusy(true); setError('');
    try {
      const res = rows<{ orders_credited: number | string; credited_usd: string }>(
        await doCredit({ group_buy_id: groupBuyId, expected_usd: total, expected_list: due[0]?.list_digest ?? '', actor: userName }),
      )[0];
      setDone(res ? `Credited ${fmtUSD(res.credited_usd)} to ${fmtNum(res.orders_credited)} order${Number(res.orders_credited) === 1 ? '' : 's'}. Each member is emailed.` : 'Credited.');
      setConfirming(false);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Not credited. Reload the list and try again.');
    } finally {
      setBusy(false);
      reload();
    }
  };

  if (loading && due.length === 0) return null;
  if (due.length === 0) {
    return done ? <p role="status" className="text-sm text-emerald-300">{done}</p> : null;
  }
  return (
    <div className="rounded border border-cyan-400/40 bg-cyan-400/5 p-3 text-sm space-y-2">
      <div>
        <p className="font-medium text-cyan-100">Bulk price credit to give: {fmtUSD(total)} across {members} order{members === 1 ? '' : 's'}</p>
        <p className="text-xs text-muted-foreground">
          These orders reached a bulk minimum (add-ons count) with kits paid for at the higher price. Crediting gives each member the
          difference as account credit and emails them. Orders placed or changed on p2collective.app from now on get it on their own.
        </p>
      </div>
      <div className="border rounded overflow-x-auto">
        <Table className="min-w-[640px]">
          <TableHeader>
            <TableRow>
              <TableHead>Order</TableHead>
              <TableHead>Member</TableHead>
              <TableHead>Product</TableHead>
              <TableHead className="text-right">Kits</TableHead>
              <TableHead className="text-right">Bulk price</TableHead>
              <TableHead className="text-right">Credit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {due.map(d => (
              <TableRow key={`${d.lead_order_number}-${d.product}`}>
                <TableCell>
                  {d.lead_order_number}
                  {d.orders && d.orders !== d.lead_order_number && <span className="block text-[10px] text-muted-foreground">{d.orders}</span>}
                </TableCell>
                <TableCell>
                  {d.member_name}
                  {d.member_handle && <span className="block text-[10px] text-muted-foreground">{d.member_handle}</span>}
                </TableCell>
                <TableCell>{d.product}</TableCell>
                <TableCell className="text-right">{fmtNum(d.kits)}</TableCell>
                <TableCell className="text-right">{fmtNum(d.bulk_min_kits)}+ · {fmtUSD(d.bulk_price_usd)}</TableCell>
                <TableCell className={`text-right font-medium ${Number(d.due_usd) < 0 ? 'text-rose-400' : 'text-emerald-300'}`}>{fmtUSD(d.due_usd)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Give {fmtUSD(total)} of account credit to these {members} order{members === 1 ? '' : 's'}? Each member is emailed.</span>
          <Button size="sm" onClick={credit} disabled={busy}>{busy ? 'Crediting…' : `Yes, credit ${fmtUSD(total)}`}</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={() => { setError(''); setDone(''); setConfirming(true); }}>Credit them</Button>
      )}
    </div>
  );
}
