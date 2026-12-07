import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listCoaDetails from '@/actions/storefront/listCoaDetails';
import getCoaDetailsLock from '@/actions/storefront/getCoaDetailsLock';
import setCoaDetailsLocked from '@/actions/storefront/setCoaDetailsLocked';
import { rows } from '@/lib/rows';
import { dbText } from '@/lib/dbText';
import { fmtDateTime } from '@/lib/fmt';
import { ALL_COA_PRODUCTS, coaDetailsByProduct, coaLabCsv, coaOrderCounts, coaRowsFor, coaWebsiteHref, type CoaDetailsRow } from '@/lib/coaDetails';
import { campaignMediaUrl } from './steps/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Download, Lock, LockOpen } from 'lucide-react';

type LockRow = { group_buy_id: number; locked_at: string; locked_by: string };

/** "2026-12-04" for the file name, in local terms. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'campaign';

function saveCsv(fileName: string, text: string) {
  // a BOM so Excel reads the "×" and any accented names as UTF-8
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * What members asked to be printed on the COAs they bought in this campaign
 * (1790107200), collected on p2collective.app right after they order and on
 * their order page: one name, website or email, and 300 × 300 logo per
 * order. Optional for members, so an order without details is listed too
 * (its COA prints plain). Grouped by the product each COA is for (Ian
 * 2026-12-07: "groups by product and also have a product filter"), the link
 * the Products page draws COA lines under; an order with COAs for two
 * products shows under each. The filter narrows the list and the downloaded
 * sheet to one product. "Lock for the lab" locks every product of the
 * campaign (the database refuses changes, not only the member's page) and
 * downloads the whole sheet read after the lock, so nothing saved before it
 * is missing; "Reopen" lets members change them again. The sheet carries
 * what goes on each COA and nothing about the member.
 */
