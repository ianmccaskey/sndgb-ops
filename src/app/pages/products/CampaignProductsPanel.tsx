import React, { useEffect, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import upsertCampaignProduct from '@/actions/campaign/upsertCampaignProduct';
import listLastLineDescriptions from '@/actions/campaign/listLastLineDescriptions';
import markOrderedFromVendor from '@/actions/campaign/markOrderedFromVendor';
import saveVendor from '@/actions/vendors/saveVendor';
import addCatalogProduct from '@/actions/products/addCatalogProduct';
import { fmtUSD, fmtNum, fmtDateTime } from '@/lib/fmt';
import { rows } from '@/lib/rows';
import { platformOf, useApp } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CheckCircle2 } from 'lucide-react';
import { Field } from '@/components/Field';
import { coaPlacements, coaProductFromSku } from '@/lib/coaLines';
import { BulkPriceCredits } from './BulkPriceCredits';

/**
 * A campaign's product lines: the table and the add / edit form. ONE
 * component, rendered by Products → Campaign products and by Campaign Setup
 * → Products, so a line is written by the same code wherever it is typed
 * (`upsertCampaignProduct`; every refusal is the action's or the database's).
 *
 * A vendor or a catalog product that does not exist yet is added in place
 * ("New…" beside each picker: `saveVendor`, the Vendors page's write, and the
 * insert-only `addCatalogProduct`) and selected, so adding a
 * line never means leaving the form.
 *
 * A line's description (1790108800) is what members read under it on
 * p2collective.app, so the field is not shown for a base44 campaign. A new
 * line starts with what that product's line says in this campaign already,
 * else in the most recent other campaign that gave it one
 * (`listLastLineDescriptions`), until the operator types in the field.
 *
 * A COA line names the product line it is for (1790109000) and is drawn
 * under it (`lib/coaLines.ts`; `listCampaignProducts` already lists it right
 * after that product). Picking a COA product shows "COA for": it starts on
 * the line the COA's SKU names, or on what that COA's line here already
 * says, until the operator picks; the database refuses a COA line with none.
 *
 * A line may carry a bulk price (1790110600): an order, with its add-ons, at
 * or over the minimum pays it for every kit of the line. p2collective.app
 * prices it and credits the kits an order paid more for; the database holds
 * the rules and fixes the pair once an order used it. Not shown for a base44
 * campaign. Orders that qualified before anything new was written are listed
 * for crediting (`BulkPriceCredits`).
 */

export type Product = { id: number; external_id: string | null; sku_code: string; name: string; mass_label: string | null; unit_weight_oz: string | null; digital: boolean; active: boolean;
  /** a COA report (`is_coa_sku`): its line names the product it is for (1790109000) */
  is_coa?: boolean };
export type Vendor = { id: number; code: string; active: boolean; in_house: boolean };
export type CampaignProduct = {
  group_buy_product_id: number; group_buy_id: number; sku_code: string; product_name: string; vendor_code: string;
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
  /** the vendor ships this line straight to the member: members may choose direct ship on it (1790109700) */
  vendor_ships_direct: boolean;
  /** a digital product (a COA report) */
  digital: boolean;
  /** what members read under the line on p2collective.app (1790108800); null = none */
  description: string | null;
  /** a COA line, the line it is for and that line's SKU (1790109000); null on every other line */
  is_coa: boolean;
  coa_for_line_id: number | string | null;
  coa_for_sku: string | null;
  /** the bulk price (1790110600): an order with its add-ons at or over the minimum pays it per kit; null = none */
  bulk_min_kits: number | string | null;
  bulk_price_usd: string | null;
};

/** The CHECK `group_buy_products_description_shape` allows this many characters. */
const DESCRIPTION_MAX = 1000;
type LastDescription = { product_id: number | string; description: string; group_buy_name: string };
export type KitProgress = { group_buy_product_id: number; sku_code: string; kits_demand: string; kits_paid: string };

