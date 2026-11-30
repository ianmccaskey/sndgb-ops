import React, { useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listProducts from '@/actions/products/listProducts';
import listCampaignProductLinks from '@/actions/products/listCampaignProductLinks';
import saveProduct from '@/actions/products/saveProduct';
import setProductWeight from '@/actions/products/setProductWeight';
import setProductDigital from '@/actions/products/setProductDigital';
import listVendors from '@/actions/vendors/listVendors';
import listCampaignProducts from '@/actions/campaign/listCampaignProducts';
import upsertCampaignProduct from '@/actions/campaign/upsertCampaignProduct';
import markOrderedFromVendor from '@/actions/campaign/markOrderedFromVendor';
import listAdjustments from '@/actions/campaign/listAdjustments';
import addAdjustment from '@/actions/campaign/addAdjustment';
import addOtherAdjustment from '@/actions/campaign/addOtherAdjustment';
import deleteAdjustment from '@/actions/campaign/deleteAdjustment';
import markAdjustmentReceived from '@/actions/campaign/markAdjustmentReceived';
import updateOtherAdjustment from '@/actions/campaign/updateOtherAdjustment';
import reallocateAtCostAdjustment from '@/actions/campaign/reallocateAtCostAdjustment';
import listVendorProductProgress from '@/actions/vendors/listVendorProductProgress';
import listWallets from '@/actions/financials/listWallets';
import getPnl from '@/actions/financials/getPnl';
import { useApp } from '@/app/AppContext';
import { OrderingAppSync, CampaignProductLink } from '@/app/pages/products/OrderingAppSync';
import { rows, firstRow } from '@/lib/rows';
import { fmtUSD, fmtNum, fmtDate, fmtDateTime } from '@/lib/fmt';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Package, CheckCircle2, Pencil } from 'lucide-react';
import { Field } from '@/components/Field';

type Product = { id: number; external_id: string | null; sku_code: string; name: string; mass_label: string | null; unit_weight_oz: string | null; digital: boolean; active: boolean };
type Vendor = { id: number; code: string; active: boolean; in_house: boolean };
type CampaignProduct = {
  group_buy_product_id: number; sku_code: string; product_name: string; vendor_code: string;
  unit_cost_usd: string; margin_usd: string; gb_price_usd: string; target_moq: string;
  demand_qty: string; adjustment_qty: string; final_count: string; moq_met: boolean;
  testing_cost_usd: string; freight_usd: string; net_profit_per_unit_usd: string;
  total_product_profit_usd: string; owed_to_vendor_usd: string; expected_revenue_usd: string;
  ordered_from_vendor_at: string | null;
  /** in-house stock (1790105900): unit cost is our cost of goods, owed to no one */
  vendor_in_house: boolean;
  qty_cap: string | null;
  cost_tier_qty: string | null; cost_tier_price: string | null;
  direct_freight_usd: string; direct_box_kits: string; split_fee_usd: string;
};
type Adjustment = {
  id: number; group_buy_product_id: number | null; sku_code: string; qty: string; reason: string; created_by: string; created_at: string; beneficiary: string; value_usd: string;
  pricing: string; expected_usd: string | null; received_at: string | null; preordered: boolean;
  stock_plan_item_id: number | null; stock: boolean;
  // an OTHER item (1790102300): not a campaign product — typed name, unit
  // vendor cost and vendor; sku_code carries the name
  other_name: string | null; other_unit_cost_usd: string | null; vendor_id: number | null; vendor_code: string | null;
};
// product-picker sentinel for an item that is not a campaign product
const OTHER_ITEM = '__other';
type SplitParty = { party: string; pct: string };

