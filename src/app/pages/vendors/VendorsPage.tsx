import React, { useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listVendors from '@/actions/vendors/listVendors';
import listVendorBalances from '@/actions/vendors/listVendorBalances';
import listVendorPayments from '@/actions/vendors/listVendorPayments';
import listVendorProductProgress from '@/actions/vendors/listVendorProductProgress';
import listVendorOtherItems from '@/actions/vendors/listVendorOtherItems';
import addVendorPaymentBatch from '@/actions/vendors/addVendorPaymentBatch';
import deleteVendorPayment from '@/actions/vendors/deleteVendorPayment';
import deleteVendorPaymentBatch from '@/actions/vendors/deleteVendorPaymentBatch';
import saveVendor from '@/actions/vendors/saveVendor';
import listWallets from '@/actions/financials/listWallets';
import { useApp } from '@/app/AppContext';
import { rows } from '@/lib/rows';
import { fmtUSD, fmtDate, fmtNum } from '@/lib/fmt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StatusPill } from '@/components/StatusPill';
import { Switch } from '@/components/ui/switch';
import { Store, AlertTriangle } from 'lucide-react';
import { Field } from '@/components/Field';

type Vendor = { id: number; code: string; name: string; active: boolean; in_house: boolean };
type Balance = {
  vendor_id: number; vendor_code: string; owed_usd: string; paid_usd: string;
  balance_usd: string; pay_status: string;
  product_owed_usd: string; freight_demand_usd: string; kits_demand: string;
  kits_paid: string; freight_paid_usd: string;
  /** Other-item adjustments owed to the vendor (1790102300), inside owed_usd, and what Other-items payment lines paid of it */
  other_owed_usd: string; other_paid_usd: string;
};
type Send = { id: number; wallet_name: string; chain: string; amount_usd: string; method: string | null; tx_ref: string | null };
type Payment = {
  id: number; paid_on: string; amount_usd: string; method: string | null;
  receipt_ref: string | null; note: string | null; vendor_code: string; wallet_name: string | null;
  kits_qty: string | null; freight_usd: string | null; sku_code: string | null;
  // a line of a batched payment (1790102100): the money is on the batch's
  // sends, repeated on every line of the batch; the log shows them once
  batch_id: number | null; sends: Send[] | null;
  // an Other-items line attributed to one Other item (1790102600)
  admin_adjustment_id: number | null; other_name: string | null;
  // a kit line's list value when it was recorded (1790102800); amount −
  // list value is the price difference the vendor charged. NULL = none kept
  list_value_usd: string | null;
};
type Wallet = { id: number; name: string; chain: string; active: boolean };
// an OTHER-item adjustment (1790102300): bought from the vendor at a typed
// cost, not a campaign product — owed at the vendor level, no kits ledger
type OtherItem = {
  id: number; vendor_id: number; vendor_code: string; other_name: string;
  other_unit_cost_usd: string; qty: string; expected_usd: string;
  beneficiary: string; stock: boolean; received_at: string | null; reason: string; created_at: string;
  /** vendor payment rows attributed to THIS item (1790102600); lump Other-items money is attributed to no item */
  paid_usd: string;
};
// an Other item's own ledger: cost − payments attributed to it
const otherLeft = (o: OtherItem) => Math.round((Number(o.expected_usd) - Number(o.paid_usd)) * 100) / 100;
const otherStatus = (o: OtherItem): string => {
  const paid = Number(o.paid_usd);
  const left = otherLeft(o);
  return paid === 0 ? 'unpaid' : left > 0 ? 'partial' : left === 0 ? 'paid' : 'OVERPAID';
};
// payment-line product value for an Other item
const OTHER_LINE = 'other:';
const isOtherLine = (product: string) => product.startsWith(OTHER_LINE);
type ProductProgress = {
  group_buy_product_id: number; vendor_code: string; sku_code: string;
  kits_demand: string; kits_paid: string; vendor_order_value_usd: string; per_kit_cost_usd: string;
  /** what the vendor charged above (+) or below (−) list on this product's kit lines (1790102800) */
  price_variance_usd: string;
  orders_kits: string; adj_kits: string;
  adj_detail: { kind: string; qty: string }[] | null;
};

// admin-adjustment kinds get distinct chips so it's visible at a glance
// that their kits are INSIDE the purchase numbers (color never the only
// signal — every chip carries its kind label and signed kit count)
const ADJ_CHIP_STYLES: [RegExp, string][] = [
  [/^stock plan$/, 'bg-emerald-400/10 text-emerald-300'],
  [/^group stock$/, 'bg-emerald-400/10 text-emerald-300'],
  [/^outside sale$/, 'bg-sky-400/10 text-sky-300'],
  [/^personal/, 'bg-indigo-400/10 text-indigo-300'],
  [/^admin$/, 'bg-slate-400/10 text-slate-300'],
];
const adjChipClass = (kind: string) =>
  (ADJ_CHIP_STYLES.find(([re]) => re.test(kind)) || [null, 'bg-slate-400/10 text-slate-300'])[1];

export function VendorsPage() {
  const { groupBuyId, userName } = useApp();
  const enabled = groupBuyId != null;
  const [rawVendors, , , reloadVendors] = useLoadAction(listVendors, [], {});
  const [rawBalances, , , reloadBalances] = useLoadAction(listVendorBalances, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawPayments, , , reloadPayments] = useLoadAction(listVendorPayments, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawWallets] = useLoadAction(listWallets, [], {});
  const [rawProgress, , , reloadProgress] = useLoadAction(listVendorProductProgress, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawOther] = useLoadAction(listVendorOtherItems, [], { group_buy_id: groupBuyId }, { enabled });

  const vendors = rows<Vendor>(rawVendors);
  const balances = rows<Balance>(rawBalances);
  const payments = rows<Payment>(rawPayments);
  const wallets = rows<Wallet>(rawWallets);
  const productProgress = rows<ProductProgress>(rawProgress);
  const otherItems = rows<OtherItem>(rawOther);

  const [doPayBatch] = useMutateAction(addVendorPaymentBatch);
  const [doSaveVendor] = useMutateAction(saveVendor);
  const [doDeletePayment] = useMutateAction(deleteVendorPayment);
  const [doDeleteBatch] = useMutateAction(deleteVendorPaymentBatch);

  const [pVendor, setPVendor] = useState('');
  const [pDate, setPDate] = useState('');
  const [pNote, setPNote] = useState('');
  // one payment = one or more product lines; each line's value auto-computes
  // from kits × the product's per-kit LIST cost. When the vendor charged a
  // different price for these kits (Ian, 2026-10-28: R20 at $50 for the
  // last 208 instead of the $52 the rest cost) the operator types the
  // $/kit — or the value — and the line records the difference as the
  // vendor's price for these kits (1790102800). The whole payment (lines,
  // freight, sends) is recorded as ONE batch, all or nothing.
  type PayLine = { product: string; kits: string; price: string; priceDirty: boolean; value: string; valueDirty: boolean };
  const blankLine = (): PayLine => ({ product: '', kits: '', price: '', priceDirty: false, value: '', valueDirty: false });
  const [pLines, setPLines] = useState<PayLine[]>([blankLine()]);
  const [pFreight, setPFreight] = useState('');
  // money for OTHER-item adjustments (not campaign products): a line with
  // no product, kits or freight (1790102400), capped against the vendor's
  // Other items owed minus what such lines already paid
  const [pOther, setPOther] = useState('');
  // the SENDS that carried the money: one per on-chain transfer, each from
  // its own wallet (rail) — a payment made as "$20,000 on SOL + $13,025 on
  // ETH" is two sends on one batch (Ian, 2026-10-26). Their total must
  // equal the lines + freight total; the server refuses otherwise.
  type PaySend = { wallet: string; amount: string; amountDirty: boolean; method: string; ref: string };
  const blankSend = (): PaySend => ({ wallet: '', amount: '', amountDirty: false, method: 'USDC', ref: '' });
  const [pSends, setPSends] = useState<PaySend[]>([blankSend()]);
  const [pError, setPError] = useState('');
  const [pSaving, setPSaving] = useState(false);

  const [nvCode, setNvCode] = useState('');
  const [nvError, setNvError] = useState('');
  // in-house stock (1790105900): set when the vendor is added, never changed
  const [nvInHouse, setNvInHouse] = useState(false);

  const overpaid = balances.filter(b => b.pay_status === 'OVERPAID');

  // what buying the REST actually costs, per vendor: each product's
  // remaining kits × its (blended) per-kit cost, clamped at zero per
  // product — unlike the netted Balance column, an over-payment on one
  // product can never make the other products' remaining kits look cheaper
  const remainingProductUsd = (vendorCode: string) =>
    Math.round(productProgress
      .filter(pp => pp.vendor_code === vendorCode)
      .reduce((s, pp) =>
        s + Math.max(Number(pp.kits_demand) - Number(pp.kits_paid), 0) * Number(pp.per_kit_cost_usd), 0) * 100) / 100;

  // a COA vendor's campaign products are ALL COA-prefixed (the same SKU
  // convention the wallet-coverage math scopes by); a vendor with any real
  // product line stays in the product section
  const [showCoaLines, setShowCoaLines] = useState(false);
  const isCoaVendor = (code: string) => {
    const pps = productProgress.filter(pp => pp.vendor_code === code);
    return pps.length > 0 && pps.every(pp => /^coa/i.test(pp.sku_code));
  };
  const productBalances = balances.filter(b => !isCoaVendor(b.vendor_code));
  const coaBalances = balances.filter(b => isCoaVendor(b.vendor_code));

  const vendorCode = vendors.find(v => String(v.id) === pVendor)?.code || '';
  const vendorProducts = productProgress.filter(pp => pp.vendor_code === vendorCode);
  // the vendor's Other items are pickable as payment lines too (value
  // "other:<id>"): units × typed unit cost, recorded as the batch's
  // Other-items money (no kits ledger to attribute to)
  const vendorOtherItems = otherItems.filter(o => String(o.vendor_id) === pVendor);
  const otherOf = (product: string) => vendorOtherItems.find(o => OTHER_LINE + o.id === product);

  // the line's product at LIST: per-kit cost (blended over tier blocks) for
  // a campaign product, unit cost for an Other item
  const lineListUnit = (l: PayLine): number | null => {
    const o = isOtherLine(l.product) ? otherOf(l.product) : undefined;
    const pp = o ? undefined : vendorProducts.find(v => String(v.group_buy_product_id) === l.product);
    return o ? Number(o.other_unit_cost_usd) : pp ? Number(pp.per_kit_cost_usd) : null;
  };
  // the $/kit the line implies: what the operator typed, else value ÷ kits
  const linePrice = (l: PayLine) =>
    l.priceDirty ? l.price
      : Number(l.kits) > 0 && Number(l.value) > 0 ? (Math.round(Number(l.value) / Number(l.kits) * 100) / 100).toFixed(2) : '';
  // the line's value against its kits at list: the price difference the
  // vendor is charging on this line (null when nothing to compare yet)
  const lineVariance = (l: PayLine): { unit: number; list: number; diff: number } | null => {
    const unit = lineListUnit(l);
    const kits = Number(l.kits), value = Number(l.value);
    if (unit === null || !(kits > 0) || !(value > 0)) return null;
    const list = Math.round(kits * unit * 100) / 100;
    const diff = Math.round((value - list) * 100) / 100;
    return Math.abs(diff) < 0.01 ? null : { unit, list, diff };
  };
  const setLine = (i: number, patch: Partial<PayLine>) => {
    setPLines(ls => ls.map((l, j) => {
      if (j !== i) return l;
      const next = { ...l, ...patch };
      // an Other item just picked: its units prefill from the adjustment
      if (patch.product !== undefined && isOtherLine(next.product) && !next.kits.trim()) {
        const o = otherOf(next.product);
        if (o) next.kits = String(Number(o.qty));
      }
      const kits = Number(next.kits);
      const atPrice = (price: number) => (kits > 0 ? (Math.round(kits * price * 100) / 100).toFixed(2) : '');
      if (patch.price !== undefined) {
        // a typed $/kit — the vendor's price for THESE kits — drives the
        // value; clearing it hands the value back to the list cost
        next.priceDirty = next.price.trim() !== '';
        next.valueDirty = false;
        if (next.priceDirty) next.value = Number(next.price) >= 0 ? atPrice(Number(next.price)) : '';
      }
      if (patch.value !== undefined) {
        // a typed value wins; the $/kit shows what it implies
        next.priceDirty = false; next.price = '';
      }
      // kits or product changed (or the $/kit was cleared): recompute from
      // the typed $/kit, else — unless the value is hand-edited — from the
      // list cost (units × unit cost for an Other item)
      if (patch.kits !== undefined || patch.product !== undefined || (patch.price !== undefined && !next.priceDirty)) {
        if (next.priceDirty) {
          next.value = atPrice(Number(next.price));
        } else if (!next.valueDirty) {
          const unit = lineListUnit(next);
          next.value = unit !== null ? atPrice(unit) : '';
        }
      }
      return next;
    }));
  };

  const linesTotal = pLines.reduce((sum, l) => sum + (Number(l.value) > 0 ? Number(l.value) : 0), 0);
  const paymentTotal = Math.round((linesTotal + (Number(pFreight) > 0 ? Number(pFreight) : 0) + (Number(pOther) > 0 ? Number(pOther) : 0)) * 100) / 100;
  const pVendorBal = balances.find(b => String(b.vendor_id) === pVendor);
  const otherOwed = pVendorBal ? Math.round((Number(pVendorBal.other_owed_usd) - Number(pVendorBal.other_paid_usd)) * 100) / 100 : null;
  // Other-items money in this payment: the picked Other-item lines plus
  // the lump field — one figure the server caps against otherOwed
  const otherLinesUsd = Math.round(pLines.filter(l => isOtherLine(l.product)).reduce((s, l) => s + (Number(l.value) > 0 ? Number(l.value) : 0), 0) * 100) / 100;
  const otherTotal = Math.round((otherLinesUsd + (Number(pOther) > 0 ? Number(pOther) : 0)) * 100) / 100;

  const setSend = (i: number, patch: Partial<PaySend>) =>
    setPSends(ss => ss.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  // the FIRST send the operator has not hand-typed an amount into takes
  // whatever the typed sends leave of the total: a single-rail payment
  // needs no amount typed at all, a two-rail one needs only the first.
  // Clearing a typed amount hands the field back to the auto-fill.
  const typedSum = pSends.reduce((s, x) => s + (x.amountDirty && Number(x.amount) > 0 ? Number(x.amount) : 0), 0);
  const autoIdx = pSends.findIndex(x => !x.amountDirty);
  const autoAmount = Math.round((paymentTotal - typedSum) * 100) / 100;
  const sendAmount = (i: number) =>
    pSends[i].amountDirty ? pSends[i].amount : (i === autoIdx && autoAmount > 0 ? autoAmount.toFixed(2) : '');
  const sendsTotal = Math.round(pSends.reduce((s, _, i) => s + (Number(sendAmount(i)) > 0 ? Number(sendAmount(i)) : 0), 0) * 100) / 100;
  const sendsMatch = Math.round(sendsTotal * 100) === Math.round(paymentTotal * 100);

  const recordPayment = async () => {
    const active = pLines.filter(l => l.product || l.kits.trim() || l.value.trim());
    if (!pVendor || !pDate) { setPError('Vendor and date are required.'); return; }
    if (active.length === 0 && !(Number(pFreight) > 0) && !(Number(pOther) > 0)) { setPError('Add at least one product line, freight, or Other items money.'); return; }
    if (pOther.trim() !== '' && (!/^\d+(?:\.\d{1,2})?$/.test(pOther.trim()) || !(Number(pOther) >= 0))) { setPError('Other items must be a dollar amount with at most 2 decimals.'); return; }
    for (const l of active) {
      if (!l.product) { setPError('Every line needs a product.'); return; }
      if (!/^\d+(?:\.\d{1,2})?$/.test(l.kits.trim()) || !(Number(l.kits) > 0)) { setPError('Every line needs a positive kit count (max 2 decimals).'); return; }
      if (!/^\d+(?:\.\d{1,2})?$/.test(l.value.trim()) || !(Number(l.value) > 0)) { setPError('Every line needs a positive $ value (max 2 decimals).'); return; }
    }
    // Other-item lines are money for the vendor's Other adjustments: they
    // travel as the batch's Other-items figure, not as product lines
    const productLines = active.filter(l => !isOtherLine(l.product));
    const otherLines = active.filter(l => isOtherLine(l.product));
    if (pFreight.trim() !== '' && (!/^\d+(?:\.\d{1,2})?$/.test(pFreight.trim()) || !(Number(pFreight) >= 0))) { setPError('Freight must be a dollar amount with at most 2 decimals.'); return; }
    const sends = pSends
      .map((s, i) => ({ ...s, amount: sendAmount(i) }))
      .filter(s => s.wallet || s.amount.trim() || s.ref.trim());
    if (sends.length === 0) { setPError('Add at least one send — the wallet the money left from.'); return; }
    for (const s of sends) {
      if (!s.wallet) { setPError('Every send needs a wallet.'); return; }
      if (!/^\d+(?:\.\d{1,2})?$/.test(s.amount.trim()) || !(Number(s.amount) > 0)) { setPError('Every send needs a positive $ amount (max 2 decimals).'); return; }
    }
    const sendsCents = sends.reduce((c, s) => c + Math.round(Number(s.amount) * 100), 0);
    if (sendsCents !== Math.round(paymentTotal * 100)) {
      setPError(`Sends total ${fmtUSD(sendsCents / 100)} must equal the lines + freight total ${fmtUSD(paymentTotal)}.`);
      return;
    }
    // deliberate over-buys (stocking beyond current demand) are allowed, but
    // only through an explicit confirmation — the server cap stays on for
    // anything not confirmed, so a typo still refuses. The owed figure the
    // user confirms AGAINST travels with the line: the server re-reads owed
    // under its lock and refuses if it shrank meanwhile, so a concurrent
    // recorder can never silently widen a confirmed over-buy.
    const kitsOwed = (l: PayLine) => {
      const pp = vendorProducts.find(v => String(v.group_buy_product_id) === l.product);
      return pp ? Math.round((Number(pp.kits_demand) - Number(pp.kits_paid)) * 100) / 100 : null;
    };
    const overLines = new Set(productLines.filter(l => {
      const owed = kitsOwed(l);
      return owed !== null && Number(l.kits) > owed;
    }));
    if (overLines.size > 0) {
      const detail = [...overLines].map(l => {
        const pp = vendorProducts.find(v => String(v.group_buy_product_id) === l.product)!;
        return `${pp.sku_code}: ${l.kits} kits, but only ${fmtNum(Math.max(kitsOwed(l)!, 0))} still owed`;
      }).join('\n');
      if (!window.confirm(`These lines exceed what is currently owed:\n\n${detail}\n\nRecord anyway? The vendor breakdown will flag them as over-paid.`)) return;
    }
    // freight beyond what the demand ledger says is owed (vendor added fees,
    // surcharges) is allowed the same way as kit over-buys: an explicit
    // confirmation whose owed figure travels with the payment — the server
    // re-reads freight-remaining under its lock and refuses a stale
    // confirmation rather than widening the over-payment silently
    const vendorBal = balances.find(b => String(b.vendor_id) === pVendor);
    const freightOwed = vendorBal ? Math.round((Number(vendorBal.freight_demand_usd) - Number(vendorBal.freight_paid_usd)) * 100) / 100 : null;
    const freightOver = Number(pFreight) > 0 && freightOwed !== null && Number(pFreight) > freightOwed;
    if (freightOver) {
      const ledgerLine = freightOwed! >= 0
        ? `only ${fmtUSD(freightOwed!)} of freight is still owed by the demand ledger`
        : `the freight ledger is already over-paid by ${fmtUSD(-freightOwed!)}`;
      if (!window.confirm(`Freight ${fmtUSD(Number(pFreight))} exceeds the ledger: ${ledgerLine}.\n\nVendor-added fees are a valid reason. Record anyway? The vendor breakdown will flag the freight as over-paid.`)) return;
    }
    // Other-items money beyond what the Other adjustments say is owed —
    // the vendor's total, or any ONE item beyond its own remaining (an item
    // line is attributed to that item, 1790102600): same confirm-then-
    // anchor contract as kits and freight, anchored on the vendor figure
    const itemOver = otherLines.filter(l => {
      const o = otherOf(l.product);
      return o ? Number(l.value) > Math.max(otherLeft(o), 0) : false;
    });
    const otherOver = otherTotal > 0 && otherOwed !== null && (otherTotal > otherOwed || itemOver.length > 0);
    if (otherOver) {
      const itemText = itemOver.length > 0
        ? '\n\n' + itemOver.map(l => { const o = otherOf(l.product)!; return `${o.other_name}: ${fmtUSD(Number(l.value))}, but only ${fmtUSD(Math.max(otherLeft(o), 0))} still owed on it`; }).join('\n')
        : '';
      if (!window.confirm(`Other items ${fmtUSD(otherTotal)} exceeds what the Other adjustments still owe this vendor (${fmtUSD(Math.max(otherOwed!, 0))}).${itemText}\n\nRecord anyway? The vendor breakdown will show the excess as over-paid.`)) return;
    }
    // the picked items are named on the batch so the log says what the
    // Other-items money was for (paid-ness itself is tracked per vendor)
    const otherNote = otherLines.length > 0
      ? 'other items: ' + otherLines.map(l => `${otherOf(l.product)?.other_name || '?'} ×${l.kits.trim()}`).join(', ')
      : '';
    const noteWithOther = [pNote.trim(), otherNote].filter(Boolean).join(' | ');
    setPSaving(true); setPError('');
    try {
      // ONE batch: lines + freight + sends insert together or not at all,
      // so the form never holds a half-recorded payment. A refusal names
      // every problem; the owed figures reload so pressing Record again
      // raises the override confirmation when that was the reason.
      const res = await doPayBatch({
        vendor_id: Number(pVendor), group_buy_id: groupBuyId, paid_on: pDate, note: noteWithOther,
        lines: JSON.stringify(productLines.map(l => ({
          group_buy_product_id: l.product, kits_qty: l.kits.trim(), amount_usd: l.value.trim(),
          allow_over: overLines.has(l) ? 'true' : '',
          confirmed_owed: overLines.has(l) ? String(kitsOwed(l) ?? '') : '',
        }))),
        freight_usd: pFreight.trim(),
        allow_over_freight: freightOver ? 'true' : '',
        confirmed_freight_owed: freightOver ? String(freightOwed ?? '') : '',
        // the lump field alone; each picked Other item travels as its own
        // attributed line (1790102600) — the server caps lump + lines
        // together against the vendor's Other items remaining
        other_usd: Number(pOther) > 0 ? Number(pOther).toFixed(2) : '',
        other_lines: JSON.stringify(otherLines.map(l => ({
          admin_adjustment_id: l.product.slice(OTHER_LINE.length), amount_usd: l.value.trim(),
        }))),
        allow_over_other: otherOver ? 'true' : '',
        confirmed_other_owed: otherOver ? String(otherOwed ?? '') : '',
        sends: JSON.stringify(sends.map(s => ({
          wallet_id: s.wallet, amount_usd: s.amount.trim(), method: s.method.trim(), tx_ref: s.ref.trim(),
        }))),
        actor: userName,
      }) as { batch_id: number | string | null; refused: { what: string; why: string }[] | null }[] | null;
      const row = Array.isArray(res) ? res[0] : null;
      if (row && row.batch_id != null) {
        setPLines([blankLine()]); setPFreight(''); setPOther(''); setPSends([blankSend()]); setPNote('');
      } else {
        const why = (row?.refused || []).map(r => `${r.what}: ${r.why}`).join('; ');
        setPError('Not recorded — nothing was written. ' + (why || 'The server refused the payment.'));
      }
    } catch (e: unknown) {
      setPError(e instanceof Error ? e.message : 'Failed to record payment');
    } finally {
      reloadBalances(); reloadPayments(); reloadProgress();
      setPSaving(false);
    }
  };

  const addNewVendor = async () => {
    const code = nvCode.trim().toUpperCase();
    if (!code) { setNvError('Code required'); return; }
    setNvError('');
    try {
      const res = await doSaveVendor({ code, name: code, notes: '', active: true, in_house: nvInHouse }) as unknown[] | null;
      // no row back (empty or absent): that code already exists as the OTHER
      // kind, which never changes — the same "zero rows = refused" reading
      // the Products page uses
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) {
        const was = vendors.find(v => v.code === code);
        setNvError(`${code} already exists as ${was?.in_house ? 'in-house stock' : 'a vendor'}, and that never changes. Use another code.`);
        return;
      }
      setNvCode(''); setNvInHouse(false);
      reloadVendors();
    } catch (e: unknown) {
      setNvError(e instanceof Error ? e.message : 'Failed');
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <Store className="h-6 w-6 text-cyan-300" /> Vendors
        </h1>
        <p className="text-sm text-muted-foreground mt-1">Balances are computed from final counts × unit cost; payments are logged, never typed over.</p>
      </div>

      {overpaid.length > 0 && (
        <div className="rounded border border-rose-400/40 bg-rose-400/10 p-3 text-sm text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          <span><span className="font-semibold">{overpaid.map(o => o.vendor_code).join(', ')}</span> {overpaid.length === 1 ? 'is' : 'are'} OVERPAID — money went out beyond what's owed.</span>
        </div>
      )}

      {/* STILL TO BUY — the shopping list, one card per product vendor
          with anything left: each product's remaining kits (demand − paid,
          never below zero) as the headline figure, with a progress bar and
          the $ those kits cost at the blended per-kit price; freight and
          Other items still owed as footer lines. The ledger table below
          keeps the full owed / paid / balance accounting; this card answers
          "what do I still have to order from them" at a glance (Ian,
          2026-10-27). Over-bought products are listed, not netted. */}
      {(() => {
        const cards = productBalances.map(b => {
          const lines = productProgress
            .filter(pp => pp.vendor_code === b.vendor_code)
            .map(pp => {
              const demand = Number(pp.kits_demand);
              const paid = Number(pp.kits_paid);
              const left = Math.round((demand - paid) * 100) / 100;
              const usd = Math.round(Math.max(left, 0) * Number(pp.per_kit_cost_usd) * 100) / 100;
              return { pp, demand, paid, left, usd };
            })
            .sort((x, y) => y.usd - x.usd || x.pp.sku_code.localeCompare(y.pp.sku_code));
          const toBuy = lines.filter(l => l.left > 0);
          const done = lines.filter(l => l.left === 0 && l.demand > 0);
          const over = lines.filter(l => l.left < 0);
          const kitsLeft = Math.round(toBuy.reduce((s, l) => s + l.left, 0) * 100) / 100;
          const usdLeft = remainingProductUsd(b.vendor_code);
          const freightLeft = Math.round((Number(b.freight_demand_usd) - Number(b.freight_paid_usd)) * 100) / 100;
          const otherUsdLeft = Math.round((Number(b.other_owed_usd) - Number(b.other_paid_usd)) * 100) / 100;
          // the Other items still owed by name (their own ledgers); lump
          // money sits at the vendor level, so the names are a guide and
          // the $ figure is the vendor's
          const otherNames = otherItems.filter(o => o.vendor_code === b.vendor_code && otherUsdLeft > 0 && Number(o.expected_usd) > Number(o.paid_usd)).map(o => o.other_name);
          const totalLeft = Math.round((usdLeft + Math.max(freightLeft, 0) + Math.max(otherUsdLeft, 0)) * 100) / 100;
          return { b, toBuy, done, over, kitsLeft, usdLeft, freightLeft, otherLeft: otherUsdLeft, otherNames, totalLeft };
        });
        const open = cards.filter(c => c.kitsLeft > 0 || c.freightLeft > 0 || c.otherLeft > 0);
        if (cards.length > 0 && open.length === 0) {
          return (
            <p className="text-sm text-emerald-300">Every vendor order is bought in full — nothing left to buy.</p>
          );
        }
        return open.length > 0 ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {open.map(c => (
              <Card key={c.b.vendor_id} className="border-cyan-400/30">
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span>Still to buy · {c.b.vendor_code}</span>
                    <span className="text-sm font-normal text-muted-foreground tabular-nums">
                      {c.kitsLeft > 0 ? <><span className="text-foreground font-semibold">{fmtNum(c.kitsLeft)}</span> kits · </> : null}
                      {fmtUSD(c.totalLeft)} to pay
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {c.toBuy.map(l => {
                    const pct = l.demand > 0 ? Math.min(l.paid / l.demand, 1) * 100 : 0;
                    return (
                      <div key={l.pp.group_buy_product_id} className="grid grid-cols-[minmax(0,1fr)_5.5rem_6rem] gap-x-3 items-center">
                        <div className="min-w-0">
                          <div className="flex justify-between gap-2 text-sm">
                            <span className="font-medium truncate">{l.pp.sku_code}</span>
                            <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums">{fmtNum(l.paid)}/{fmtNum(l.demand)} paid</span>
                          </div>
                          <div className="h-1.5 rounded bg-muted mt-1 overflow-hidden" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${l.pp.sku_code} kits paid`}>
                            <div className="h-full bg-cyan-400/70" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="text-right whitespace-nowrap tabular-nums">
                          <span className="text-lg font-semibold">{fmtNum(l.left)}</span>
                          <span className="text-xs text-muted-foreground"> kits</span>
                        </div>
                        <div className="text-right text-sm tabular-nums whitespace-nowrap" title={`${fmtNum(l.left)} kits × ${fmtUSD(l.pp.per_kit_cost_usd)}/kit`}>
                          {fmtUSD(l.usd)}
                        </div>
                      </div>
                    );
                  })}
                  {c.over.length > 0 && (
                    <p className="text-xs text-amber-300">
                      Over-bought: {c.over.map(l => `${l.pp.sku_code} by ${fmtNum(-l.left)}`).join(', ')} — not netted against the kits above.
                    </p>
                  )}
                  {c.done.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      <span className="text-emerald-300">Bought in full:</span> {c.done.map(l => l.pp.sku_code).join(', ')}
                    </p>
                  )}
                  {(c.freightLeft !== 0 || c.otherLeft !== 0) && (
                    <div className="border-t pt-2 text-xs text-muted-foreground space-y-0.5">
                      {c.freightLeft > 0 && <div className="flex justify-between"><span>Freight still owed</span><span className="tabular-nums">{fmtUSD(c.freightLeft)}</span></div>}
                      {c.freightLeft < 0 && <div className="flex justify-between text-amber-300"><span>Freight over-paid</span><span className="tabular-nums">{fmtUSD(-c.freightLeft)}</span></div>}
                      {c.otherLeft > 0 && (
                        <div className="flex justify-between gap-3">
                          <span className="min-w-0">Other items still owed{c.otherNames.length > 0 ? ` · ${c.otherNames.join(', ')}` : ''}</span>
                          <span className="tabular-nums whitespace-nowrap">{fmtUSD(c.otherLeft)}</span>
                        </div>
                      )}
                      {c.otherLeft < 0 && <div className="flex justify-between text-amber-300"><span>Other items over-paid</span><span className="tabular-nums">{fmtUSD(-c.otherLeft)}</span></div>}
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        ) : null;
      })()}

      <div className="border rounded-lg overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Vendor</TableHead>
              <TableHead className="text-right">Owed</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead className="text-right">Kits left</TableHead>
              <TableHead className="text-right">Freight left</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(() => {
              const vendorRows = (b: Balance, withLines: boolean) => (
                <React.Fragment key={b.vendor_id}>
                <TableRow>
                  <TableCell className="font-medium">{b.vendor_code}</TableCell>
                  <TableCell className="text-right">
                    {fmtUSD(b.owed_usd)}
                    {(Number(b.other_owed_usd) > 0 || Number(b.other_paid_usd) > 0) && (() => {
                      // Other-items money paid as a LUMP (attributed to no
                      // item): the vendor's Other-items paid minus what the
                      // item rows below account for
                      const attributed = otherItems.filter(o => o.vendor_code === b.vendor_code).reduce((s, o) => s + Number(o.paid_usd), 0);
                      const lump = Math.round((Number(b.other_paid_usd) - attributed) * 100) / 100;
                      return (
                        <span className="block text-[10px] text-muted-foreground font-normal whitespace-nowrap"
                          title="Admin adjustments for items that are not campaign products, bought from this vendor at a typed cost — no kits, no freight. Pay them by picking the item as a payment line; money typed into the lump Other items $ field is attributed to no item.">
                          other items {fmtUSD(b.other_paid_usd)}/{fmtUSD(b.other_owed_usd)} paid
                          {lump > 0 && <span className="text-amber-300"> · {fmtUSD(lump)} not tied to an item</span>}
                        </span>
                      );
                    })()}
                  </TableCell>
                  <TableCell className="text-right">{fmtUSD(b.paid_usd)}</TableCell>
                  <TableCell className={`text-right font-medium ${parseFloat(b.balance_usd) < 0 ? 'text-rose-400' : ''}`}>
                    {fmtUSD(b.balance_usd)}
                    {(() => {
                      const rem = remainingProductUsd(b.vendor_code);
                      // only shown when it differs from the netted balance —
                      // that difference is exactly the over-payments hiding
                      // inside the aggregate (plus freight, tracked in its
                      // own column)
                      return rem > 0 ? (
                        <span className="block text-[10px] text-violet-300 font-normal whitespace-nowrap"
                          title="Sum over products of remaining kits × per-kit cost, clamped at zero per product — what buying the rest actually costs. Over-payments on one product do not offset other products here; freight is tracked separately in Freight left.">
                          product left to buy {fmtUSD(rem)}
                        </span>
                      ) : null;
                    })()}
                  </TableCell>
                  <TableCell className="text-right">
                    {(() => {
                      const left = Number(b.kits_demand) - Number(b.kits_paid);
                      const vendorAdj = productProgress
                        .filter(pp => pp.vendor_code === b.vendor_code)
                        .reduce((s, pp) => s + Number(pp.adj_kits), 0);
                      return (
                        <span className={left === 0 ? 'text-emerald-300' : left < 0 ? 'text-amber-300 font-medium' : ''}>
                          {left < 0 ? `over by ${fmtNum(-left)}` : fmtNum(left)}
                          <span className="block text-[10px] text-muted-foreground font-normal">{fmtNum(b.kits_paid)}/{fmtNum(b.kits_demand)} paid</span>
                          {vendorAdj !== 0 && (
                            <span className="block text-[10px] text-indigo-700 font-normal whitespace-nowrap"
                              title="Kits this vendor's demand includes from admin adjustments — see the product lines below for the per-kind split">
                              incl. {fmtNum(vendorAdj)} adj kits
                            </span>
                          )}
                        </span>
                      );
                    })()}
                  </TableCell>
                  <TableCell className="text-right">
                    {(() => {
                      const left = Number(b.freight_demand_usd) - Number(b.freight_paid_usd);
                      return (
                        <span className={left === 0 ? 'text-emerald-300' : left < 0 ? 'text-amber-300 font-medium' : ''}>
                          {left < 0 ? `over by ${fmtUSD(-left)}` : fmtUSD(left)}
                          <span className="block text-[10px] text-muted-foreground font-normal">{fmtUSD(b.freight_paid_usd)}/{fmtUSD(b.freight_demand_usd)} paid</span>
                        </span>
                      );
                    })()}
                  </TableCell>
                  <TableCell><StatusPill value={b.pay_status} /></TableCell>
                </TableRow>
                {/* Other-item adjustments bought from this vendor: owed at
                    the vendor level (the "other items paid/owed" line on
                    the vendor row), no kits or freight of their own */}
                {withLines && otherItems.filter(o => o.vendor_code === b.vendor_code).map(o => (
                  <TableRow key={`oi-${o.id}`} className="bg-muted/30 hover:bg-muted/40">
                    <TableCell className="pl-8 text-sm text-muted-foreground">
                      ↳ {o.other_name}
                      <span className="ml-1.5 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                        title={`Not a campaign product — ${fmtNum(o.qty)} × ${fmtUSD(o.other_unit_cost_usd)} typed cost; no demand, kits or freight`}>
                        other
                      </span>
                      <span className={`ml-1.5 rounded text-[10px] font-semibold px-1.5 py-0.5 whitespace-nowrap ${adjChipClass(o.stock ? 'group stock' : o.beneficiary === 'both' ? 'outside sale' : 'personal')}`}
                        title={o.stock ? 'Group stock — out of net profit, funded equally by the partners' : o.beneficiary === 'both' ? (o.received_at ? 'Outside customer — received' : 'Outside customer — awaiting their payment') : `Personal — deducted from ${o.beneficiary}'s payout`}>
                        {o.stock ? 'group stock' : o.beneficiary === 'both' ? 'outside sale' : `personal: ${o.beneficiary}`}
                      </span>
                    </TableCell>
                    <TableCell className="text-right text-sm text-muted-foreground">
                      {fmtUSD(o.expected_usd)}
                      <span className="block text-[10px] whitespace-nowrap">{fmtNum(o.qty)} × {fmtUSD(o.other_unit_cost_usd)}</span>
                    </TableCell>
                    {/* the item's own ledger (1790102600): payment rows
                        attributed to it — a paid item reads as paid here,
                        not only inside the vendor's Other-items total */}
                    <TableCell className="text-right text-sm text-muted-foreground">{fmtUSD(o.paid_usd)}</TableCell>
                    <TableCell className={`text-right text-sm ${otherLeft(o) === 0 ? 'text-emerald-300' : otherLeft(o) < 0 ? 'text-rose-400' : ''}`}>
                      {fmtUSD(otherLeft(o))}
                    </TableCell>
                    <TableCell className="text-right text-[10px] text-muted-foreground whitespace-nowrap">{fmtNum(o.qty)} units</TableCell>
                    <TableCell />
                    <TableCell><StatusPill value={otherStatus(o)} /></TableCell>
                  </TableRow>
                ))}
                {withLines && productProgress.filter(pp => pp.vendor_code === b.vendor_code).map(pp => {
                  const left = Number(pp.kits_demand) - Number(pp.kits_paid);
                  const adj = Number(pp.adj_kits);
                  return (
                    <TableRow key={`pp-${pp.group_buy_product_id}`} className="bg-muted/30 hover:bg-muted/40">
                      <TableCell className="pl-8 text-sm text-muted-foreground">
                        ↳ {pp.sku_code}
                        {/* every admin adjustment that ADDS TO (or removes
                            from) the purchase numbers gets a labeled chip —
                            the demand cell on the right shows the same split
                            as orders + adj */}
                        {adj !== 0 && (pp.adj_detail || []).map(d => (
                          <span key={d.kind}
                            className={`ml-1.5 rounded text-[10px] font-semibold px-1.5 py-0.5 whitespace-nowrap ${adjChipClass(d.kind)}`}
                            title={`${fmtNum(Math.abs(Number(d.qty)))} ${Number(d.qty) < 0 ? 'kits removed from' : 'kits added to'} the vendor order by ${d.kind} adjustments — included in this product's demand`}>
                            {Number(d.qty) < 0 ? '−' : '+'}{fmtNum(Math.abs(Number(d.qty)))} {d.kind}
                          </span>
                        ))}
                      </TableCell>
                      <TableCell className="text-right text-sm text-muted-foreground">
                        {(() => {
                          // owed for the product = the plan (ordered kits at
                          // list) + what the vendor charged off list on the
                          // kits already bought (1790102800)
                          const variance = Number(pp.price_variance_usd);
                          return variance !== 0 ? (
                            <>
                              {fmtUSD(Number(pp.vendor_order_value_usd) + variance, { cents: false })}
                              <span className="block text-[10px] text-amber-300 whitespace-nowrap"
                                title="Kit lines recorded at a price other than list: what the vendor charged below (−) or above (+) list for the kits already bought. This vendor's Owed and the product's cost in P&L include it.">
                                list {fmtUSD(pp.vendor_order_value_usd, { cents: false })} {variance < 0 ? '−' : '+'} {fmtUSD(Math.abs(variance))} vendor price diff
                              </span>
                            </>
                          ) : fmtUSD(pp.vendor_order_value_usd, { cents: false });
                        })()}
                        {(() => {
                          const remKits = Math.max(Number(pp.kits_demand) - Number(pp.kits_paid), 0);
                          const remUsd = Math.round(remKits * Number(pp.per_kit_cost_usd) * 100) / 100;
                          return remUsd > 0 ? (
                            <span className="block text-[10px] text-violet-300 whitespace-nowrap"
                              title={`${fmtNum(remKits)} kits still to buy × ${fmtUSD(pp.per_kit_cost_usd)}/kit`}>
                              left to buy {fmtUSD(remUsd)}
                            </span>
                          ) : null;
                        })()}
                      </TableCell>
                      <TableCell />
                      <TableCell />
                      <TableCell className="text-right text-sm">
                        <span className={left === 0 ? 'text-emerald-300' : left < 0 ? 'text-amber-300 font-medium' : ''}>
                          {left < 0 ? `over by ${fmtNum(-left)}` : fmtNum(left)}
                          <span className="block text-[10px] text-muted-foreground font-normal">{fmtNum(pp.kits_paid)}/{fmtNum(pp.kits_demand)} paid</span>
                          {adj !== 0 && (
                            <span className="block text-[10px] text-indigo-700 font-normal whitespace-nowrap"
                              title="The purchase total is customer orders plus admin adjustments (rounded up to whole kits)">
                              = {fmtNum(pp.orders_kits)} orders {adj < 0 ? '−' : '+'} {fmtNum(Math.abs(adj))} adj
                            </span>
                          )}
                        </span>
                      </TableCell>
                      <TableCell />
                      <TableCell />
                    </TableRow>
                  );
                })}
                </React.Fragment>
              );
              return (
                <>
                  {productBalances.map(b => vendorRows(b, true))}
                  {coaBalances.length > 0 && (
                    <TableRow className="bg-muted/50 hover:bg-muted/50">
                      <TableCell colSpan={7} className="py-1.5">
                        <span className="flex items-center gap-3 text-xs font-semibold uppercase text-muted-foreground">
                          COA vendors
                          <span className="flex items-center gap-1.5 font-normal normal-case">
                            <Switch checked={showCoaLines} onCheckedChange={setShowCoaLines} className="scale-75" />
                            show product lines
                          </span>
                        </span>
                      </TableCell>
                    </TableRow>
                  )}
                  {coaBalances.map(b => vendorRows(b, showCoaLines))}
                </>
              );
            })()}
            {balances.length === 0 && (
              <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-6">No campaign products yet — vendor balances appear once products are configured.</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Record vendor payment</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {/* persistent labels (form-UX sweep 2026-09-12) */}
            <div className="grid gap-3 grid-cols-2">
              <Field label="Vendor">
                <Select value={pVendor} disabled={pSaving} onValueChange={v => { setPVendor(v); setPLines([blankLine()]); }}>
                  <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                  <SelectContent>
                    {/* in-house stock is owed nothing and takes no payment (1790105900) */}
                    {vendors.filter(v => v.active && !v.in_house).map(v => <SelectItem key={v.id} value={String(v.id)}>{v.code}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Payment date">
                <Input type="date" value={pDate} disabled={pSaving} onChange={e => setPDate(e.target.value)} className="h-9 w-full" />
              </Field>
            </div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Product lines · kits paid for{vendorOtherItems.length > 0 ? ' · Other items pickable too' : ''}</p>
            {pLines.map((l, i) => (
              <div key={i} className="flex flex-wrap gap-2 items-center">
                <Select value={l.product} disabled={pSaving} onValueChange={v => setLine(i, { product: v })}>
                  <SelectTrigger className="h-9 flex-1 min-w-40"><SelectValue placeholder={pVendor ? 'Product' : 'Pick a vendor first'} /></SelectTrigger>
                  <SelectContent>
                    {vendorProducts.map(pp => (
                      <SelectItem key={pp.group_buy_product_id} value={String(pp.group_buy_product_id)}>
                        {pp.sku_code} ({fmtNum(Number(pp.kits_demand) - Number(pp.kits_paid))} left @ {fmtUSD(pp.per_kit_cost_usd)})
                      </SelectItem>
                    ))}
                    {/* the vendor's Other-item adjustments: paid as the
                        batch's Other-items money, named on the note */}
                    {vendorOtherItems.map(o => (
                      <SelectItem key={OTHER_LINE + o.id} value={OTHER_LINE + o.id}>
                        {o.other_name} · other ({fmtNum(o.qty)} × {fmtUSD(o.other_unit_cost_usd)}{otherLeft(o) === Number(o.expected_usd) ? '' : otherLeft(o) <= 0 ? ' · paid' : ` · ${fmtUSD(otherLeft(o))} left`})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input placeholder={isOtherLine(l.product) ? 'Units' : 'Kits'} inputMode="decimal" value={l.kits} disabled={pSaving} onChange={e => setLine(i, { kits: e.target.value })} className="h-9 w-20" />
                <Input placeholder={isOtherLine(l.product) ? '$/unit' : '$/kit'} inputMode="decimal" value={linePrice(l)} disabled={pSaving}
                  title="What the vendor charged per kit for THESE kits — type it when it differs from the campaign's cost; the value follows"
                  onChange={e => setLine(i, { price: e.target.value })} className="h-9 w-24" />
                <Input placeholder="Value $" inputMode="decimal" value={l.value} disabled={pSaving} onChange={e => setLine(i, { value: e.target.value, valueDirty: e.target.value.trim() !== '' })} className="h-9 w-28" />
                {pLines.length > 1 && (
                  <Button size="sm" variant="ghost" className="h-9 px-2 text-rose-400" disabled={pSaving} onClick={() => setPLines(ls => ls.filter((_, j) => j !== i))}>✕</Button>
                )}
                {(() => {
                  // the line is priced off list: say so, and what it means
                  const v = lineVariance(l);
                  if (!v) return null;
                  const o = isOtherLine(l.product) ? otherOf(l.product) : undefined;
                  return o ? (
                    <p className="basis-full text-[10px] text-rose-400 leading-tight">
                      {o.other_name} is listed at {fmtUSD(v.unit)}/unit — this pays {fmtUSD(Math.abs(v.diff))} {v.diff < 0 ? 'less' : 'more'} than {fmtNum(Number(l.kits))} units cost, leaving the item {v.diff < 0 ? 'partly owed' : 'over-paid'}. If the vendor changed the price, edit the item's cost on the Products page first.
                    </p>
                  ) : (
                    <p className="basis-full text-[10px] text-amber-300 leading-tight">
                      {fmtUSD(Number(linePrice(l)))}/kit vs list {fmtUSD(v.unit)} · {fmtUSD(Math.abs(v.diff))} {v.diff < 0 ? 'under' : 'over'} list — recorded as the vendor's price for these kits; the product's cost and this vendor's Owed follow it.
                    </p>
                  );
                })()}
              </div>
            ))}
            <div className="flex flex-wrap gap-2 items-center">
              <Button size="sm" variant="outline" className="h-8 text-xs" disabled={!pVendor || pSaving}
                onClick={() => setPLines(ls => [...ls, blankLine()])}>
                + Add product line
              </Button>
              <Field label="Freight $ · optional" className="w-40">
                <Input inputMode="decimal" value={pFreight} disabled={pSaving} onChange={e => setPFreight(e.target.value)} className="h-9 w-full" />
              </Field>
              <Field label="Other items $ · lump, optional" className="w-44"
                hint={otherOwed !== null && (otherOwed !== 0 || otherTotal > 0) ? `${fmtUSD(Math.max(otherOwed, 0))} still owed${otherLinesUsd > 0 ? ` · ${fmtUSD(otherLinesUsd)} in lines above` : ''}` : 'or pick Other items as lines above'}>
                <Input inputMode="decimal" value={pOther} disabled={pSaving} onChange={e => setPOther(e.target.value)} className="h-9 w-full" />
              </Field>
            </div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Sends · wallet · amount · token · tx ref</p>
            {pSends.map((s, i) => (
              <div key={i} className="flex flex-wrap gap-2 items-center">
                <Select value={s.wallet} disabled={pSaving} onValueChange={v => setSend(i, { wallet: v })}>
                  <SelectTrigger className="h-9 w-36"><SelectValue placeholder="Wallet" /></SelectTrigger>
                  <SelectContent>
                    {wallets.filter(w => w.active).map(w => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input placeholder="Amount $" inputMode="decimal" value={sendAmount(i)} disabled={pSaving}
                  title={s.amountDirty ? 'Typed amount — clear it to auto-fill the remainder' : 'Auto-fills with what the other sends leave of the total'}
                  onChange={e => setSend(i, { amount: e.target.value, amountDirty: e.target.value.trim() !== '' })} className="h-9 w-28" />
                <Input placeholder="USDC" value={s.method} disabled={pSaving} onChange={e => setSend(i, { method: e.target.value })} className="h-9 w-20" />
                <Input placeholder="Tx hash / receipt · optional" value={s.ref} disabled={pSaving} onChange={e => setSend(i, { ref: e.target.value })} className="h-9 flex-1 min-w-40" />
                {pSends.length > 1 && (
                  <Button size="sm" variant="ghost" className="h-9 px-2 text-rose-400" disabled={pSaving} onClick={() => setPSends(ss => ss.filter((_, j) => j !== i))}>✕</Button>
                )}
              </div>
            ))}
            <div className="flex flex-wrap gap-2 items-end">
              <Button size="sm" variant="outline" className="h-8 text-xs" disabled={pSaving}
                title="The same payment sent on another rail — e.g. part on SOL, the rest on ETH"
                onClick={() => setPSends(ss => [...ss, blankSend()])}>
                + Add send (another rail)
              </Button>
              <Field label="Note · optional" className="flex-1 min-w-40">
                <Input value={pNote} disabled={pSaving} onChange={e => setPNote(e.target.value)} className="h-9 w-full" />
              </Field>
            </div>
            {pError && <p className="text-sm text-rose-400">{pError}</p>}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-semibold">
                Total: {fmtUSD(paymentTotal)}
                {paymentTotal > 0 && (
                  <span className={`block text-[10px] font-normal ${sendsMatch ? 'text-emerald-300' : 'text-rose-400'}`}>
                    {sendsMatch ? `sends cover it (${pSends.filter((_, i) => Number(sendAmount(i)) > 0).length} send${pSends.filter((_, i) => Number(sendAmount(i)) > 0).length === 1 ? '' : 's'})` : `sends total ${fmtUSD(sendsTotal)} — must equal the total`}
                  </span>
                )}
              </span>
              <Button size="sm" onClick={recordPayment} disabled={pSaving || paymentTotal <= 0 || !sendsMatch}>Record payment</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Add vendor</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <Field label="Vendor code" className="flex-1">
                <Input placeholder="e.g. MEDUSA" value={nvCode} onChange={e => setNvCode(e.target.value)} className="h-9 w-full" />
              </Field>
              <Button size="sm" className="h-9 self-end" onClick={addNewVendor}>Add</Button>
            </div>
            <label className="flex items-start gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={nvInHouse} onChange={e => setNvInHouse(e.target.checked)} />
              <span>In-house stock: stock we already own. Its lines' unit cost is our cost of goods: it counts against profit, but nothing is owed or paid to anyone. This can't be changed after you add it.</span>
            </label>
            {nvError && <p className="text-sm text-rose-400">{nvError}</p>}
            <p className="text-xs text-muted-foreground">Existing: {vendors.map(v => v.in_house ? `${v.code} (in-house)` : v.code).join(', ')}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Payment log</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table className="min-w-[900px]">
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Kits</TableHead>
                <TableHead className="text-right">Freight</TableHead>
                <TableHead>Wallet</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Note</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.map((p, i) => {
                // a batched payment's lines arrive contiguous (the loader
                // orders by batch): its FIRST line gets a header row above
                // it carrying the batch total, its sends (one per rail) and
                // the one Remove that takes the whole batch
                const batched = p.batch_id != null;
                const firstOfBatch = batched && (i === 0 || payments[i - 1].batch_id !== p.batch_id);
                const batchLines = batched ? payments.filter(q => q.batch_id === p.batch_id) : [];
                const batchTotal = batchLines.reduce((s, q) => s + Number(q.amount_usd), 0);
                return (
                  <React.Fragment key={p.id}>
                    {firstOfBatch && (
                      <TableRow className="bg-muted/30 hover:bg-muted/40">
                        <TableCell>{fmtDate(p.paid_on)}</TableCell>
                        <TableCell className="font-medium">{p.vendor_code}</TableCell>
                        <TableCell className="text-right font-medium">{fmtUSD(batchTotal)}</TableCell>
                        <TableCell colSpan={6} className="text-xs">
                          <span className="text-muted-foreground mr-1">{batchLines.length} line{batchLines.length === 1 ? '' : 's'} · sent as</span>
                          {(p.sends || []).map(s => (
                            <span key={s.id} className="inline-flex items-center gap-1 rounded bg-slate-400/10 px-1.5 py-0.5 mr-1.5 whitespace-nowrap"
                              title={s.tx_ref ? `${s.wallet_name} (${s.chain}) · ${s.method || '—'} · ${fmtUSD(s.amount_usd)} · ${s.tx_ref}` : `${s.wallet_name} (${s.chain}) · ${s.method || '—'} · ${fmtUSD(s.amount_usd)}`}>
                              <span className="font-medium">{s.wallet_name}</span> · {s.method || '—'} · {fmtUSD(s.amount_usd)}
                              {s.tx_ref && <span className="text-muted-foreground font-mono">· {s.tx_ref.length > 14 ? s.tx_ref.slice(0, 14) + '…' : s.tx_ref}</span>}
                            </span>
                          ))}
                          {p.note && <span className="block text-muted-foreground mt-0.5">{p.note}</span>}
                        </TableCell>
                        <TableCell>
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400"
                            onClick={async () => {
                              // Deleting a payment moves real balances — the
                              // whole batch goes (every line and every send).
                              const lineText = batchLines.map(q => `  ${q.sku_code || (q.freight_usd != null ? 'freight' : q.other_name ? `other: ${q.other_name}` : 'other items (lump)')} — ${fmtUSD(q.amount_usd)}${q.kits_qty != null ? ` (${fmtNum(q.kits_qty)} kits)` : ''}`).join('\n');
                              const sendText = (p.sends || []).map(s => `  ${s.wallet_name} — ${fmtUSD(s.amount_usd)}${s.method ? ` ${s.method}` : ''}`).join('\n');
                              if (!window.confirm(`Remove this vendor payment batch?\n\n${p.vendor_code} — ${fmtUSD(batchTotal)} on ${fmtDate(p.paid_on)}\n\nLines:\n${lineText}\n\nSends:\n${sendText}\n\nEvery line and send is preserved in the audit log for reconstruction.`)) return;
                              const res = await doDeleteBatch({ batch_id: p.batch_id, group_buy_id: groupBuyId, actor: userName }) as unknown[] | null;
                              const wrote = Array.isArray(res) ? res.length > 0 : !!res;
                              if (!wrote) { setPError('Batch not removed — it may belong to a different campaign or was already deleted.'); return; }
                              reloadBalances(); reloadPayments(); reloadProgress();
                            }}>
                            Remove batch
                          </Button>
                        </TableCell>
                      </TableRow>
                    )}
                    <TableRow>
                      <TableCell className={batched ? 'pl-6 text-muted-foreground' : ''}>{batched ? '↳' : fmtDate(p.paid_on)}</TableCell>
                      <TableCell className={batched ? 'text-muted-foreground' : 'font-medium'}>{p.vendor_code}</TableCell>
                      <TableCell className="text-right">{fmtUSD(p.amount_usd)}</TableCell>
                      <TableCell>{p.sku_code || (p.freight_usd != null ? 'freight' : p.other_name ? `other: ${p.other_name}` : batched ? 'other items (lump)' : '—')}</TableCell>
                      <TableCell className="text-right">
                        {p.kits_qty != null ? fmtNum(p.kits_qty) : '—'}
                        {/* only a line recorded with a list value is known
                            to be kit money alone: older rows and the stock-
                            plan / reallocation rows carry cost + freight in
                            the amount, so no per-kit price is derived there */}
                        {p.kits_qty != null && Number(p.kits_qty) > 0 && p.list_value_usd != null && (() => {
                          const perKit = Math.round(Number(p.amount_usd) / Number(p.kits_qty) * 100) / 100;
                          const diff = Math.round((Number(p.amount_usd) - Number(p.list_value_usd)) * 100) / 100;
                          return (
                            <span className={`block text-[10px] whitespace-nowrap ${diff !== 0 ? 'text-amber-300' : 'text-muted-foreground'}`}
                              title={`At list these kits were ${fmtUSD(p.list_value_usd)} when recorded`}>
                              @ {fmtUSD(perKit)}/kit{diff !== 0 ? ` · ${fmtUSD(Math.abs(diff))} ${diff < 0 ? 'under' : 'over'} list` : ''}
                            </span>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="text-right">{p.freight_usd != null ? fmtUSD(p.freight_usd) : '—'}</TableCell>
                      <TableCell className="text-muted-foreground">{batched ? 'see sends' : (p.wallet_name || '—')}</TableCell>
                      <TableCell>{batched ? '' : (p.method || '—')}</TableCell>
                      <TableCell className="text-muted-foreground">{batched ? '' : (p.note || '')}</TableCell>
                      <TableCell>
                        {!batched && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400"
                            onClick={async () => {
                              // Deleting a payment moves real balances — make the
                              // operator confirm exactly which one they're removing.
                              if (!window.confirm(`Remove this vendor payment?\n\n${p.vendor_code} — ${fmtUSD(p.amount_usd)} on ${fmtDate(p.paid_on)}${p.sku_code ? ` (${p.sku_code})` : ''}\n\nThe full payment is preserved in the audit log for reconstruction.`)) return;
                              const res = await doDeletePayment({ id: p.id, group_buy_id: groupBuyId, actor: userName }) as unknown[] | null;
                              const wrote = Array.isArray(res) ? res.length > 0 : !!res;
                              if (!wrote) { setPError('Payment not removed — it may belong to a different campaign or was already deleted.'); return; }
                              reloadBalances(); reloadPayments(); reloadProgress();
                            }}>
                            Remove
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  </React.Fragment>
                );
              })}
              {payments.length === 0 && (
                <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-6">No vendor payments yet.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