/** Testing $ a new line starts with: a lab test per physical product we buy. */
const DEFAULT_TESTING = '225';

const wrote = (res: unknown) => (Array.isArray(res) ? res.length > 0 : !!res);
const firstOf = <T,>(res: unknown): T | null => (Array.isArray(res) ? (res[0] as T | undefined) ?? null : (res as T | null) ?? null);

export function CampaignProductsPanel({ groupBuyId, products, vendors, campaign: campaignRows, progress, reloadCampaign, reloadProducts, reloadVendors }: {
  groupBuyId: number | null;
  products: Product[];
  vendors: Vendor[];
  campaign: CampaignProduct[];
  progress: KitProgress[];
  reloadCampaign: () => void;
  reloadProducts: () => void;
  reloadVendors: () => void;
}) {
  // rows a campaign switch left in flight belong to the other campaign:
  // never listed, edited or marked under this one
  const campaign = campaignRows.filter(c => Number(c.group_buy_id) === groupBuyId);
  const [doUpsertCampaign] = useMutateAction(upsertCampaignProduct);
  const [doMarkOrdered] = useMutateAction(markOrderedFromVendor);
  const [doSaveVendor] = useMutateAction(saveVendor);
  const [doAddProduct] = useMutateAction(addCatalogProduct);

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

  // add-to-campaign form
  const [cProduct, setCProduct] = useState('');
  const [cVendor, setCVendor] = useState('');
  const [cCost, setCCost] = useState('');
  const [cPrice, setCPrice] = useState('');
  const [cMoq, setCMoq] = useState('');
  const [cTesting, setCTesting] = useState(DEFAULT_TESTING);
  // the Testing $ a NEW line starts with follows what is picked until the
  // operator types in the field: a COA product never carries a testing cost
  // (1790102000 refuses it) and stock we already own usually has none
  const [testingTyped, setTestingTyped] = useState(false);
  const [cFreight, setCFreight] = useState('0');
  const [cDirectFreight, setCDirectFreight] = useState('0'); // $ per box, direct-ship lines only
  const [cDirectBox, setCDirectBox] = useState('30'); // kits per box
  // members may choose direct ship on this line; the freight above may be $0 (1790109700)
  const [cVendorDirect, setCVendorDirect] = useState(false);
  const [cSplitFee, setCSplitFee] = useState('0'); // $ per split (half) kit line
  const [cCap, setCCap] = useState(''); // optional max available; '' = uncapped
  const [cTierPrice, setCTierPrice] = useState(''); // optional tiered cost: $ per N units
  const [cTierQty, setCTierQty] = useState('');
  const [cEditing, setCEditing] = useState<number | null>(null); // group_buy_product_id being edited
  const [cDesc, setCDesc] = useState('');
  // a new line's description follows the product picked until the operator
  // types in the field (as Testing $ does); descFrom names where it came from
  const [descTyped, setDescTyped] = useState(false);
  const [descFrom, setDescFrom] = useState<string | null>(null);
  // the line a COA line is for (1790109000): follows the product picked
  // until the operator picks one
  const [cCoaFor, setCCoaFor] = useState('');
  const [coaForPicked, setCoaForPicked] = useState(false);
  // the bulk price (1790110600): both blank = none
  const [cBulkMin, setCBulkMin] = useState('');
  const [cBulkPrice, setCBulkPrice] = useState('');
  const [cError, setCError] = useState('');

  const cVendorInHouse = vendors.find(v => String(v.id) === cVendor)?.in_house === true;
  const cProductDigital = products.find(p => String(p.id) === cProduct)?.digital === true;
  useEffect(() => {
    if (cEditing != null || testingTyped) return;
    setCTesting(cProductDigital || cVendorInHouse ? '0' : DEFAULT_TESTING);
  }, [cProductDigital, cVendorInHouse, cEditing, testingTyped]);

  // members read a line's description on p2collective.app only: a base44
  // campaign never shows it, so its form neither offers the field nor fills
  // it from other campaigns (a line's own text is still kept on save)
  const { groupBuys } = useApp();
  const showDescription = platformOf(groupBuys.find(g => Number(g.id) === groupBuyId)) !== 'base44';
  const [rawLastDescriptions] = useLoadAction(listLastLineDescriptions, [], { group_buy_id: groupBuyId }, { enabled: groupBuyId != null && showDescription });
  // the form saves through an upsert, so a product that already has a line
  // here starts with THAT line's text: picking it never blanks what it says
  const pickedSku = products.find(p => String(p.id) === cProduct)?.sku_code;
  const ownLine = pickedSku ? campaign.find(c => c.sku_code === pickedSku) : undefined;
  const lastElsewhere = rows<LastDescription>(rawLastDescriptions).find(r => String(r.product_id) === cProduct);
  const startText = ownLine ? (ownLine.description ?? '') : (lastElsewhere?.description ?? '');
  const startFrom = ownLine ? (ownLine.description ? 'this campaign' : null) : (lastElsewhere?.group_buy_name ?? null);
  useEffect(() => {
    if (cEditing != null || descTyped) return;
    setCDesc(startText);
    setDescFrom(startFrom);
  }, [startText, startFrom, cEditing, descTyped, showDescription]);

  // a COA line goes under the product it is for: what its line here already
  // says (the upsert writes over that line), else the line its SKU names
  const cProductIsCoa = products.find(p => String(p.id) === cProduct)?.is_coa === true;
  const coaTargets = campaign.filter(c => !c.is_coa);
  const coaStart = !cProductIsCoa || !pickedSku
    ? ''
    : ownLine?.coa_for_line_id != null
      ? String(ownLine.coa_for_line_id)
      : String(coaProductFromSku(pickedSku, coaTargets, c => c.sku_code, c => c.is_coa)?.group_buy_product_id ?? '');
  useEffect(() => {
    if (cEditing != null || coaForPicked) return;
    setCCoaFor(coaStart);
  }, [coaStart, cEditing, coaForPicked]);

  // a half-typed line belongs to the campaign it was typed on
  useEffect(() => { resetCampaignForm(); }, [groupBuyId]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (!cProduct || !cVendor || cPrice.trim() === '' || !(price >= 0) || cMoq.trim() === '' || !(Number(cMoq) >= 0)) {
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
    if (cProductIsCoa && !cCoaFor) {
      setCError(coaTargets.length === 0
        ? 'A COA is shown under the product it tests. Add that product to this campaign first, then this COA.'
        : 'Pick the product this COA is for (COA for).');
      return;
    }
    // the bulk price: the database refuses each of these too, with the same sentences
    const bulkMin = cBulkMin.trim();
    const bulkPrice = cBulkPrice.trim();
    if ((bulkMin === '') !== (bulkPrice === '')) {
      setCError('Bulk price: give both the minimum kits and the price, or leave both empty.');
      return;
    }
    if (bulkMin !== '' && !(/^\d+$/.test(bulkMin) && Number(bulkMin) >= 2 && Number(bulkMin) <= 1000)) {
      setCError('Bulk price: the minimum is a whole number of kits from 2 to 1000.');
      return;
    }
    if (bulkPrice !== '' && !(/^\d+(\.\d{1,2})?$/.test(bulkPrice) && Number(bulkPrice) < price)) {
      setCError(`Bulk price: enter dollars below the GB price ($${price}).`);
      return;
    }
    const description = cDesc.trim();
    if (description.length > DESCRIPTION_MAX) {
      setCError(`Keep the description to ${DESCRIPTION_MAX.toLocaleString()} characters (it has ${description.length.toLocaleString()}).`);
      return;
    }
    setCError('');
    try {
      const res = await doUpsertCampaign({
        group_buy_id: groupBuyId, product_id: Number(cProduct), vendor_id: Number(cVendor),
        unit_cost_usd: unitCost, margin_usd: margin, target_moq: Number(cMoq),
        testing_cost_usd: Number(cTesting || 0), freight_usd: Number(cFreight || 0),
        direct_freight_usd: cDirectFreight.trim(), direct_box_kits: cDirectBox.trim(),
        // a COA report is never shipped direct (the database refuses it too)
        vendor_ships_direct: cVendorDirect && !cProductDigital && !cProductIsCoa ? 'true' : 'false',
        split_fee_usd: cSplitFee.trim(),
        qty_cap: cCap.trim(),
        cost_tier_qty: tiered ? cTierQty.trim() : '',
        cost_tier_price: tiered ? cTierPrice.trim() : '',
        description,
        coa_for_line_id: cProductIsCoa ? cCoaFor : '',
        bulk_min_kits: bulkMin,
        bulk_price_usd: bulkPrice,
      }) as unknown[] | null;
      // Zero rows = the vendor-change guard refused (kit payments are already
      // attributed to this product under its current vendor).
      if (!wrote(res)) {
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
    setCTesting(DEFAULT_TESTING); setTestingTyped(false);
    setCFreight('0'); setCDirectFreight('0'); setCDirectBox('30'); setCVendorDirect(false); setCSplitFee('0');
    setCCap(''); setCTierPrice(''); setCTierQty('');
    setCDesc(''); setDescTyped(false); setDescFrom(null);
    setCCoaFor(''); setCoaForPicked(false);
    setCBulkMin(''); setCBulkPrice('');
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
    setCVendorDirect(c.vendor_ships_direct === true);
    setCSplitFee(String(Number(c.split_fee_usd)));
    setCCap(c.qty_cap == null ? '' : String(Number(c.qty_cap)));
    setCTierQty(c.cost_tier_qty == null ? '' : String(Number(c.cost_tier_qty)));
    setCTierPrice(c.cost_tier_price == null ? '' : String(Number(c.cost_tier_price)));
    setCDesc(c.description ?? ''); setDescTyped(false); setDescFrom(null);
    setCCoaFor(c.coa_for_line_id == null ? '' : String(c.coa_for_line_id)); setCoaForPicked(false);
    setCBulkMin(c.bulk_min_kits == null ? '' : String(Number(c.bulk_min_kits)));
    setCBulkPrice(c.bulk_price_usd == null ? '' : String(Number(c.bulk_price_usd)));
    setCError('');
  };

  // ── add a vendor in place (the Vendors page's Add vendor write) ──
  const [nvOpen, setNvOpen] = useState(false);
  const [nvCode, setNvCode] = useState('');
  const [nvInHouse, setNvInHouse] = useState(false);
  const [nvError, setNvError] = useState('');
  const [nvBusy, setNvBusy] = useState(false);
  const addVendor = async () => {
    const code = nvCode.trim().toUpperCase();
    if (!code) { setNvError('Enter a vendor code.'); return; }
    setNvError(''); setNvBusy(true);
    try {
      const res = await doSaveVendor({ code, name: code, notes: '', active: true, in_house: nvInHouse });
      // no row back: that code already exists as the OTHER kind, which never changes
      const row = firstOf<{ id: number | string }>(res);
      if (!wrote(res) || !row) {
        const was = vendors.find(v => v.code === code);
        setNvError(`${code} already exists as ${was?.in_house ? 'in-house stock' : 'a vendor'}, and that never changes. Use another code.`);
        return;
      }
      reloadVendors();
      setCVendor(String(row.id));
      setNvOpen(false); setNvCode(''); setNvInHouse(false);
    } catch (e: unknown) {
      setNvError(e instanceof Error ? e.message : 'Failed to add the vendor.');
    } finally {
      setNvBusy(false);
    }
  };

  // ── add a catalog product in place (the Product catalog tab's write) ──
  const [npOpen, setNpOpen] = useState(false);
  const [npSku, setNpSku] = useState('');
  const [npName, setNpName] = useState('');
  const [npMass, setNpMass] = useState('');
  const [npWeight, setNpWeight] = useState('');
  const [npError, setNpError] = useState('');
  const [npBusy, setNpBusy] = useState(false);
  const addProduct = async () => {
    const sku = npSku.trim();
    if (!sku || !npName.trim()) { setNpError('SKU and name are required.'); return; }
    if (npWeight.trim() !== '' && !/^\d+(?:\.\d{1,2})?$/.test(npWeight.trim())) {
      setNpError('Weight must be a positive number in oz (max 2 decimals), or blank.');
      return;
    }
    // a SKU already in the loaded catalog: pick it instead (the write below
    // is insert-only, so a SKU this list has not caught up with is refused too)
    const existing = products.find(p => p.sku_code.toLowerCase() === sku.toLowerCase());
    if (existing) {
      setNpError(`${existing.sku_code} is already in the catalog${existing.active ? '. Pick it in the Product list' : ', but inactive. Reactivate it on Products → Product catalog'}.`);
      return;
    }
    setNpError(''); setNpBusy(true);
    try {
      const res = await doAddProduct({ sku_code: sku, name: npName.trim(), mass_label: npMass.trim(), unit_weight_oz: npWeight.trim() });
      const row = firstOf<{ id: number | string }>(res);
      if (!wrote(res) || !row) {
        // nothing was written: the SKU exists (added elsewhere since this list loaded), or the weight was refused
        reloadProducts();
        setNpError(`Not added. ${sku} is already in the catalog (the list is reloading: pick it in the Product list), or the weight was refused (positive oz, max 2 decimals, or blank).`);
        return;
      }
      reloadProducts();
      setCoaForPicked(false);
      setCProduct(String(row.id));
      setNpOpen(false); setNpSku(''); setNpName(''); setNpMass(''); setNpWeight('');
    } catch (e: unknown) {
      setNpError(e instanceof Error ? e.message : 'Failed to add the product.');
    } finally {
      setNpBusy(false);
    }
  };

  const pickerLabel = 'text-[10px] font-semibold uppercase tracking-wide text-muted-foreground';
  // each COA line sits under the product it is for (the reader lists it right after)
  const placements = coaPlacements(campaign, c => c.group_buy_product_id, c => c.coa_for_line_id);
  const newLink = 'text-[10px] font-semibold uppercase tracking-wide text-cyan-300 hover:underline focus-visible:outline-none focus-visible:underline disabled:opacity-40 disabled:no-underline';

  return (
    <div className="space-y-4">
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
      {groupBuyId != null && showDescription && campaign.some(c => c.bulk_min_kits != null) && (
        <BulkPriceCredits groupBuyId={groupBuyId} />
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
            {campaign.map((c, i) => (
              <TableRow key={c.group_buy_product_id} className={placements[i] === 'under' ? 'bg-muted/20' : undefined}>
                <TableCell className="font-medium">
                  <div className={placements[i] === 'under' ? 'flex items-start gap-1.5 pl-3' : undefined}>
                    {placements[i] === 'under' && <span aria-hidden className="text-muted-foreground/70">└</span>}
                    <div className={placements[i] === 'under' ? 'font-normal' : undefined}>
                      {c.sku_code}
                      {placements[i] === 'under' && <span className="sr-only">, COA for {c.coa_for_sku}</span>}
                      {c.vendor_ships_direct && (
                        <span className="block text-[10px] font-normal text-violet-300" title="Vendor ships direct: members may choose direct ship on this line">ships direct</span>
                      )}
                      {c.is_coa && c.coa_for_line_id == null && (
                        <span className="block text-[10px] font-normal text-amber-300" title="Edit this line and pick the product it is for, so it shows under that product">no product picked</span>
                      )}
                      {c.description && (
                        <span className="block max-w-[14rem] truncate text-[10px] font-normal text-muted-foreground" title={c.description}>
                          {c.description}
                        </span>
                      )}
                    </div>
                  </div>
                </TableCell>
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
                <TableCell className="text-right font-medium">
                  {fmtUSD(c.gb_price_usd)}
                  {c.bulk_min_kits != null && c.bulk_price_usd != null && (
                    <span className="block text-[10px] font-normal text-cyan-300" title={`An order with its add-ons holding ${fmtNum(c.bulk_min_kits)} or more kits of this line pays ${fmtUSD(c.bulk_price_usd)} for every one`}>
                      {fmtNum(c.bulk_min_kits)}+ · {fmtUSD(c.bulk_price_usd)}
                    </span>
                  )}
                </TableCell>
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
              <div className="flex items-baseline justify-between gap-2">
                <p className={pickerLabel}>Product</p>
                <button type="button" className={newLink} disabled={cEditing != null} onClick={() => { setNpError(''); setNpOpen(true); }}>New…</button>
              </div>
              {/* text typed, or a "COA for" picked, for one product never
                  carries to another: the upsert would write it over that
                  product's own line here */}
              <Select value={cProduct} onValueChange={v => { if (v !== cProduct) { setDescTyped(false); setCoaForPicked(false); } setCProduct(v); }} disabled={cEditing != null}>
                <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                <SelectContent>
                  {products.filter(p => p.active).map(p => <SelectItem key={p.id} value={String(p.id)}>{p.sku_code}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className={pickerLabel}>Vendor</p>
                <button type="button" className={newLink} onClick={() => { setNvError(''); setNvOpen(true); }}>New…</button>
              </div>
              <Select value={cVendor} onValueChange={setCVendor}>
                <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick…" /></SelectTrigger>
                <SelectContent>
                  {vendors.filter(v => v.active).map(v => <SelectItem key={v.id} value={String(v.id)}>{v.in_house ? `${v.code} · in-house` : v.code}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className={pickerLabel}>{cVendorInHouse ? 'Cost of goods $ · ours' : 'Unit cost $'}</p>
              <Input inputMode="decimal" value={cCost} onChange={e => setCCost(e.target.value)} disabled={cTierQty.trim() !== '' && cTierPrice.trim() !== ''} className="h-9 w-full" />
            </div>
            <div className="space-y-1">
              <p className={pickerLabel}>GB price $ · to customer</p>
              <Input inputMode="decimal" value={cPrice} onChange={e => setCPrice(e.target.value)} className="h-9 w-full" />
            </div>
          </div>
          {cVendorInHouse && (
            <p className="text-xs text-muted-foreground">In-house stock: this cost counts against the line's profit only. Nothing is owed or paid to anyone, and the line never shows on the Vendors page.</p>
          )}
          {cProductIsCoa && (
            <div className="space-y-1 max-w-sm">
              <p className={pickerLabel}>COA for · shown under this product</p>
              {coaTargets.length === 0 ? (
                <p className="text-xs text-amber-300">Add the product this COA tests to the campaign first. The COA is shown under it.</p>
              ) : (
                <>
                  <Select value={cCoaFor} onValueChange={v => { setCoaForPicked(true); setCCoaFor(v); }}>
                    <SelectTrigger className="h-9 w-full" aria-label="COA for"><SelectValue placeholder="Pick the product it tests…" /></SelectTrigger>
                    <SelectContent>
                      {coaTargets.map(t => <SelectItem key={t.group_buy_product_id} value={String(t.group_buy_product_id)}>{t.sku_code}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground">This COA is listed under that product wherever the campaign's lines are shown.</p>
                </>
              )}
            </div>
          )}
          {cTierQty.trim() !== '' && cTierPrice.trim() !== '' && Number(cTierQty) > 0
            ? <p className="text-xs text-muted-foreground">Tiered vendor cost: ${Number(cTierPrice).toFixed(2)} per {cTierQty} units (unit cost ignored). GB price ${cPrice || '0'} to customer.</p>
            : (cCost !== '' && cPrice !== '' && Number(cPrice) >= Number(cCost) && (
                <p className="text-xs text-muted-foreground">Margin per unit: ${(Number(cPrice) - Number(cCost)).toFixed(2)}</p>
              ))}

          <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            <div className="space-y-1">
              <p className={pickerLabel}>Target MOQ</p>
              <Input inputMode="numeric" value={cMoq} onChange={e => setCMoq(e.target.value)} className="h-9 w-full" />
            </div>
            <div className="space-y-1">
              <p className={pickerLabel}>Max available</p>
              <Input inputMode="numeric" placeholder="no cap" value={cCap} onChange={e => setCCap(e.target.value)} className="h-9 w-full" />
            </div>
            <div className="space-y-1">
              <p className={pickerLabel}>Testing $</p>
              <Input inputMode="decimal" value={cTesting} onChange={e => { setTestingTyped(true); setCTesting(e.target.value); }} className="h-9 w-full" />
            </div>
            <div className="space-y-1">
              <p className={pickerLabel}>Freight $ / kit</p>
              <Input inputMode="decimal" value={cFreight} onChange={e => setCFreight(e.target.value)} className="h-9 w-full" />
            </div>
          </div>
          {cEditing == null && (cProductDigital || cVendorInHouse) && !testingTyped && (
            <p className="text-xs text-muted-foreground">
              {cProductDigital ? 'A COA is a digital copy of a lab report: it carries no testing cost or freight of its own.' : 'Testing starts at $0 for stock we already own. Type a cost if this lot is being tested.'}
            </p>
          )}

          <div className="space-y-1">
            <p className={pickerLabel}>Cost tier · stepped vendor pricing (optional)</p>
            <div className="flex items-center gap-2">
              <Input inputMode="decimal" placeholder="tier $" value={cTierPrice} onChange={e => setCTierPrice(e.target.value)} className="h-9 w-28" />
              <span className="text-xs text-muted-foreground">per</span>
              <Input inputMode="numeric" placeholder="N units" value={cTierQty} onChange={e => setCTierQty(e.target.value)} className="h-9 w-24" />
              <span className="text-[10px] text-muted-foreground">fill both and unit cost is ignored (e.g. $50 per 4)</span>
            </div>
          </div>

          <div className="space-y-1">
            <p className={pickerLabel}>Direct ship · vendor → customer</p>
            {cProductDigital || cProductIsCoa ? (
              <p className="text-xs text-muted-foreground">A COA report is a file, not a box: the vendor never ships it direct.</p>
            ) : (
              <label className="flex items-start gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" className="mt-0.5" checked={cVendorDirect} onChange={e => setCVendorDirect(e.target.checked)} />
                <span>
                  <span className="font-medium text-foreground">Vendor ships direct.</span>{' '}
                  Members may choose to have the vendor ship this line straight to them, within the campaign's direct-ship size (Campaign Setup → Campaign). The freight below is what the vendor charges you per box and can stay $0.
                </span>
              </label>
            )}
            <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
              <div className="space-y-0.5">
                <Input inputMode="decimal" value={cDirectFreight} onChange={e => setCDirectFreight(e.target.value)} className="h-9 w-full" />
                <p className="text-[10px] text-muted-foreground">freight $ / box — what the vendor charges you per direct box (0 = free)</p>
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

          {showDescription && (
            <div className="space-y-1">
              <p className={pickerLabel}>Bulk price · per order, add-ons count (optional)</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">At</span>
                <Input inputMode="numeric" placeholder="kits" aria-label="Bulk price minimum kits" value={cBulkMin} onChange={e => setCBulkMin(e.target.value)} className="h-9 w-20" />
                <span className="text-xs text-muted-foreground">kits or more, $</span>
                <Input inputMode="decimal" placeholder="price" aria-label="Bulk price per kit" value={cBulkPrice} onChange={e => setCBulkPrice(e.target.value)} className="h-9 w-24" />
                <span className="text-xs text-muted-foreground">each</span>
              </div>
              <p className="text-[10px] text-muted-foreground">
                An order with its add-ons holding at least that many kits of this line pays the bulk price for every one, and kits
                it already paid more for get the difference back as account credit. It can't change once an order was priced or
                credited with it.
              </p>
            </div>
          )}

          {showDescription && (
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="campaign-line-description" className={pickerLabel}>Description · members see it under the product (optional)</label>
                <span className={`text-[10px] tabular-nums ${cDesc.trim().length > DESCRIPTION_MAX ? 'text-rose-400' : 'text-muted-foreground'}`}>
                  {cDesc.trim().length.toLocaleString()}/{DESCRIPTION_MAX.toLocaleString()}
                </span>
              </div>
              <Textarea
                id="campaign-line-description"
                rows={3}
                value={cDesc}
                onChange={e => { setDescTyped(true); setDescFrom(null); setCDesc(e.target.value); }}
                placeholder="e.g. 10 vials of 10 mg per kit."
              />
              <p className="text-[10px] text-muted-foreground">
                {descFrom
                  ? `Filled in from this product's line in ${descFrom}. Edit or clear it for this buy.`
                  : 'Plain text, line breaks kept. Shown on p2collective.app under the product name, for this campaign only.'}
              </p>
            </div>
          )}

          <p className="text-xs text-muted-foreground">Max available caps a limited item (e.g. a COA product at 25) — the Available column flags SOLD OUT at that demand.</p>
          {cError && <p role="alert" className="text-sm text-rose-400">{cError}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={saveCampaignProduct}>{cEditing ? 'Save changes' : 'Save'}</Button>
            {cEditing && <Button size="sm" variant="ghost" onClick={resetCampaignForm}>Cancel</Button>}
          </div>
        </CardContent>
      </Card>

      <Dialog open={nvOpen} onOpenChange={o => { if (!nvBusy) setNvOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New vendor</DialogTitle>
            <DialogDescription>Added for every campaign, and picked for this line.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Field label="Vendor code">
              <Input autoFocus placeholder="e.g. MEDUSA" value={nvCode} onChange={e => setNvCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addVendor(); }} className="h-9 w-full" />
            </Field>
            <label className="flex items-start gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={nvInHouse} onChange={e => setNvInHouse(e.target.checked)} />
              <span>In-house stock: stock we already own. Its lines' unit cost is our cost of goods: it counts against profit, but nothing is owed or paid to anyone. This can't be changed after you add it.</span>
            </label>
            {nvError && <p role="alert" className="text-sm text-rose-400">{nvError}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={addVendor} disabled={nvBusy || !nvCode.trim()}>{nvBusy ? 'Adding…' : 'Add vendor'}</Button>
              <Button size="sm" variant="outline" onClick={() => setNvOpen(false)} disabled={nvBusy}>Cancel</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={npOpen} onOpenChange={o => { if (!npBusy) setNpOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New catalog product</DialogTitle>
            <DialogDescription>Added to the catalog every campaign shares, and picked for this line.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 grid-cols-2">
              <Field label="SKU">
                <Input autoFocus placeholder="e.g. BPC-10" value={npSku} onChange={e => setNpSku(e.target.value)} className="h-9 w-full" />
              </Field>
              <Field label="Mass · optional" hint="e.g. 10mg">
                <Input value={npMass} onChange={e => setNpMass(e.target.value)} className="h-9 w-full" />
              </Field>
            </div>
            <Field label="Name">
              <Input value={npName} onChange={e => setNpName(e.target.value)} className="h-9 w-full" />
            </Field>
            <Field label="Kit weight, oz · optional" hint="Used to weigh boxes at shipping; it can be set later in the catalog.">
              <Input inputMode="decimal" value={npWeight} onChange={e => setNpWeight(e.target.value)} className="h-9 w-32" />
            </Field>
            {npError && <p role="alert" className="text-sm text-rose-400">{npError}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={addProduct} disabled={npBusy || !npSku.trim() || !npName.trim()}>{npBusy ? 'Adding…' : 'Add product'}</Button>
              <Button size="sm" variant="outline" onClick={() => setNpOpen(false)} disabled={npBusy}>Cancel</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
