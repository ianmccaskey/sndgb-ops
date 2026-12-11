import React, { useEffect, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listOrderRecon from '@/actions/recon/listOrderRecon';
import listRailRecon from '@/actions/recon/listRailRecon';
import listPendingCryptoPayments from '@/actions/recon/listPendingCryptoPayments';
import recordChainVerification from '@/actions/payments/recordChainVerification';
import addManualPaymentByNumber from '@/actions/payments/addManualPaymentByNumber';
import { useApp, platformOf } from '@/app/AppContext';
import { useAutoRecon } from '@/app/AutoRecon';
import { AutoReconCard } from '@/components/AutoReconCard';
import { rows } from '@/lib/rows';
import { fmtUSD, fmtDateTime } from '@/lib/fmt';
import { lookupTxPayment } from '@/lib/verifyPayment';
import { parseReceivingWallets } from '@/lib/receivingWallet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { StatusPill } from '@/components/StatusPill';
import { TxHash } from '@/components/TxHash';
import { OrderDetailSheet } from '@/app/pages/orders/OrderDetailSheet';
import { Scale } from 'lucide-react';
import { Field } from '@/components/Field';
import { useWalletArrivals, WalletArrivalsPanel } from './WalletArrivals';

type ReconRow = {
  order_id: number; order_number: string; customer_name: string; payment_rail: string | null;
  order_status: string; billed_usd: string; comp_usd: string; writeoff_usd: string; due_usd: string; received_usd: string; override_usd: string | null;
  effective_received_usd: string; diff_usd: string; pending_payment_count: string; recon_status: string;
  native_unpriced: string | null;
};
type RailRow = {
  payment_rail: string | null; order_count: string; billed_usd: string; received_usd: string;
  gap_usd: string; wallet_name: string | null; wallet_balance_usd: string | null; snapshot_at: string | null;
  vendor_paid_usd: string; vendor_paid_asof_usd: string; wallet_count: string | null;
  refunded_usd: string; refunded_asof_usd: string;
};
type PendingPayment = {
  payment_id: number; method: string; tx_hash: string; order_id: number;
  order_number: string; total_usd: string; customer_name: string;
  /** the order's receiving wallet per network (public.order_receiving_wallets) */
  wallets: unknown;
};

export function ReconPage() {
  const { groupBuyId, groupBuy, settings, userName } = useApp();
  const [filter, setFilter] = useState('all');
  const [railFilter, setRailFilter] = useState('all');
  const [openOrderId, setOpenOrderId] = useState<number | null>(null);
  const enabled = groupBuyId != null;

  const [rawRecon, , , reloadRecon] = useLoadAction(listOrderRecon, [], { group_buy_id: groupBuyId, recon: filter, rail: railFilter }, { enabled });
  const [rawRails, , , reloadRails] = useLoadAction(listRailRecon, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawPending, pendingLoading, pendingError, reloadPending] = useLoadAction(listPendingCryptoPayments, [], { group_buy_id: groupBuyId }, { enabled });

  const recon = rows<ReconRow>(rawRecon);
  const rails = rows<RailRow>(rawRails);
  const pending = rows<PendingPayment>(rawPending);

  const [doRecord] = useMutateAction(recordChainVerification);
  const [doManual] = useMutateAction(addManualPaymentByNumber);

  const [verifying, setVerifying] = useState<Record<number, string>>({});

  // manual payment form
  const [mOrder, setMOrder] = useState('');
  const [mMethod, setMMethod] = useState('zelle');
  const [mAmount, setMAmount] = useState('');
  const [mRef, setMRef] = useState('');
  const [mError, setMError] = useState('');
  const [mSaving, setMSaving] = useState(false);

  const reloadAll = () => { reloadRecon(); reloadRails(); reloadPending(); };

  // The auto-reconcile pass runs once per campaign when this page opens
  // with pending crypto payments, and on demand; the app-level provider
  // keeps it to one run at a time across pages. Whatever started a run,
  // the lists here refresh when it ends.
  const autoRecon = useAutoRecon();
  const autoRanFor = useRef<number | null>(null);
  // Until the pending list's read lands, rawPending is [] (useLoadAction's
  // while-loading value), which reads as "nothing pending". So the open-time
  // decision waits for a read of THIS campaign to finish: seen loading, then
  // settled without an error. A read never seen loading never decides.
  const pendingReadFor = useRef<number | null>(null);
  useEffect(() => {
    if (pendingLoading) { pendingReadFor.current = groupBuyId; return; }
    if (!enabled || groupBuyId == null || pendingError || pendingReadFor.current !== groupBuyId) return;
    if (autoRanFor.current === groupBuyId) return;
    autoRanFor.current = groupBuyId;
    if (pending.length > 0) void autoRecon.run(groupBuyId, 'recon page');
  }, [enabled, groupBuyId, rawPending, pendingLoading, pendingError]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!autoRecon.state.running && autoRecon.state.summary) reloadAll();
  }, [autoRecon.state.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const runAutoNow = () => { if (groupBuyId != null) void autoRecon.run(groupBuyId, 'manual'); };

  // money in this buy's wallets that no payment, claim or swap holds (1790110000)
  const arrivals = useWalletArrivals(groupBuyId, settings);
  const onArrivalHashAdded = () => {
    reloadAll();
    arrivals.reloadOwing();
    if (groupBuyId != null) void autoRecon.run(groupBuyId, 'hash added from the wallet');
  };

  const verifyOne = async (p: PendingPayment) => {
    setVerifying(v => ({ ...v, [p.payment_id]: 'checking…' }));
    try {
      // netted against the wallet THIS order was told to pay (a storefront
      // buy's own wallet), else the Settings wallet — the list carries it
      const res = await lookupTxPayment(p.method, p.tx_hash, settings, parseReceivingWallets(p.wallets));
      // our own wallet's swap: nothing written, the payment stays pending
      // for the operator to reject or override on the order
      if (res.needsPerson) {
        setVerifying(v => ({ ...v, [p.payment_id]: `Not recorded — ${res.needsPerson}` }));
        return;
      }
      const billed = parseFloat(p.total_usd);
      const tolerance = parseFloat(groupBuy?.reconcile_tolerance_usd || '1');
      // Native-token payments without a USD value stay pending-equivalent as
      // mismatch so someone prices them; stablecoin payments auto-resolve.
      const status = res.amountUsd > 0 && Math.abs(res.amountUsd - billed) <= tolerance ? 'verified'
        : res.amountUsd > 0 ? 'verified' // amount is real; order-level recon decides short/over
        : 'mismatch';
      const recorded = await doRecord({
        payment_id: p.payment_id,
        amount_usd: res.amountUsd,
        native_amount: res.nativeAmount != null ? String(res.nativeAmount) : '',
        native_symbol: res.nativeSymbol || '',
        value_at_pay_usd: '',
        status,
        notes: res.note,
        // still pending on the network the lookup ran against, or no write
        expected_method: p.method,
        // and that wallet is still the order's there, or no write
        expected_wallet: res.wallet.address,
        expected_ours_digest: res.wallet.oursDigest,
        actor: userName,
      }) as unknown[] | null;
      // Zero rows = the payment stopped being pending on this network
      // mid-lookup (e.g. it was rejected in the correction flow) — the stale
      // result was NOT written.

      const wrote = Array.isArray(recorded) ? recorded.length > 0 : !!recorded;
      const nativeOnly = res.amountUsd === 0 && res.nativeAmount != null && res.nativeAmount > 0;
      setVerifying(v => ({
        ...v,
        [p.payment_id]: !wrote ? 'skipped — no longer pending, or the order\'s wallet changed; reload and verify again'
          : nativeOnly ? `native ${res.nativeAmount} ${res.nativeSymbol} — needs a USD value: record our swap of it on the order`
          : 'done',
      }));
    } catch (e: unknown) {
      setVerifying(v => ({ ...v, [p.payment_id]: e instanceof Error ? e.message : 'failed' }));
    }
  };


  const addManual = async () => {
    const amt = Number(mAmount);
    if (!(amt > 0)) { setMError('Amount must be positive.'); return; }
    setMSaving(true); setMError('');
    try {
      // One atomic statement resolves the order (by campaign + number,
      // cancelled/refunded excluded) and inserts the payment — the recon
      // table's filters can't hide a valid order, and no lookup/insert race.
      const res = await doManual({
        group_buy_id: groupBuyId, order_number: mOrder, method: mMethod, tx_hash: '', receipt_ref: mRef,
        amount_usd: amt, notes: '', actor: userName,
      }) as { inserted: string }[] | { inserted: string };
      const inserted = Number(Array.isArray(res) ? res[0]?.inserted : res?.inserted);
      if (!inserted) { setMError('Order # not found in this campaign (or it is cancelled/refunded).'); setMSaving(false); return; }
      setMOrder(''); setMAmount(''); setMRef('');
      reloadAll();
    } catch (e: unknown) {
      setMError(e instanceof Error ? e.message : 'Failed to record payment');
    } finally {
      setMSaving(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
            <Scale className="h-6 w-6 text-cyan-300" /> Payments & Reconciliation
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Billed vs received per order and per rail · tolerance ±{fmtUSD(groupBuy?.reconcile_tolerance_usd || 1)}</p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {rails.map(r => {
          const gap = parseFloat(r.gap_usd || '0');
          return (
            <Card key={r.payment_rail || 'none'}>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm uppercase">{r.payment_rail || '—'} <span className="text-muted-foreground font-normal">· {r.order_count} orders</span></CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-0.5">
                <div className="flex justify-between"><span className="text-muted-foreground">Billed</span><span>{fmtUSD(r.billed_usd, { cents: false })}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Received</span><span>{fmtUSD(r.received_usd, { cents: false })}</span></div>
                <div className={`flex justify-between font-semibold ${Math.abs(gap) > 1 ? 'text-rose-400' : 'text-emerald-300'}`}>
                  <span>Gap</span><span>{fmtUSD(gap, { cents: false })}</span>
                </div>
                {Number(r.vendor_paid_usd) > 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground pt-1 border-t mt-1">
                    <span>Paid to vendors (from this wallet)</span>
                    <span>−{fmtUSD(r.vendor_paid_usd, { cents: false })}</span>
                  </div>
                )}
                {Number(r.refunded_usd) > 0 && (
                  <div className={`flex justify-between text-xs text-muted-foreground ${Number(r.vendor_paid_usd) > 0 ? '' : 'pt-1 border-t mt-1'}`}>
                    <span>Refunded to customers (from this wallet)</span>
                    <span>−{fmtUSD(r.refunded_usd, { cents: false })}</span>
                  </div>
                )}
                {r.wallet_name && (() => {
                  // Expected ≈ customer money received on this rail minus the
                  // payouts already reflected in the snapshot (dated at or
                  // before it). Received is already NET of refunds, so add
                  // back refunds not yet reflected in the snapshot and
                  // subtract nothing twice: expected = net received
                  // + (refunds_total − refunds_asof) − payouts_asof.
                  const expected = parseFloat(r.received_usd || '0')
                    + (parseFloat(r.refunded_usd || '0') - parseFloat(r.refunded_asof_usd || '0'))
                    - parseFloat(r.vendor_paid_asof_usd || '0');
                  const snapshot = r.wallet_balance_usd != null ? parseFloat(r.wallet_balance_usd) : null;
                  const drift = snapshot != null ? snapshot - expected : null;
                  return (
                    <div className={`text-xs text-muted-foreground ${Number(r.vendor_paid_usd) > 0 || Number(r.refunded_usd) > 0 ? '' : 'pt-1 border-t mt-1'} space-y-0.5`}>
                      <div className="flex justify-between">
                        <span>{r.wallet_name} snapshot</span>
                        <span>{fmtUSD(r.wallet_balance_usd, { cents: false })} · {fmtDateTime(r.snapshot_at)}</span>
                      </div>
                      {(Number(r.vendor_paid_usd) > 0 || Number(r.refunded_usd) > 0) && drift != null && Number(r.wallet_count) === 1 && (
                        <div
                          className="flex justify-between"
                          title="Approximation assuming this wallet is dedicated to this campaign — an opening balance or unrelated transfers land in the drift figure. The drift is a pointer to investigate, not a reconciliation verdict."
                        >
                          <span>≈ Expected if dedicated (received − payouts − refunds)</span>
                          <span>
                            {fmtUSD(expected, { cents: false })}
                            <span className={Math.abs(drift) <= 50 ? 'text-emerald-300' : 'text-amber-300'}>
                              {' '}({drift >= 0 ? '+' : '−'}{fmtUSD(Math.abs(drift), { cents: false })})
                            </span>
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Tabs defaultValue="orders">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="orders">Per-order</TabsTrigger>
          <TabsTrigger value="pending">Pending crypto ({pending.length})</TabsTrigger>
          <TabsTrigger value="manual">Record P2P payment</TabsTrigger>
          {arrivals.hasWallets && (
            <TabsTrigger value="nohash" className={arrivals.open.length > 0 ? 'text-amber-300' : ''}>
              No hash ({arrivals.scanning && !arrivals.result ? '…' : arrivals.open.length})
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="orders" className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            <Select value={filter} onValueChange={setFilter}>
              <SelectTrigger className="h-8 w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="short">short</SelectItem>
                <SelectItem value="over">over</SelectItem>
                <SelectItem value="awaiting">awaiting</SelectItem>
                <SelectItem value="matched">matched</SelectItem>
              </SelectContent>
            </Select>
            <Select value={railFilter} onValueChange={setRailFilter}>
              <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All payment rails</SelectItem>
                <SelectItem value="crypto">Crypto (all chains)</SelectItem>
                <SelectItem value="cash">Cash / P2P</SelectItem>
                <SelectItem value="eth">Ethereum</SelectItem>
                <SelectItem value="sol">Solana</SelectItem>
                <SelectItem value="base">Base</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* Phones: two-row entries — order # with billed → received on top,
              customer with diff, rail, status, and native flag below. */}
          <div className="md:hidden border rounded-lg divide-y">
            {recon.length === 0 && (
              <p className="text-center text-muted-foreground py-6 text-sm">Nothing here.</p>
            )}
            {recon.map(r => {
              const diff = parseFloat(r.diff_usd || '0');
              return (
                <button
                  key={r.order_id}
                  type="button"
                  onClick={() => setOpenOrderId(r.order_id)}
                  className="w-full text-left px-3 py-2.5 active:bg-muted/60"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium whitespace-nowrap">{r.order_number}</span>
                    <span className="text-sm whitespace-nowrap">
                      {fmtUSD(r.billed_usd)} <span className="text-muted-foreground">→</span> {fmtUSD(r.effective_received_usd)}
                      {r.override_usd != null && <span className="text-cyan-300 text-xs ml-1">(override)</span>}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span className="text-sm text-muted-foreground truncate">{r.customer_name}</span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {Math.abs(diff) > 0.005 && (
                        <span className={`text-xs font-medium ${r.recon_status === 'short' ? 'text-rose-400' : r.recon_status === 'over' ? 'text-blue-300' : 'text-muted-foreground'}`}>
                          {fmtUSD(diff)}
                        </span>
                      )}
                      <span className="text-xs uppercase text-muted-foreground">{r.payment_rail || '—'}</span>
                      <StatusPill value={r.recon_status} />
                      {Number(r.comp_usd) > 0 && (
                        <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">
                          comp −{fmtUSD(r.comp_usd)}
                        </span>
                      )}
                      {Number(r.writeoff_usd) > 0 && (
                        <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">
                          w/o −{fmtUSD(r.writeoff_usd)}
                        </span>
                      )}
                      {r.native_unpriced && (
                        <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">
                          native {r.native_unpriced}
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Tablets and up: the full table. */}
          <div className="hidden md:block border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order #</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Rail</TableHead>
                  <TableHead className="text-right">Billed</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Diff</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recon.map(r => (
                  <TableRow key={r.order_id} onClick={() => setOpenOrderId(r.order_id)} className="cursor-pointer hover:bg-muted/50">
                    <TableCell className="font-medium">{r.order_number}</TableCell>
                    <TableCell>{r.customer_name}</TableCell>
                    <TableCell>{r.payment_rail}</TableCell>
                    <TableCell className="text-right">
                      {fmtUSD(r.billed_usd)}
                      {(Number(r.comp_usd) > 0 || Number(r.writeoff_usd) > 0) && (
                        <span className="block text-[11px] text-emerald-300" title="Comped items and write-offs — the customer owes billed minus these">
                          {Number(r.comp_usd) > 0 ? `−${fmtUSD(r.comp_usd)} comp ` : ''}{Number(r.writeoff_usd) > 0 ? `−${fmtUSD(r.writeoff_usd)} w/o ` : ''}→ {fmtUSD(r.due_usd)} due
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {fmtUSD(r.effective_received_usd)}
                      {r.override_usd != null && <span className="text-cyan-300 text-xs ml-1">(override)</span>}
                    </TableCell>
                    <TableCell className={`text-right ${r.recon_status === 'short' ? 'text-rose-400' : r.recon_status === 'over' ? 'text-blue-300' : 'text-muted-foreground'}`}>
                      {fmtUSD(r.diff_usd)}
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1">
                        <StatusPill value={r.recon_status} />
                        {r.native_unpriced && (
                          <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title={`Customer paid in native ${r.native_unpriced} — coin amount recorded, no USD value yet. Open the order and record our swap of it to a stablecoin, or set an override for the TOTAL received USD (an override replaces the sum of payments).`}>
                            native {r.native_unpriced}
                          </span>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
                {recon.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-6">Nothing here.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="pending" className="mt-4 space-y-3">
          <AutoReconCard state={autoRecon.state} onRun={runAutoNow} canRun={groupBuyId != null} onOpenOrder={setOpenOrderId} />
          <p className="text-sm text-muted-foreground">
            Each row is a tx hash imported with an order that hasn't been checked on-chain yet — the pass above checks them all; Verify checks one by hand.
          </p>
          <div className="border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order #</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Chain</TableHead>
                  <TableHead>Tx hash</TableHead>
                  <TableHead className="text-right">Order total</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pending.map(p => (
                  <TableRow key={p.payment_id}>
                    <TableCell className="font-medium">
                      <button type="button" className="text-cyan-300 hover:underline" onClick={e => { e.stopPropagation(); setOpenOrderId(p.order_id); }}>
                        {p.order_number}
                      </button>
                    </TableCell>
                    <TableCell>{p.customer_name}</TableCell>
                    <TableCell className="uppercase">{p.method}</TableCell>
                    <TableCell><TxHash method={p.method} hash={p.tx_hash} /></TableCell>
                    <TableCell className="text-right">{fmtUSD(p.total_usd)}</TableCell>
                    <TableCell>
                      {verifying[p.payment_id] && verifying[p.payment_id] !== 'done'
                        ? <span className="text-xs text-muted-foreground">{verifying[p.payment_id]}</span>
                        : verifying[p.payment_id] === 'done'
                          ? <span className="text-xs text-emerald-300">verified ✓</span>
                          : <Button size="sm" variant="outline" onClick={() => verifyOne(p).then(reloadAll)}>Verify</Button>}
                    </TableCell>
                  </TableRow>
                ))}
                {pending.length === 0 && (
                  <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-6">No pending crypto payments.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="nohash" className="mt-4">
          <WalletArrivalsPanel
            state={arrivals}
            isStorefront={platformOf(groupBuy) === 'storefront'}
            toleranceUsd={parseFloat(groupBuy?.reconcile_tolerance_usd || '1')}
            userName={userName}
            onOpenOrder={setOpenOrderId}
            onHashAdded={onArrivalHashAdded}
          />
        </TabsContent>

        <TabsContent value="manual" className="mt-4">
          <Card className="max-w-lg">
            <CardHeader className="pb-2"><CardTitle className="text-base">Record a Zelle / Venmo / PayPal / cash payment</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <div className="grid gap-2 grid-cols-[1fr_7rem]">
                <Field label="Order #" hint="e.g. 2026-042">
                  <Input value={mOrder} onChange={e => setMOrder(e.target.value)} className="h-9" />
                </Field>
                <Field label="Method">
                  <Select value={mMethod} onValueChange={setMMethod}>
                    <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {['zelle', 'venmo', 'paypal', 'cash', 'other'].map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <div className="grid gap-2 grid-cols-[7rem_1fr]">
                <Field label="Amount USD">
                  <Input inputMode="decimal" value={mAmount} onChange={e => setMAmount(e.target.value)} className="h-9" />
                </Field>
                <Field label="Receipt / confirmation # · optional">
                  <Input value={mRef} onChange={e => setMRef(e.target.value)} className="h-9" />
                </Field>
              </div>
              {mError && <p className="text-sm text-rose-400">{mError}</p>}
              <Button size="sm" onClick={addManual} disabled={mSaving}>Record payment</Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <OrderDetailSheet orderId={openOrderId} onClose={() => { setOpenOrderId(null); reloadAll(); }} />
    </div>
  );
}