export function CoaDetailsCard({ groupBuyId, campaignName, userName }: { groupBuyId: number; campaignName: string; userName: string }) {
  const params = { group_buy_id: groupBuyId };
  const [raw, loading, loadError, reload] = useLoadAction(listCoaDetails, [], params);
  const [rawLock, lockLoading, lockError, reloadLock] = useLoadAction(getCoaDetailsLock, [], params);
  const [doSetLocked] = useMutateAction(setCoaDetailsLocked);
  const [readFresh] = useMutateAction(listCoaDetails);

  const list = rows<CoaDetailsRow>(raw);
  const lock = rows<LockRow>(rawLock)[0] ?? null;
  const groups = useMemo(() => coaDetailsByProduct(list), [list]);
  const allCounts = coaOrderCounts(list);

  const [product, setProduct] = useState<string>(ALL_COA_PRODUCTS);
  const [confirm, setConfirm] = useState<'lock' | 'reopen' | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { setConfirm(null); setMsg(null); setProduct(ALL_COA_PRODUCTS); }, [groupBuyId]);

  // a product that left the list (its last order cancelled, its line re-linked) falls back to all
  const picked = groups.find(g => g.key === product) ?? null;
  const shownGroups = picked ? [picked] : groups;
  const shownCounts = picked ? coaOrderCounts(picked.rows) : allCounts;
  // the other products an order's COAs are for, so a row under one product says it is under another too
  const productsOfOrder = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const g of groups) for (const r of g.rows) {
      const k = String(r.storefront_order_id);
      m.set(k, [...(m.get(k) ?? []), g.name]);
    }
    return m;
  }, [groups]);

  const fileName = (productName: string | null) =>
    `coa-details-${slug(campaignName)}${productName ? `-${slug(productName)}` : ''}-${today()}.csv`;

  /** read at click time, never from the list the card loaded earlier; `productKey` narrows it to one product */
  const download = async (productKey: string, productName: string | null) => {
    const fresh = coaRowsFor(rows<CoaDetailsRow>(await readFresh(params)), productKey);
    saveCsv(fileName(productName), coaLabCsv(fresh, campaignMediaUrl));
    return { coas: fresh.length, orders: coaOrderCounts(fresh).orders };
  };
  // rows, not prints: a row's COA column says how many ("2 × COA - R30")
  const counted = (n: { coas: number; orders: number }) =>
    `${n.coas} row${n.coas === 1 ? '' : 's'} (${n.orders} order${n.orders === 1 ? '' : 's'}; the COA column says how many of each)`;

  const run = async (what: 'lock' | 'reopen' | 'download') => {
    setBusy(true); setMsg(null);
    try {
      if (what === 'download') {
        const n = picked ? await download(picked.key, picked.name) : await download(ALL_COA_PRODUCTS, null);
        setMsg({ ok: true, text: `Downloaded ${counted(n)}${picked ? ` for ${picked.name}` : ''}.${lock ? '' : ' Members can still change their details: lock them before the lab prints.'}` });
        return;
      }
      const r = rows<{ changed: boolean }>(await doSetLocked({ group_buy_id: groupBuyId, locked: what === 'lock' ? 'true' : 'false', actor: userName }))[0];
      if (what === 'lock') {
        // the lock covers every product, so the sheet that goes with it does too, whatever the filter shows
        const n = await download(ALL_COA_PRODUCTS, null);
        setMsg({ ok: true, text: `${r?.changed === false ? 'Already locked' : 'Locked'}. Downloaded ${counted(n)} for the lab, every product; members now see their details read-only.` });
      } else {
        setMsg({ ok: true, text: r?.changed === false ? 'Already open to members.' : 'Reopened. Members can change their details again; lock and download again before the lab prints.' });
      }
      setConfirm(null);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      reload(); reloadLock();
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center justify-between gap-3 flex-wrap">
          <span>What members want on their COA</span>
          {!lockLoading && (lock
            ? <span className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-xs font-normal text-amber-200"><Lock className="h-3 w-3" />Locked for the lab</span>
            : <span className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"><LockOpen className="h-3 w-3" />Members can change them</span>)}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Members who order a COA give the name, website or email, and 300 × 300 logo to print on it, on p2collective.app after ordering. It's optional: an order without details gets a plain COA.
          {lock
            ? ` Locked by ${lock.locked_by} on ${fmtDateTime(lock.locked_at)}: members see theirs read-only.`
            : ' They can change them until you lock them here; lock right before sending the sheet to the lab.'}
        </p>

        {(loadError || lockError) && <p className="text-sm text-rose-400">Could not load the COA details: {(loadError || lockError)?.message}</p>}
        {loading && list.length === 0 && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!loading && !loadError && list.length === 0 && <p className="text-sm text-muted-foreground">No live order in this campaign holds a COA yet.</p>}

        {list.length > 0 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                <span className="font-semibold">{shownCounts.given}</span> of {shownCounts.orders} order{shownCounts.orders === 1 ? '' : 's'} with a COA{picked ? ` for ${picked.name}` : ''} gave details.
              </p>
              <div className="flex items-center gap-2">
                <label htmlFor="coa-details-product" className="text-xs text-muted-foreground">Product</label>
                <Select value={picked ? picked.key : ALL_COA_PRODUCTS} onValueChange={setProduct}>
                  <SelectTrigger id="coa-details-product" className="h-8 w-[14rem] text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_COA_PRODUCTS}>All products ({allCounts.orders} order{allCounts.orders === 1 ? '' : 's'})</SelectItem>
                    {groups.map(g => (
                      <SelectItem key={g.key} value={g.key}>{g.name} ({g.rows.length})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="border rounded overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead>COA</TableHead>
                    <TableHead>Name on the COA</TableHead>
                    <TableHead>Website or email</TableHead>
                    <TableHead>Logo</TableHead>
                    <TableHead>Paid</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shownGroups.map(g => (
                  <Fragment key={g.key}>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={6} className="py-1.5">
                      <span className="font-semibold">{g.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{g.given} of {g.rows.length} gave details</span>
                      {g.unpicked && <span className="ml-2 text-xs text-amber-300" title="Products → edit this COA line and pick the product it is for, so it groups under that product">pick its product on Products</span>}
                    </TableCell>
                  </TableRow>
                  {g.rows.map(r => {
                    const href = coaWebsiteHref(r.contact, r.contact_kind);
                    const logo = r.logo_key ? campaignMediaUrl(r.logo_key) : null;
                    const elsewhere = (productsOfOrder.get(String(r.storefront_order_id)) ?? []).filter(n => n !== g.name);
                    return (
                      <TableRow key={`${r.storefront_order_id}:${r.product_key}`}>
                        <TableCell className="align-top">
                          <div className="font-mono text-xs">{r.order_number}</div>
                          {r.contact_name && <div className="text-xs text-muted-foreground">{r.contact_name}</div>}
                          {elsewhere.length > 0 && <div className="text-[11px] text-muted-foreground">also under {elsewhere.join(', ')}</div>}
                        </TableCell>
                        <TableCell className="align-top text-xs">{r.coa_lines}</TableCell>
                        <TableCell className="align-top break-words max-w-[14rem]">
                          {r.display_name != null ? dbText(r.display_name) : <span className="text-amber-300 text-xs">Not given</span>}
                        </TableCell>
                        <TableCell className="align-top text-xs break-all max-w-[14rem]">
                          {r.contact ? (href ? <a href={href} target="_blank" rel="noreferrer nofollow" className="text-cyan-300 hover:underline">{r.contact}</a> : r.contact) : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                        <TableCell className="align-top">
                          {logo
                            ? <a href={logo} target="_blank" rel="noreferrer" title="Open the 300 × 300 PNG"><img src={logo} alt={`Logo for ${r.order_number}`} className="h-10 w-10 rounded border object-contain bg-white/5" /></a>
                            : <span className="text-muted-foreground text-xs">—</span>}
                        </TableCell>
                        <TableCell className="align-top text-xs">{r.paid ? 'yes' : 'no'}</TableCell>
                      </TableRow>
                    );
                  })}
                  </Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {!lock && confirm !== 'lock' && (
            <Button size="sm" disabled={busy || list.length === 0} onClick={() => setConfirm('lock')}><Lock className="h-3.5 w-3.5 mr-1" />Lock for the lab</Button>
          )}
          {lock && confirm !== 'reopen' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm('reopen')}><LockOpen className="h-3.5 w-3.5 mr-1" />Reopen to members</Button>
          )}
          <Button size="sm" variant="outline" disabled={busy || list.length === 0} onClick={() => run('download')}><Download className="h-3.5 w-3.5 mr-1" />{picked ? `Download ${picked.name} (CSV)` : 'Download sheet (CSV)'}</Button>
        </div>

        {confirm === 'lock' && (
          <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 space-y-2">
            <p className="text-sm">Lock the COA details of every order in this campaign, every product? Members can no longer change them on p2collective.app, and the sheet for the lab downloads with what they saved, for every product. {allCounts.orders - allCounts.given > 0 ? `${allCounts.orders - allCounts.given} order${allCounts.orders - allCounts.given === 1 ? ' has' : 's have'} no details and will get a plain COA.` : ''} You can reopen them later.</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => run('lock')}>{busy ? 'Locking…' : 'Lock and download'}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>Not yet</Button>
            </div>
          </div>
        )}
        {confirm === 'reopen' && (
          <div className="rounded border p-3 space-y-2">
            <p className="text-sm">Reopen the COA details to members? They can change them again, so a sheet you already sent the lab may go out of date: lock and download again before the lab prints.</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => run('reopen')}>{busy ? 'Reopening…' : 'Reopen'}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>Keep locked</Button>
            </div>
          </div>
        )}

        {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}
      </CardContent>
    </Card>
  );
}