export function ProductsPage() {
  const { groupBuyId, userName } = useApp();
  const enabled = groupBuyId != null;

  const [rawProducts, , , reloadProducts] = useLoadAction(listProducts, [], {});
  // ordering-app links are per campaign (1790101900): the catalog shows and
  // the sync matches the SELECTED campaign's — rows a campaign switch left
  // in flight are dropped
  const [rawLinks, , , reloadLinks] = useLoadAction(listCampaignProductLinks, [], { group_buy_id: groupBuyId }, { enabled });
  const links = rows<CampaignProductLink>(rawLinks).filter(l => Number(l.group_buy_id) === groupBuyId);
  const linkByProduct = new Map(links.map(l => [Number(l.product_id), l.external_id]));
  const [rawVendors] = useLoadAction(listVendors, [], {});
  const [rawCampaign, , , reloadCampaign] = useLoadAction(listCampaignProducts, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawAdj, , , reloadAdj] = useLoadAction(listAdjustments, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawPnl] = useLoadAction(getPnl, [], { group_buy_id: groupBuyId }, { enabled });
  const splitParties: SplitParty[] = (firstRow<{ splits: SplitParty[] | null }>(rawPnl)?.splits) || [];

  const products = rows<Product>(rawProducts);
  const vendors = rows<Vendor>(rawVendors);
  const campaign = rows<CampaignProduct>(rawCampaign);
  const adjustments = rows<Adjustment>(rawAdj);

  const [doSaveProduct] = useMutateAction(saveProduct);
  const [doSetWeight] = useMutateAction(setProductWeight);
  const [doSetDigital] = useMutateAction(setProductDigital);

  const toggleDigital = async (p: Product) => {
    if (!window.confirm(p.digital
      ? `${p.sku_code}: mark as a PHYSICAL product? It will re-enter fulfillment packing math (queues, session pool, shipping modal).`
      : `${p.sku_code}: mark as DIGITAL (e.g. a COA certificate)? It will be excluded from ALL fulfillment packing math — never packed, never blocks an order from reading fully shipped. Orders this completes will show a "not pushed" badge so their upstream status can be re-pushed.`)) return;
    try {
      const res = await doSetDigital({ product_id: p.id, digital: !p.digital, expected_digital: p.digital, actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setWMsg(!p.digital
          ? `${p.sku_code}: not changed — either the flag was flipped in another session, or a DRAFT box is currently being packed with this product (finish or delete that draft first; completed shipments never block a reclassification).`
          : `${p.sku_code}: not changed — either the flag was flipped in another session, or making it physical would REOPEN an order already pushed to the ordering app as shipped (no safe way to downgrade its upstream status yet — void/refund one of that order's shipments first, or keep the product digital).`);
      }
      reloadProducts();
    } catch (e: unknown) {
      setWMsg(e instanceof Error ? e.message : 'Failed to update digital flag');
    }
  };
  const [doUpsertCampaign] = useMutateAction(upsertCampaignProduct);
  const [doMarkOrdered] = useMutateAction(markOrderedFromVendor);
  const [doAddAdj] = useMutateAction(addAdjustment);
  const [doAddOther] = useMutateAction(addOtherAdjustment);
  const [doDelAdj] = useMutateAction(deleteAdjustment);
  const [doMarkReceived] = useMutateAction(markAdjustmentReceived);
  const [doUpdateOther] = useMutateAction(updateOtherAdjustment);
  const [doReallocate] = useMutateAction(reallocateAtCostAdjustment);
  const [rawProgress, , , reloadProgress] = useLoadAction(listVendorProductProgress, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawWallets] = useLoadAction(listWallets, [], {});
  const progress = rows<{ group_buy_product_id: number; sku_code: string; kits_demand: string; kits_paid: string }>(rawProgress);

  // kit demand vs vendor money, per product: demand is live (late upstream
  // edits move it) while kits_paid is history — a gap between them AFTER
  // the vendor order is placed is the signal that something changed since.
  // GATED so mid-buy installment payments never fire it (an always-amber
  // banner through every buy phase would train both admins to skim past
  // the real drift): the product counts as "ordering done" when it's
  // marked placed OR payments reach 90% of demand — the fallback matters
  // because in practice vendor orders get paid without the "Mark placed"
  // button ever being pressed (every MB5 product: paid in full, placed
  // never stamped). Whole-kit basis (kits_demand = ordered_kits).
  const paidDriftFor = (gbpId: number, placedAt: string | null) => {
    const p = progress.find(x => Number(x.group_buy_product_id) === Number(gbpId));
    if (!p || !(Number(p.kits_paid) > 0)) return null;
    const demand = Number(p.kits_demand);
    const paid = Number(p.kits_paid);
    if (!placedAt && paid < 0.9 * demand) return null; // still buying
    const delta = Math.round((demand - paid) * 100) / 100;
    return Math.abs(delta) >= 0.01 ? { demand, paid, delta } : null;
  };
  const paidDrifts = campaign
    .map(c => {
      const d = paidDriftFor(c.group_buy_product_id, c.ordered_from_vendor_at);
      return d && d.delta > 0 ? { gbpId: c.group_buy_product_id, sku: c.sku_code, ...d } : null;
    })
    .filter((d): d is NonNullable<typeof d> => d != null)
    .sort((a, b) => b.delta - a.delta);
  const walletsList = rows<{ id: number; name: string; active: boolean }>(rawWallets);

  // add-to-campaign form
  const [cProduct, setCProduct] = useState('');
  const [cVendor, setCVendor] = useState('');
  const [cCost, setCCost] = useState('');
  const [cPrice, setCPrice] = useState('');
  const [cMoq, setCMoq] = useState('');
  const [cTesting, setCTesting] = useState('225');
  const [cFreight, setCFreight] = useState('0');
  const [cDirectFreight, setCDirectFreight] = useState('0'); // $ per box, direct-ship lines only
  const [cDirectBox, setCDirectBox] = useState('30'); // kits per box
  const [cSplitFee, setCSplitFee] = useState('0'); // $ per split (half) kit line
  const [cCap, setCCap] = useState(''); // optional max available; '' = uncapped
  const [cTierPrice, setCTierPrice] = useState(''); // optional tiered cost: $ per N units
  const [cTierQty, setCTierQty] = useState('');
  const [cEditing, setCEditing] = useState<number | null>(null); // group_buy_product_id being edited
  const [cError, setCError] = useState('');

  // new product form
  const [npSku, setNpSku] = useState('');
  const [npName, setNpName] = useState('');
  const [npMass, setNpMass] = useState('');
  const [npWeight, setNpWeight] = useState('');
  const [npError, setNpError] = useState('');

  // inline weight edit on the catalog table (one row at a time). wExpected
  // is the value the editor OPENED with — the action CASes on it so a stale
  // save refuses instead of clobbering the other admin's newer edit.
  const [wEditing, setWEditing] = useState<number | null>(null);
  const [wValue, setWValue] = useState('');
  const [wExpected, setWExpected] = useState('');
  const [wMsg, setWMsg] = useState('');

  const saveWeight = async (p: Product) => {
    const v = wValue.trim();
    if (v !== '' && !/^\d+(?:\.\d{1,2})?$/.test(v)) {
      setWMsg('Weight must be a positive number in oz (max 2 decimals), or blank to clear.');
      return;
    }
    try {
      const res = await doSetWeight({ product_id: p.id, unit_weight_oz: v, expected_weight: wExpected, actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setWMsg(`${p.sku_code}: not saved — the weight changed in another session. Reloading; re-check and retry.`);
        setWEditing(null);
        reloadProducts();
        return;
      }
      setWEditing(null); setWMsg('');
      reloadProducts();
    } catch (e: unknown) {
      setWMsg(e instanceof Error ? e.message : 'Failed to save weight');
    }
  };

  // removing a PRE-ORDERED at-cost row: the kits are already bought, so the
  // operator chooses — delete only, or reallocate the kits to the group buy
  const [removing, setRemoving] = useState<Adjustment | null>(null);
  const [rDate, setRDate] = useState('');
  const [rWallet, setRWallet] = useState('');
  const [rMethod, setRMethod] = useState('USDC');
  const [rRef, setRRef] = useState('');
  const [rMsg, setRMsg] = useState('');
  const [rSaving, setRSaving] = useState(false);

  // adjustment form
  const [aProduct, setAProduct] = useState('');
  const [aQty, setAQty] = useState('');
  const [aReason, setAReason] = useState('');
  const [aFor, setAFor] = useState('both');
  const [aPricing, setAPricing] = useState('gb'); // 'gb' | 'cost' | 'cost_pre' (at-cost; _pre = vendor order already placed)
  const [aError, setAError] = useState('');
  // "Other" item (Ian, 2026-10-26): not a campaign product — a typed name,
  // the vendor it comes from and its unit vendor cost; always at cost
  const aIsOther = aProduct === OTHER_ITEM;
  const [aOtherName, setAOtherName] = useState('');
  const [aOtherCost, setAOtherCost] = useState('');
  const [aOtherVendor, setAOtherVendor] = useState('');
  // an Other item being corrected in place (name, qty, unit cost) after
  // the vendor changed its price or count
  const [oEdit, setOEdit] = useState<{ id: number; name: string; qty: string; cost: string; note: string } | null>(null);
  const [oSaving, setOSaving] = useState(false);
  // only vendors with a product line in THIS campaign can carry an Other
  // item (the vendor balance row the cost lands on is keyed by those lines)
  const campaignVendorCodes = new Set(campaign.map(c => c.vendor_code));
  // in-house stock is never bought, so it carries no Other item (1790105900)
  const campaignVendors = vendors.filter(v => v.active && !v.in_house && campaignVendorCodes.has(v.code));
  const cVendorInHouse = vendors.find(v => String(v.id) === cVendor)?.in_house === true;

  const saveCampaignProduct = async () => {
    const price = Number(cPrice);
    const tierQtyFilled = cTierQty.trim() !== '';
    const tierPriceFilled = cTierPrice.trim() !== '';
    if (tierQtyFilled !== tierPriceFilled) {
      setCError('Cost tier needs BOTH the tier price and the "per N units" — fill both, or clear both.');
      return;
    }
    const tiered = tierQtyFilled && tierPriceFilled && Number(cTierQty) > 0 && Number(cTierPrice) >= 0;
    if ((tierQtyFilled || tierPriceFilled) && !tiered) {
      setCError('Cost tier values are invalid — price ≥ 0 and units > 0.');
      return;
    }
    const cost = Number(cCost);
    if (!cProduct || !cVendor || !(price >= 0) || !(Number(cMoq) >= 0)) {
      setCError('Product, vendor, GB price, and MOQ are required.');
      return;
    }
    // DB stores margin (GB price = unit_cost + margin, generated). For a flat
    // line derive margin from the entered price; for a tiered line the real
    // cost lives in cost_tier_*, so unit_cost is 0 and margin carries the price.
    let unitCost: number, margin: number;
    if (tiered) {
      unitCost = 0;
      margin = price;
    } else {
      if (cCost.trim() === '' || !(cost >= 0)) { setCError('Enter a unit cost, or a cost tier ($ per N units).'); return; }
      unitCost = cost;
      margin = +(price - cost).toFixed(2);
      if (margin < 0) { setCError(`GB price ($${price}) can't be below your unit cost ($${cost}).`); return; }
    }
    setCError('');
    try {
      const res = await doUpsertCampaign({
        group_buy_id: groupBuyId, product_id: Number(cProduct), vendor_id: Number(cVendor),
        unit_cost_usd: unitCost, margin_usd: margin, target_moq: Number(cMoq),
        testing_cost_usd: Number(cTesting || 0), freight_usd: Number(cFreight || 0),
        direct_freight_usd: cDirectFreight.trim(), direct_box_kits: cDirectBox.trim(),
        split_fee_usd: cSplitFee.trim(),
        qty_cap: cCap.trim(),
        cost_tier_qty: tiered ? cTierQty.trim() : '',
        cost_tier_price: tiered ? cTierPrice.trim() : '',
      }) as unknown[] | null;
      // Zero rows = the vendor-change guard refused (kit payments are already
      // attributed to this product under its current vendor).
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) {
        setCError('Not saved — either the vendor cannot change (vendor payments are attributed to this product; remove/reassign them on the Vendors page first), or you are adding a cost tier to a product that has at-cost adjustments or stock-plan lines (their math assumes flat cost; remove those first).');
        return;
      }
      resetCampaignForm();
      reloadCampaign();
    } catch (e: unknown) {
      setCError(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  const resetCampaignForm = () => {
    setCEditing(null);
    setCProduct(''); setCVendor(''); setCCost(''); setCPrice(''); setCMoq('');
    setCTesting('225'); setCFreight('0'); setCDirectFreight('0'); setCDirectBox('30'); setCSplitFee('0');
    setCCap(''); setCTierPrice(''); setCTierQty('');
    setCError('');
  };

  // Load an existing campaign line into the form for editing. product_id and
  // vendor_id aren't in the profit view, so resolve them from the loaded lists.
  const editCampaignProduct = (c: CampaignProduct) => {
    const prod = products.find(p => p.sku_code === c.sku_code);
    const vend = vendors.find(v => v.code === c.vendor_code);
    setCEditing(c.group_buy_product_id);
    setCProduct(prod ? String(prod.id) : '');
    setCVendor(vend ? String(vend.id) : '');
    // A tiered row stores unit_cost 0 as a placeholder (real cost is the tier).
    // Don't prefill that 0 — if the editor clears the tier to go flat, the empty
    // box forces a real unit cost instead of silently saving $0.
    setCCost(c.cost_tier_price != null ? '' : String(Number(c.unit_cost_usd)));
    setCPrice(String(Number(c.gb_price_usd)));
    setCMoq(String(Number(c.target_moq)));
    setCTesting(String(Number(c.testing_cost_usd)));
    setCFreight(String(Number(c.freight_usd)));
    setCDirectFreight(String(Number(c.direct_freight_usd)));
    setCDirectBox(String(Number(c.direct_box_kits)));
    setCSplitFee(String(Number(c.split_fee_usd)));
    setCCap(c.qty_cap == null ? '' : String(Number(c.qty_cap)));
    setCTierQty(c.cost_tier_qty == null ? '' : String(Number(c.cost_tier_qty)));
    setCTierPrice(c.cost_tier_price == null ? '' : String(Number(c.cost_tier_price)));
    setCError('');
  };

  const addProduct = async () => {
    if (!npSku.trim() || !npName.trim()) { setNpError('SKU and name required.'); return; }
    if (npWeight.trim() !== '' && !/^\d+(?:\.\d{1,2})?$/.test(npWeight.trim())) {
      setNpError('Weight must be a positive number in oz (max 2 decimals), or blank.');
      return;
    }
    setNpError('');
    try {
      const res = await doSaveProduct({ sku_code: npSku.trim(), name: npName.trim(), mass_label: npMass.trim(), external_id: '', unit_weight_oz: npWeight.trim(), active: true }) as { inserted?: boolean }[] | null;
      // zero rows = the server-side weight-format guard refused the insert —
      // keep the form so nothing is silently dropped
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setNpError('Not added — the weight was refused server-side (positive oz, max 2 decimals, or blank). The form is unchanged.');
        return;
      }
      // an existing SKU is a conflict-UPDATE: name/mass applied, but weight
      // deliberately did not (curated weights only change via the inline
      // editor) — say so instead of implying the typed weight was saved.
      // Mutate results can be an array of rows or a singleton object —
      // normalize before reading inserted (same caveat as ImportPage).
      const row = Array.isArray(res) ? res[0] : res;
      const wasInsert = !!row && row.inserted === true;
      if (!wasInsert && npWeight.trim() !== '') {
        setNpError(`${npSku.trim()} already existed — its name/mass were updated, but the weight was NOT changed. Edit the weight in the table above (audited).`);
      }
      setNpSku(''); setNpName(''); setNpMass(''); setNpWeight('');
      reloadProducts();
    } catch (e: unknown) {
      setNpError(e instanceof Error ? e.message : 'Failed to add product');
    }
  };

  // at-cost preview: what the outside customer owes (cost + freight per kit)
  const aIsCost = aIsOther || aPricing === 'cost' || aPricing === 'cost_pre';
  const aCostProduct = campaign.find(c => String(c.group_buy_product_id) === aProduct);
  const aOtherCostOk = /^\d+(?:\.\d{1,2})?$/.test(aOtherCost.trim()) && Number(aOtherCost) > 0;
  const aExpectedUsd = aIsOther
    ? (aOtherCostOk && /^\d+$/.test(aQty.trim()) && Number(aQty) > 0 ? Math.round(Number(aQty) * Number(aOtherCost) * 100) / 100 : null)
    : aIsCost && aCostProduct && Number(aQty) > 0
      ? Math.round(Number(aQty) * (Number(aCostProduct.unit_cost_usd) + Number(aCostProduct.freight_usd)) * 100) / 100
      : null;

  // "Other" item: typed name, vendor and unit cost instead of a campaign
  // product; assigned like any at-cost row (outside customer receivable /
  // group stock from net profit / personal from that party's payout). The
  // vendor is owed qty × cost; nothing joins demand, MOQ, kits or freight.
  const addOther = async (asStock: boolean) => {
    const qty = Number(aQty);
    const forStock = asStock || aFor === 'both_stock';
    if (!aOtherName.trim() || !aOtherVendor || !aOtherCostOk || !(qty > 0)) {
      setAError('An Other item needs a name, a vendor, a unit vendor cost (max 2 decimals) and a positive qty.');
      return;
    }
    if (!/^\d+$/.test(aQty.trim())) { setAError('Other items are bought in whole units.'); return; }
    if (!forStock && !aReason.trim()) { setAError('Reason is required — it is optional only for group stock / P² Stock.'); return; }
    setAError('');
    try {
      const res = await doAddOther({
        group_buy_id: groupBuyId, vendor_id: aOtherVendor, other_name: aOtherName.trim(), unit_cost_usd: aOtherCost.trim(),
        qty: aQty.trim(), beneficiary: forStock ? 'both' : aFor, stock: forStock ? 'true' : '',
        reason: aReason.trim(), created_by: userName,
      });
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) throw new Error('Other item refused: the vendor must be active with a product line in this campaign, cost and qty positive, and a person must be one of this campaign\'s split parties.');
      setAQty(''); setAReason(''); setAOtherName(''); setAOtherCost(''); setAFor('both');
      reloadAdj(); reloadCampaign();
    } catch (e: unknown) {
      setAError(e instanceof Error ? e.message : 'Failed to add the Other item');
    }
  };

  const deleteAdjOnly = async (a: Adjustment) => {
    const res = await doDelAdj({ id: a.id, group_buy_id: groupBuyId, actor: userName }) as unknown[] | null;
    if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
      setAError('Not removed — an at-cost row is locked once its payment is received or its product is vendor-committed (marked ordered / has vendor payments): the kits may already be bought. An Other item with a vendor payment attributed to it is locked too: remove that payment batch on the Vendors page first.');
      return false;
    }
    setAError('');
    reloadAdj(); reloadCampaign(); reloadProgress();
    return true;
  };

  // the vendor changed an Other item's price or count (Ian, 2026-10-28: R10
  // listed at $40/kit, charged at $30): correct the row in place —
  // expected_usd re-snapshots as qty × cost and flows where it already
  // does (vendor Other items owed, the party's payout deduction / net
  // profit / the receivable). The server refuses a received sale and a
  // cost below what the vendor was already paid for the item.
  const saveOtherEdit = async () => {
    if (!oEdit) return;
    const cost = oEdit.cost.trim(), qty = oEdit.qty.trim();
    if (!oEdit.name.trim()) { setAError('The item needs a name.'); return; }
    if (!/^\d+(?:\.\d{1,2})?$/.test(cost) || !(Number(cost) > 0)) { setAError('Unit cost must be a positive $ amount with at most 2 decimals.'); return; }
    if (!/^\d+$/.test(qty) || !(Number(qty) > 0)) { setAError('Other items are bought in whole units.'); return; }
    setOSaving(true);
    try {
      const res = await doUpdateOther({
        id: oEdit.id, group_buy_id: groupBuyId, other_name: oEdit.name.trim(), unit_cost_usd: cost, qty,
        note: oEdit.note.trim(), actor: userName,
      }) as { id: number | string | null; refused: string | null }[] | null;
      const row = Array.isArray(res) ? res[0] : null;
      if (!row || row.id == null) { setAError('Not changed — ' + (row?.refused || 'the server refused the edit.')); return; }
      setAError(''); setOEdit(null);
      reloadAdj(); reloadCampaign();
    } catch (e: unknown) {
      setAError(e instanceof Error ? e.message : 'Failed to update the Other item');
    } finally {
      setOSaving(false);
    }
  };

  const reallocateToGb = async () => {
    if (!removing) return;
    if (!rDate) { setRMsg('Date is required (when the vendor order was paid).'); return; }
    if (!rWallet) { setRMsg('Pick the wallet the vendor order was paid from.'); return; }
    const kits = Number(removing.qty);
    const prog = progress.find(p => Number(p.group_buy_product_id) === Number(removing.group_buy_product_id));
    const kitsOwed = prog ? Math.round((Number(prog.kits_demand) - Number(prog.kits_paid)) * 100) / 100 : 0;
    const over = kits > kitsOwed;
    if (over && !window.confirm(
      `${removing.sku_code}: allocating ${fmtNum(kits)} kits but only ${fmtNum(Math.max(kitsOwed, 0))} are still owed by demand — the rest records as a deliberate over-buy.\n\nAllocate anyway?`)) {
      return;
    }
    setRSaving(true); setRMsg('');
    try {
      // ONE atomic action: the adjustment (receivable) is deleted only
      // together with the kit-attributed vendor payment that allocates the
      // already-bought kits against the campaign's vendor total
      const res = await doReallocate({
        adjustment_id: removing.id, group_buy_id: groupBuyId, paid_on: rDate,
        wallet_id: rWallet, method: rMethod, receipt_ref: rRef.trim(),
        allow_over: over ? 'true' : '', confirmed_owed: over ? String(Math.max(kitsOwed, 0)) : '',
        actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setRMsg('Not allocated — the row may already be removed/received, the wallet invalid, or owed changed while confirming. Refresh and retry.');
        return;
      }
      setRemoving(null);
      reloadAdj(); reloadCampaign(); reloadProgress();
    } catch (e: unknown) {
      setRMsg(e instanceof Error ? e.message : 'Failed to allocate');
    } finally {
      setRSaving(false);
    }
  };

  const addAdj = async () => {
    if (aIsOther) return addOther(false);
    const qty = Number(aQty);
    if (!aProduct || !qty || !aReason.trim()) {
      setAError('Product, non-zero qty, and reason are all required — adjustments are audited.');
      return;
    }
    // Same scale rule as order items (NUMERIC(10,2)): validate on the typed
    // string, not float math, so 1.15 stays valid and 0.333 is refused.
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(aQty.trim())) {
      setAError('Qty must have at most 2 decimal places (split kits use 0.5).');
      return;
    }
    if (aIsCost) {
      if (!(qty > 0) || qty % 1 !== 0) { setAError('An at-cost sale needs a positive WHOLE-kit qty (fractional kits would break the P&L-neutral math).'); return; }
      if (aCostProduct?.cost_tier_price != null) {
        setAError('At-cost sales are not supported on tiered-cost products — their incremental vendor cost is not qty × unit cost.');
        return;
      }
    }
    setAError('');
    try {
      // The action refuses (returns no row) instead of letting Postgres
      // round an over-precision qty — surface that as an error, not success.
      const res = await doAddAdj({
        group_buy_product_id: Number(aProduct), group_buy_id: groupBuyId, qty, reason: aReason.trim(), created_by: userName,
        // 'both_stock' is a UI-only sentinel: GROUP STOCK = beneficiary
        // 'both' + the stock flag (net-profit deduction, no receivable)
        beneficiary: aFor === 'both_stock' ? 'both' : aFor, pricing: aIsCost ? 'cost' : 'gb',
        preordered: aPricing === 'cost_pre' ? 'true' : '',
        stock: aFor === 'both_stock' ? 'true' : '',
      });
      // Mutate results can be an array of rows or a singleton object — treat
      // only an empty/absent result as refused (same handling as ImportPage).
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) throw new Error('Adjustment refused: check qty (non-zero, max 2 decimals; positive and non-tiered product for at-cost).');
      setAQty(''); setAReason(''); setAFor('both'); setAPricing('gb');
      reloadAdj(); reloadCampaign();
    } catch (e: unknown) {
      setAError(e instanceof Error ? e.message : 'Failed to add adjustment');
    }
  };

  // "P² Stock" (Ian, 2026-10-25): one click records GROUP STOCK — at vendor
  // cost + freight, for both partners, stock flag on — from just the
  // product and qty. The Pricing / For selects are ignored, the reason is
  // optional (the row records 'P² stock' when blank), and "Max available"
  // never applies: that cap flags sold-out CUSTOMER demand, not stock buys.
  const addP2Stock = async () => {
    if (aIsOther) return addOther(true);
    const qty = Number(aQty);
    if (!aProduct || !(qty > 0)) {
      setAError('P² Stock needs a campaign product and a positive qty.');
      return;
    }
    if (!/^\d+$/.test(aQty.trim())) {
      setAError('P² Stock is bought in WHOLE kits (fractional kits would break the P&L-neutral math).');
      return;
    }
    if (aCostProduct?.cost_tier_price != null) {
      setAError('P² Stock is not supported on tiered-cost products — their incremental vendor cost is not qty × unit cost.');
      return;
    }
    setAError('');
    try {
      const res = await doAddAdj({
        group_buy_product_id: Number(aProduct), group_buy_id: groupBuyId, qty, reason: aReason.trim(), created_by: userName,
        beneficiary: 'both', pricing: 'cost', preordered: '', stock: 'true',
      });
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) throw new Error('P² Stock refused: the product must be an active, flat-cost line of this campaign and the qty a positive whole number.');
      setAQty(''); setAReason('');
      reloadAdj(); reloadCampaign();
    } catch (e: unknown) {
      setAError(e instanceof Error ? e.message : 'Failed to add P² Stock');
    }
  };

  // what P² Stock would cost for the typed line, whatever the Pricing select says
  const p2StockUsd = aIsOther
    ? aExpectedUsd
    : aCostProduct && /^\d+$/.test(aQty.trim()) && Number(aQty) > 0
      ? Math.round(Number(aQty) * (Number(aCostProduct.unit_cost_usd) + Number(aCostProduct.freight_usd)) * 100) / 100
      : null;

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <Package className="h-6 w-6 text-cyan-300" /> Products
        </h1>
        <p className="text-sm text-muted-foreground mt-1">One quantity basis everywhere: demand + adjustments = final count.</p>
      </div>

      <Tabs defaultValue="campaign">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="campaign">Campaign products</TabsTrigger>
          <TabsTrigger value="adjustments">Admin adjustments</TabsTrigger>
          <TabsTrigger value="catalog">Product catalog</TabsTrigger>
          <TabsTrigger value="sync">Ordering app</TabsTrigger>
        </TabsList>

        <TabsContent value="campaign" className="mt-4 space-y-4">
          {/* late-upstream-edit tripwire (the MB5-276 lesson): a customer can
              add items to an order AFTER vendor payments were recorded, and
              the change hides until the next pull. Whenever a product with
              vendor money on it has demand PAST what's paid, say so loudly —
              never let the gap wait to be discovered at packing time. */}
          {paidDrifts.length > 0 && (
            <div role="status" className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm text-amber-200">
              <p className="font-medium">Demand moved after the vendor order was placed:</p>
              <ul className="mt-0.5 space-y-0.5">
                {paidDrifts.map(d => (
                  <li key={d.gbpId}>
                    <span className="font-semibold">{d.sku}</span> +{fmtNum(d.delta)} kit{d.delta === 1 ? '' : 's'} ({fmtNum(d.demand)} demand vs {fmtNum(d.paid)} paid)
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-amber-200/80">
                Late upstream edits can add kits after you've paid the vendor — check whether the orders behind the growth are actually PAID (Orders page → search the SKU) before topping up.
              </p>
            </div>
          )}
          <div className="border rounded-lg overflow-x-auto">
            <Table className="min-w-[1100px]">
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Margin</TableHead>
                  <TableHead className="text-right">GB Price</TableHead>
                  <TableHead className="text-right">MOQ</TableHead>
                  <TableHead className="text-right">Demand</TableHead>
                  <TableHead className="text-right">Final</TableHead>
                  <TableHead className="text-right">Owed vendor</TableHead>
                  <TableHead className="text-right">Profit</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                  <TableHead>Vendor order</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaign.map(c => (
                  <TableRow key={c.group_buy_product_id}>
                    <TableCell className="font-medium">{c.sku_code}</TableCell>
                    <TableCell>
                      {c.vendor_code}
                      {c.vendor_in_house && <span className="block text-[10px] text-muted-foreground" title="Stock we already own: the cost is our cost of goods, owed to no one">in-house</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      {c.cost_tier_price != null
                        ? <span title="Tiered cost">{fmtUSD(c.cost_tier_price)}<span className="text-muted-foreground">/{fmtNum(c.cost_tier_qty)}</span></span>
                        : fmtUSD(c.unit_cost_usd)}
                    </TableCell>
                    <TableCell className="text-right">{c.cost_tier_price != null ? <span className="text-muted-foreground">—</span> : fmtUSD(c.margin_usd)}</TableCell>
                    <TableCell className="text-right font-medium">{fmtUSD(c.gb_price_usd)}</TableCell>
                    <TableCell className="text-right">{fmtNum(c.target_moq)}</TableCell>
                    <TableCell className={`text-right ${c.moq_met ? 'text-emerald-300 font-medium' : ''}`}>{fmtNum(c.demand_qty)}</TableCell>
                    <TableCell className="text-right font-medium">
                      {fmtNum(c.final_count)}
                      {Number(c.adjustment_qty) !== 0 && (
                        <span className="block text-[10px] text-muted-foreground font-normal" title="Admin adjustments included in the final count">
                          {Number(c.adjustment_qty) > 0 ? '+' : ''}{fmtNum(c.adjustment_qty)} adj
                        </span>
                      )}
                      {(() => {
                        const d = paidDriftFor(c.group_buy_product_id, c.ordered_from_vendor_at);
                        if (d == null) return null;
                        return d.delta > 0 ? (
                          <span className="block text-[10px] text-amber-300 font-semibold" title="Kit demand grew past the vendor payments after the order was placed — a late upstream edit may have added items after you paid">
                            +{fmtNum(d.delta)} since paid
                          </span>
                        ) : (
                          <span className="block text-[10px] text-muted-foreground font-normal" title="Vendor payments exceed current demand — usually a cancellation or removed line after payment; the extra kits become surplus stock">
                            paid {fmtNum(d.paid)} / need {fmtNum(d.demand)}
                          </span>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="text-right">{c.vendor_in_house ? <span className="text-muted-foreground" title="In-house stock: nothing is owed">—</span> : fmtUSD(c.owed_to_vendor_usd, { cents: false })}</TableCell>
                    <TableCell className="text-right text-emerald-300">{fmtUSD(c.total_product_profit_usd, { cents: false })}</TableCell>
                    <TableCell className="text-right text-xs">
                      {c.qty_cap == null
                        ? <span className="text-muted-foreground">—</span>
                        : Number(c.demand_qty) >= Number(c.qty_cap)
                          ? <span className="text-rose-400 font-medium">SOLD OUT ({fmtNum(c.demand_qty)}/{fmtNum(c.qty_cap)})</span>
                          : <span>{fmtNum(c.demand_qty)}/{fmtNum(c.qty_cap)}</span>}
                    </TableCell>
                    <TableCell>
                      {c.vendor_in_house ? (
                        <span className="text-xs text-muted-foreground" title="In-house stock: nothing to order">on hand</span>
                      ) : c.ordered_from_vendor_at ? (
                        <button
                          className="text-xs text-emerald-300 flex items-center gap-1"
                          title={fmtDateTime(c.ordered_from_vendor_at)}
                          onClick={() => doMarkOrdered({ group_buy_product_id: c.group_buy_product_id, ordered: false }).then(reloadCampaign)}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> placed
                        </button>
                      ) : (
                        <Button
                          size="sm" variant="outline" className="h-7 text-xs"
                          onClick={() => doMarkOrdered({ group_buy_product_id: c.group_buy_product_id, ordered: true }).then(reloadCampaign)}
                        >
                          Mark placed
                        </Button>
                      )}
                    </TableCell>
                    <TableCell>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => editCampaignProduct(c)}>Edit</Button>
                    </TableCell>
                  </TableRow>
                ))}
                {campaign.length === 0 && (
                  <TableRow><TableCell colSpan={13} className="text-center text-muted-foreground py-6">No products in this campaign yet — add one below.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <Card className="max-w-3xl">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                {cEditing ? 'Edit campaign product' : 'Add / update campaign product'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {/* every field carries a PERSISTENT label — the old form was
                  placeholder-as-label across 12 fields, so any filled form
                  became a memory test (Ian 2026-09-12); the three title=
                  tooltips are now visible captions (invisible on touch) */}
              <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Product</p>
                  <Select value={cProduct} onValueChange={setCProduct} disabled={cEditing != null}>
                    <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                    <SelectContent>
                      {products.filter(p => p.active).map(p => <SelectItem key={p.id} value={String(p.id)}>{p.sku_code}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Vendor</p>
                  <Select value={cVendor} onValueChange={setCVendor}>
                    <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                    <SelectContent>
                      {vendors.filter(v => v.active).map(v => <SelectItem key={v.id} value={String(v.id)}>{v.in_house ? `${v.code} · in-house` : v.code}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{cVendorInHouse ? "Cost of goods $ · ours" : "Unit cost $"}</p>
                  <Input inputMode="decimal" value={cCost} onChange={e => setCCost(e.target.value)} disabled={cTierQty.trim() !== '' && cTierPrice.trim() !== ''} className="h-9 w-full" />
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">GB price $ · to customer</p>
                  <Input inputMode="decimal" value={cPrice} onChange={e => setCPrice(e.target.value)} className="h-9 w-full" />
                </div>
              </div>
              {cVendorInHouse && (
                <p className="text-xs text-muted-foreground">In-house stock: this cost counts against the line's profit only. Nothing is owed or paid to anyone, and the line never shows on the Vendors page.</p>
              )}
              {cTierQty.trim() !== '' && cTierPrice.trim() !== '' && Number(cTierQty) > 0
                ? <p className="text-xs text-muted-foreground">Tiered vendor cost: ${Number(cTierPrice).toFixed(2)} per {cTierQty} units (unit cost ignored). GB price ${cPrice || '0'} to customer.</p>
                : (cCost !== '' && cPrice !== '' && Number(cPrice) >= Number(cCost) && (
                    <p className="text-xs text-muted-foreground">Margin per unit: ${(Number(cPrice) - Number(cCost)).toFixed(2)}</p>
                  ))}

              <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Target MOQ</p>
                  <Input inputMode="numeric" value={cMoq} onChange={e => setCMoq(e.target.value)} className="h-9 w-full" />
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Max available</p>
                  <Input inputMode="numeric" placeholder="no cap" value={cCap} onChange={e => setCCap(e.target.value)} className="h-9 w-full" />
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Testing $</p>
                  <Input inputMode="decimal" value={cTesting} onChange={e => setCTesting(e.target.value)} className="h-9 w-full" />
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Freight $ / kit</p>
                  <Input inputMode="decimal" value={cFreight} onChange={e => setCFreight(e.target.value)} className="h-9 w-full" />
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Cost tier · stepped vendor pricing (optional)</p>
                <div className="flex items-center gap-2">
                  <Input inputMode="decimal" placeholder="tier $" value={cTierPrice} onChange={e => setCTierPrice(e.target.value)} className="h-9 w-28" />
                  <span className="text-xs text-muted-foreground">per</span>
                  <Input inputMode="numeric" placeholder="N units" value={cTierQty} onChange={e => setCTierQty(e.target.value)} className="h-9 w-24" />
                  <span className="text-[10px] text-muted-foreground">fill both and unit cost is ignored (e.g. $50 per 4)</span>
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Direct ship · vendor → customer</p>
                <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
                  <div className="space-y-0.5">
                    <Input inputMode="decimal" value={cDirectFreight} onChange={e => setCDirectFreight(e.target.value)} className="h-9 w-full" />
                    <p className="text-[10px] text-muted-foreground">freight $ / box — vendor's charge to ship a direct line (0 = none)</p>
                  </div>
                  <div className="space-y-0.5">
                    <Input inputMode="numeric" value={cDirectBox} onChange={e => setCDirectBox(e.target.value)} className="h-9 w-full" />
                    <p className="text-[10px] text-muted-foreground">box size, kits — a 40-kit line with 30/box needs 2 boxes</p>
                  </div>
                  <div className="space-y-0.5">
                    <Input inputMode="decimal" value={cSplitFee} onChange={e => setCSplitFee(e.target.value)} className="h-9 w-full" />
                    <p className="text-[10px] text-muted-foreground">split fee $ — charged for a half kit (0 = halves not offered)</p>
                  </div>
                </div>
              </div>

              <p className="text-xs text-muted-foreground">Max available caps a limited item (e.g. a COA product at 25) — the Available column flags SOLD OUT at that demand.</p>
              {cError && <p className="text-sm text-rose-400">{cError}</p>}
              <div className="flex gap-2">
                <Button size="sm" onClick={saveCampaignProduct}>{cEditing ? 'Save changes' : 'Save'}</Button>
                {cEditing && <Button size="sm" variant="ghost" onClick={resetCampaignForm}>Cancel</Button>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="adjustments" className="mt-4 space-y-4">
          <Card className="max-w-3xl">
            <CardHeader className="pb-2"><CardTitle className="text-base">Add admin adjustment (organizer units on top of demand)</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <div className="grid gap-2 grid-cols-2 sm:grid-cols-4">
                <Field label="Campaign product">
                  <Select value={aProduct} onValueChange={v => {
                    setAProduct(v);
                    // an Other item is always at cost; preselect its vendor
                    // when the campaign has exactly one
                    if (v === OTHER_ITEM) {
                      if (aPricing === 'cost_pre') setAPricing('cost');
                      if (!aOtherVendor && campaignVendors.length === 1) setAOtherVendor(String(campaignVendors[0].id));
                    }
                  }}>
                    <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                    <SelectContent>
                      {campaign.map(c => <SelectItem key={c.group_buy_product_id} value={String(c.group_buy_product_id)}>{c.sku_code}</SelectItem>)}
                      <SelectItem value={OTHER_ITEM}>Other (not in this campaign)</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Qty" hint={aIsOther ? 'whole units' : '+ adds, − removes'}>
                  <Input inputMode="numeric" value={aQty} onChange={e => setAQty(e.target.value)} className="h-9" />
                </Field>
                {aIsOther ? (
                  <>
                    <Field label="Item name" className="col-span-2">
                      <Input placeholder="e.g. 'BAC water 30ml'" value={aOtherName} onChange={e => setAOtherName(e.target.value)} className="h-9" />
                    </Field>
                    <Field label="Vendor" hint="a vendor of this campaign">
                      <Select value={aOtherVendor} onValueChange={setAOtherVendor}>
                        <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                        <SelectContent>
                          {campaignVendors.map(v => <SelectItem key={v.id} value={String(v.id)}>{v.code}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Vendor cost $ / unit" hint="landed cost, no freight added">
                      <Input inputMode="decimal" value={aOtherCost} onChange={e => setAOtherCost(e.target.value)} className="h-9" />
                    </Field>
                  </>
                ) : (
                <Field label="Pricing">
                  <Select value={aPricing} onValueChange={v => {
                    setAPricing(v);
                    // "group stock" only exists for plain at-cost rows —
                    // don't leave the For select on a vanished option
                    if (v !== 'cost' && aFor === 'both_stock') setAFor('both');
                  }}>
                    <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gb">At GB price</SelectItem>
                      <SelectItem value="cost">At vendor cost + freight</SelectItem>
                      <SelectItem value="cost_pre">At cost + freight — already ordered</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                )}
                <Field label="For" hint="whose profit pays">
                  <Select value={aFor} onValueChange={setAFor}>
                    <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="both">{aIsCost ? 'Outside customer' : 'Both'}</SelectItem>
                      {(aPricing === 'cost' || aIsOther) && <SelectItem value="both_stock">Both (group stock)</SelectItem>}
                      {splitParties.map(p => <SelectItem key={p.party} value={p.party}>{aIsCost ? `${p.party} (personal)` : p.party}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={aIsCost ? 'Reason / customer · audited' : 'Reason · audited'} hint="optional for P² Stock" className="col-span-2 sm:col-span-3">
                  <Input placeholder={aIsCost ? '' : "e.g. 'P&P personal x100'"} value={aReason} onChange={e => setAReason(e.target.value)} className="h-9" />
                </Field>
                <div className="flex gap-2 self-end">
                  <Button size="sm" className="h-9" onClick={addAdj}>Add</Button>
                  <Button size="sm" variant="secondary" className="h-9 whitespace-nowrap" onClick={addP2Stock}
                    title="Group stock in one click: at vendor cost + freight, for both partners, no reason needed. Ignores the Pricing and For selects and the product's Max available.">
                    P² Stock
                  </Button>
                </div>
              </div>
              {aError && <p className="text-sm text-rose-400">{aError}</p>}
              <p className="text-xs text-muted-foreground">
                <span className="font-medium">P² Stock</span> records group stock from the product and qty alone
                {p2StockUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(p2StockUsd)}</span> for this line)</>}: at vendor cost + freight, for both partners, no reason required, and the product's Max available does not apply. Pricing and For are ignored.
              </p>
              {aIsOther ? (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium">Other item</span> — not a campaign product, so it adds no demand, MOQ, kits or freight; the vendor is simply owed qty × cost
                  {aExpectedUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(aExpectedUsd)}</span> for this line)</>}, shown on the Vendors page and paid like any vendor money. "For" assigns it like an at-cost row:
                  {' '}<span className="font-medium">Outside customer</span> owes the cost until you mark it received; <span className="font-medium">Both (group stock)</span> comes out of net profit, funded equally by the partners; <span className="font-medium">a person</span> has it deducted from their payout.
                </p>
              ) : aPricing === 'gb' ? (
                <p className="text-xs text-muted-foreground">
                  "For" decides whose profit pays for these units at GB price: a person's adjustments come out of their split payout; "Both" comes out of total profit before the split.
                </p>
              ) : aFor === 'both_stock' ? (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium">Group stock</span> at vendor cost + freight
                  {aExpectedUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(aExpectedUsd)}</span> for this line)</>}: the kits join what you order from the vendor and the amount comes out of net profit, <span className="font-medium">funded equally by the partners (50/50), not by the profit split</span> — no receivable, nothing to mark received. Same economics as a Stock Planner commit, and the way to top up a product whose planner line is already committed. If this is the product's first demand, its one-time testing cost also hits P&L.
                </p>
              ) : aFor !== 'both' ? (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium">Personal stock for {aFor}</span> at vendor cost + freight
                  {aExpectedUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(aExpectedUsd)}</span> for this line)</>}: the amount is <span className="font-medium">deducted from {aFor}'s profit payout</span> — no receivable, P&L stays neutral.
                  {aPricing === 'cost'
                    ? ' The kits join what you order from the vendor.'
                    : ' Already ordered and paid — nothing is added to what you order from the vendor.'}
                </p>
              ) : aPricing === 'cost' ? (
                <p className="text-xs text-muted-foreground">
                  At-cost sale to a customer outside the group buy: the kits join what you order from the vendor, but P&L stays neutral — the customer owes vendor cost + per-kit freight
                  {aExpectedUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(aExpectedUsd)}</span> for this line)</>}, tracked until you mark it received.
                  {' '}These kits are assumed to <span className="font-medium">arrive with your bulk vendor order</span> — vendor-direct shipping to an outside customer (per-box direct freight) is not modeled here.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  At-cost sale of kits you <span className="font-medium">already ordered and paid for</span> from the wallet: nothing is added to what you order from the vendor and P&L is untouched — this only records that the customer owes vendor cost + per-kit freight
                  {aExpectedUsd != null && <> (<span className="font-medium text-foreground">{fmtUSD(aExpectedUsd)}</span> for this line)</>}, tracked until you mark it received. It shows as expected incoming money on the Planner.
                </p>
              )}
            </CardContent>
          </Card>
          <div className="border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>For</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>By</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {adjustments.map(a => { const editingOther = oEdit !== null && oEdit.id === a.id; return (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      {editingOther ? (
                        <Input value={oEdit!.name} disabled={oSaving} placeholder="Item name" onChange={e => setOEdit({ ...oEdit!, name: e.target.value })} className="h-8 w-36" />
                      ) : a.sku_code}
                      {a.group_buy_product_id == null && (
                        <span className="ml-1.5 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                          title={`Not a campaign product — ${a.vendor_code || 'vendor'} is owed ${fmtUSD(a.other_unit_cost_usd)} per unit; no demand, kits or freight`}>
                          other · {a.vendor_code}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {editingOther ? (
                        <Input inputMode="numeric" value={oEdit!.qty} disabled={oSaving} placeholder="Qty" onChange={e => setOEdit({ ...oEdit!, qty: e.target.value })} className="h-8 w-20 ml-auto text-right" />
                      ) : fmtNum(a.qty)}
                    </TableCell>
                    <TableCell>
                      {a.pricing === 'cost' && a.stock ? (
                        <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                          title={`${a.stock_plan_item_id != null ? 'Committed from the Stock Planner' : 'Group stock adjustment'} at vendor cost + freight — kits join the vendor order; the value comes out of net profit before the split. No receivable.`}>
                          {a.stock_plan_item_id != null ? 'stock plan' : 'group stock'}
                        </span>
                      ) : a.pricing === 'cost' ? (
                        <span className="whitespace-nowrap">
                          <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase"
                            title={a.beneficiary !== 'both'
                              ? `Personal stock at vendor cost + freight — deducted from ${a.beneficiary}'s profit payout`
                              : a.preordered
                                ? 'Sold at vendor cost + freight from kits ALREADY ordered/paid — no demand or P&L effect, receivable only'
                                : 'Sold at vendor cost + freight — P&L neutral'}>
                            {a.preordered ? 'at cost · ordered' : 'at cost'}
                          </span>
                          {a.beneficiary !== 'both' && <span className="ml-1 text-xs">{a.beneficiary}</span>}
                        </span>
                      ) : a.beneficiary === 'both' ? 'Both' : a.beneficiary}
                    </TableCell>
                    <TableCell className="text-right">
                      {editingOther ? (
                        <span className="inline-flex flex-col items-end gap-0.5">
                          <span className="inline-flex items-center gap-1 text-xs">
                            <Input inputMode="decimal" value={oEdit!.cost} disabled={oSaving} placeholder="$/unit" onChange={e => setOEdit({ ...oEdit!, cost: e.target.value })} className="h-8 w-24 text-right" />
                            /unit
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {/^\d+$/.test(oEdit!.qty.trim()) && /^\d+(?:\.\d{1,2})?$/.test(oEdit!.cost.trim()) && Number(oEdit!.qty) > 0 && Number(oEdit!.cost) > 0
                              ? `= ${fmtUSD(Math.round(Number(oEdit!.qty) * Number(oEdit!.cost) * 100) / 100)} (was ${fmtUSD(a.expected_usd)})`
                              : `was ${fmtUSD(a.expected_usd)}`}
                          </span>
                        </span>
                      ) : a.pricing === 'cost' ? (
                        a.stock ? (
                          <span title="Comes out of net profit before the split — no receivable">
                            {fmtUSD(a.expected_usd)}
                            <span className="block text-[10px] font-normal text-muted-foreground">from net profit</span>
                          </span>
                        ) : a.beneficiary !== 'both' ? (
                          <span title={`Deducted from ${a.beneficiary}'s profit payout — no receivable`}>
                            {fmtUSD(a.expected_usd)}
                            <span className="block text-[10px] font-normal text-muted-foreground">from {a.beneficiary}'s profit</span>
                          </span>
                        ) : a.received_at ? (
                          <span className="text-emerald-300">{fmtUSD(a.expected_usd)}<span className="block text-[10px] font-normal">received {fmtDate(a.received_at)}</span></span>
                        ) : (
                          <span className="text-amber-300">
                            awaiting {fmtUSD(a.expected_usd)}
                            <Button size="sm" variant="outline" className="block h-6 px-1.5 mt-0.5 ml-auto text-[11px]"
                              onClick={() => doMarkReceived({ adjustment_id: a.id, group_buy_id: groupBuyId, actor: userName }).then(() => reloadAdj())}>
                              Mark received
                            </Button>
                          </span>
                        )
                      ) : fmtUSD(a.value_usd)}
                    </TableCell>
                    <TableCell>
                      {editingOther ? (
                        <Input value={oEdit!.note} disabled={oSaving} placeholder="Why · optional, audit only" onChange={e => setOEdit({ ...oEdit!, note: e.target.value })} className="h-8 w-44" />
                      ) : a.reason}
                    </TableCell>
                    <TableCell>{a.created_by}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{fmtDateTime(a.created_at)}</TableCell>
                    <TableCell>
                      {/* an Other item (no product) can be corrected in place
                          when the vendor changed its price or count; a
                          received sale is closed at its figure */}
                      {editingOther ? (
                        <span className="flex gap-1">
                          <Button size="sm" className="h-7 text-xs" disabled={oSaving} onClick={saveOtherEdit}>Save</Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={oSaving} onClick={() => setOEdit(null)}>Cancel</Button>
                        </span>
                      ) : a.group_buy_product_id == null && !a.received_at ? (
                        <Button size="sm" variant="ghost" className="h-7 text-xs"
                          title="Correct the item's name, qty or unit vendor cost — e.g. the vendor charged a different price. Its value re-snapshots as qty × cost."
                          onClick={() => { setAError(''); setOEdit({ id: a.id, name: a.other_name || '', qty: String(Number(a.qty)), cost: Number(a.other_unit_cost_usd).toFixed(2), note: '' }); }}>
                          Edit
                        </Button>
                      ) : null}
                      {/* a RECEIVED at-cost row is a paid sale — the server
                          refuses its deletion, so don't offer the button */}
                      {!editingOther && !(a.pricing === 'cost' && a.received_at) && (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400"
                          onClick={() => {
                            // pre-ordered kits for an OUTSIDE customer are
                            // already bought: removing the sale is a CHOICE —
                            // delete only, or allocate the kits to the group
                            // buy — so it goes via a dialog. Personal stock
                            // has no receivable to fall through (it settles
                            // against the party's payout), so it deletes
                            // directly like any other row.
                            if (a.pricing === 'cost' && a.preordered && a.beneficiary === 'both') {
                              setRemoving(a); setRDate(''); setRWallet(''); setRMethod('USDC'); setRRef(''); setRMsg('');
                              return;
                            }
                            deleteAdjOnly(a);
                          }}>
                          Remove
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ); })}
                {adjustments.length === 0 && (
                  <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-6">No adjustments.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="catalog" className="mt-4 space-y-4">
          <div className="border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Mass</TableHead>
                  <TableHead>Weight (oz)</TableHead>
                  <TableHead>Digital</TableHead>
                  <TableHead title="Each campaign links its own ordering-app product record">Ordering-app ID (this campaign)</TableHead>
                  <TableHead>Active</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.map(p => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.sku_code}</TableCell>
                    <TableCell>{p.name}</TableCell>
                    <TableCell>{p.mass_label || '—'}</TableCell>
                    <TableCell>
                      {wEditing === p.id ? (
                        <span className="flex items-center gap-1">
                          <Input value={wValue} onChange={e => setWValue(e.target.value)} className="h-7 w-20 text-xs"
                            placeholder="oz" autoFocus
                            onKeyDown={e => { if (e.key === 'Enter') saveWeight(p); if (e.key === 'Escape') { setWEditing(null); setWMsg(''); } }} />
                          <Button size="sm" className="h-7 text-xs" onClick={() => saveWeight(p)}>Save</Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setWEditing(null); setWMsg(''); }}>✕</Button>
                        </span>
                      ) : (
                        <button className="text-left hover:underline inline-flex items-center gap-1"
                          title="Per-unit shipping weight — feeds the shipping modal's box-weight prefill."
                          onClick={() => { setWEditing(p.id); const cur = p.unit_weight_oz == null ? '' : String(Number(p.unit_weight_oz)); setWValue(cur); setWExpected(cur); setWMsg(''); }}>
                          {p.unit_weight_oz == null
                            ? <span className="text-amber-300">— none</span>
                            : fmtNum(p.unit_weight_oz)}
                          {/* visible edit affordance — "click to edit" was hover-only (mobile audit #5) */}
                          <Pencil className="w-3 h-3 opacity-50" />
                        </button>
                      )}
                    </TableCell>
                    <TableCell>
                      <button className="text-left hover:underline"
                        title="Digital products (COA certificates) are billed but never packed — excluded from all fulfillment math. Click to flip."
                        onClick={() => toggleDigital(p)}>
                        {p.digital
                          ? <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">digital</span>
                          : <span className="text-muted-foreground text-xs">physical</span>}
                      </button>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{linkByProduct.get(Number(p.id)) || '—'}</TableCell>
                    <TableCell>{p.active ? 'yes' : 'no'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {wMsg && <p className="text-sm text-rose-400">{wMsg}</p>}
          <Card className="max-w-2xl">
            <CardHeader className="pb-2"><CardTitle className="text-base">Add product</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <div className="grid gap-2 grid-cols-2 sm:grid-cols-[12rem_1fr_7rem_6rem_auto] sm:items-end">
                <Field label="SKU">
                  <Input placeholder="matches import 'Items'" value={npSku} onChange={e => setNpSku(e.target.value)} className="h-9" />
                </Field>
                <Field label="Name" className="col-span-2 sm:col-span-1">
                  <Input value={npName} onChange={e => setNpName(e.target.value)} className="h-9" />
                </Field>
                <Field label="Mass">
                  <Input placeholder="e.g. 60mg" value={npMass} onChange={e => setNpMass(e.target.value)} className="h-9" />
                </Field>
                <Field label="Weight oz">
                  <Input inputMode="decimal" placeholder="per unit" value={npWeight} onChange={e => setNpWeight(e.target.value)} className="h-9" />
                </Field>
                <Button size="sm" className="h-9 self-end" onClick={addProduct}>Add</Button>
              </div>
              {npError && <p className="text-sm text-rose-400">{npError}</p>}
              <p className="text-xs text-muted-foreground">The SKU must match exactly how the ordering app writes it in the Items column. A missing weight (amber "— none" in the table) counts as 0 in shipping-weight prefills.</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="sync" className="mt-4">
          <OrderingAppSync products={products} links={links} onImported={() => { reloadProducts(); reloadLinks(); }} />
        </TabsContent>
      </Tabs>

      <Dialog open={removing != null} onOpenChange={o => { if (!o) setRemoving(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remove at-cost sale — {removing?.sku_code} × {removing ? fmtNum(removing.qty) : ''} ({removing?.reason})</DialogTitle>
          </DialogHeader>
          {removing && (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                These {fmtNum(removing.qty)} kits were <span className="font-medium">already ordered and paid for</span> ({fmtUSD(removing.expected_usd)} from the wallet). Choose what happens to them:
              </p>
              <div className="rounded border p-2 space-y-2">
                <p className="font-medium">Allocate the kits to the group buy</p>
                <p className="text-xs text-muted-foreground">
                  Records a {fmtNum(removing.qty)}-kit vendor payment of {fmtUSD(removing.expected_usd)} against {removing.sku_code}, so they count toward what the campaign still needs from the vendor — and removes the receivable in the same step.
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Payment date">
                    <Input type="date" value={rDate} disabled={rSaving} onChange={e => setRDate(e.target.value)} className="h-9 w-full" />
                  </Field>
                  <Field label="Paid from wallet">
                    <Select value={rWallet} onValueChange={setRWallet}>
                      <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                      <SelectContent>
                        {walletsList.filter(w => w.active).map(w => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Method" hint="e.g. USDC, wire">
                    <Input value={rMethod} disabled={rSaving} onChange={e => setRMethod(e.target.value)} className="h-9" />
                  </Field>
                  <Field label="Receipt / tx ref · optional">
                    <Input value={rRef} disabled={rSaving} onChange={e => setRRef(e.target.value)} className="h-9" />
                  </Field>
                </div>
                <Button size="sm" disabled={rSaving} onClick={reallocateToGb}>{rSaving ? 'Recording…' : `Allocate ${fmtNum(removing.qty)} kits to group buy`}</Button>
              </div>
              <div className="rounded border p-2 space-y-1">
                <p className="font-medium">Delete only</p>
                <p className="text-xs text-muted-foreground">
                  Removes just the receivable record. The kits stay off the campaign's kit ledger — use this if they'll be resold outside the buy or handled separately.
                </p>
                <Button size="sm" variant="outline" className="text-rose-400" disabled={rSaving}
                  onClick={async () => { const ok = await deleteAdjOnly(removing); if (ok) setRemoving(null); }}>
                  Delete only
                </Button>
              </div>
              {rMsg && <p className="text-xs text-rose-400">{rMsg}</p>}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
