import React, { useEffect, useMemo, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import getOrder from '@/actions/orders/getOrder';
import getOrderItems from '@/actions/orders/getOrderItems';
import listOrderPayments from '@/actions/payments/listOrderPayments';
import updateOrderAdmin from '@/actions/orders/updateOrderAdmin';
import addOverride from '@/actions/payments/addOverride';
import updatePaymentStatus from '@/actions/payments/updatePaymentStatus';
import addPaymentHash from '@/actions/payments/addPaymentHash';
import getOrderTxRefs from '@/actions/payments/getOrderTxRefs';
import addManualPaymentByNumber from '@/actions/payments/addManualPaymentByNumber';
import reopenPaymentOnNetwork from '@/actions/payments/reopenPaymentOnNetwork';
import undoPaymentRejection from '@/actions/payments/undoPaymentRejection';
import recordChainVerification from '@/actions/payments/recordChainVerification';
import getReceivingWallets from '@/actions/payments/getReceivingWallets';
import { lookupSwap, lookupTxPayment } from '@/lib/verifyPayment';
import type { SwapLookupResult } from '@/lib/verifyPayment';
import listOrderPaymentSwaps from '@/actions/payments/listOrderPaymentSwaps';
import previewPaymentSwap from '@/actions/payments/previewPaymentSwap';
import recordPaymentSwap from '@/actions/payments/recordPaymentSwap';
import removePaymentSwap from '@/actions/payments/removePaymentSwap';
import { parsePaymentSwaps, parseSwapPreview, swapPreviewSentence, swapSentence, swapShortfall } from '@/lib/paymentSwaps';
import type { PaymentSwap, SwapPreview } from '@/lib/paymentSwaps';
import { parseReceivingWallets, WALLETS_UNREAD } from '@/lib/receivingWallet';
import setOrderItemComp from '@/actions/orders/setOrderItemComp';
import setOrderItemDirectShip from '@/actions/orders/setOrderItemDirectShip';
import markOrderDirectFulfilled from '@/actions/fulfillment/markOrderDirectFulfilled';
import listOrderShipments from '@/actions/fulfillment/listOrderShipments';
import listShipmentPhotos from '@/actions/fulfillment/listShipmentPhotos';
import getShipmentPhoto from '@/actions/fulfillment/getShipmentPhoto';
import addShipmentPhoto from '@/actions/fulfillment/addShipmentPhoto';
import { readStash, stashGet, stashRemove, stashMutateIf } from '@/lib/photoStash';
import type { StashedPhoto } from '@/lib/photoStash';
import getPackableItems from '@/actions/fulfillment/getPackableItems';
import markShipmentPushed from '@/actions/fulfillment/markShipmentPushed';
import claimOrderUpstream from '@/actions/fulfillment/claimOrderUpstream';
import releaseOrderUpstream from '@/actions/fulfillment/releaseOrderUpstream';
import { pushShipmentUpstream } from '@/lib/pushShipment';
import addLocalOrderItem from '@/actions/orders/addLocalOrderItem';
import setOrderFees from '@/actions/orders/setOrderFees';
import setManualOrderAddress from '@/actions/orders/setManualOrderAddress';
import setOrderItemQty from '@/actions/orders/setOrderItemQty';
import removeOrderItem from '@/actions/orders/removeOrderItem';
import addOrderCredit from '@/actions/orders/addOrderCredit';
import deleteOrderCredit from '@/actions/orders/deleteOrderCredit';
import addOrderRefund from '@/actions/orders/addOrderRefund';
import deleteOrderRefund from '@/actions/orders/deleteOrderRefund';
import listOrderCredits from '@/actions/orders/listOrderCredits';
import listOrderRefunds from '@/actions/orders/listOrderRefunds';
import listWallets from '@/actions/financials/listWallets';
import deleteLocalOrderItem from '@/actions/orders/deleteLocalOrderItem';
import listCampaignProducts from '@/actions/campaign/listCampaignProducts';
import setOrderWriteoff from '@/actions/orders/setOrderWriteoff';
import updateOrderRail from '@/actions/orders/updateOrderRail';
import appendOrderAdminNote from '@/actions/orders/appendOrderAdminNote';
import { addressExplorerUrl, shortHash } from '@/lib/explorer';
import { B44_DEFAULT_APP_ID, getB44Order, updateB44Order } from '@/lib/base44';
import { UPSTREAM_METHOD } from '@/lib/chains';
import { correctOrderRail } from '@/lib/railCorrection';
import { coaPlacements } from '@/lib/coaLines';
import { normalizeTxHash, canonicalTxRef } from '@/lib/parseOrderImport';
import { Link } from 'react-router-dom';
import { useApp } from '@/app/AppContext';
import { rows, firstRow, dbText } from '@/lib/rows';
import { useReloadOnOpen } from '@/hooks/use-reload-on-open';
import { fmtUSD, fmtDateTime, fmtNum } from '@/lib/fmt';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { StatusPill } from '@/components/StatusPill';
import { Led } from '@/components/Led';
import { TxHash } from '@/components/TxHash';
import { Field } from '@/components/Field';
import { TrackingLink } from '@/components/TrackingLink';
import { AskAssistant } from '@/components/AskAssistant';
import { StorefrontPlacedNote } from './StorefrontPlacedNote';
import { StorefrontShipToEditor } from './StorefrontShipToEditor';
import { StorefrontDirectShip } from './StorefrontDirectShip';
import { orderFacts } from '@/lib/assistant';
import type { ProposedFix } from '@/lib/assistant';

/** What a payment control reports back — to the sheet's message line and to an assistant proposal card. */
type FixResult = { ok: boolean; message: string };
import { useAssistantTools } from '@/lib/useAssistantTools';
import { Sparkles, Zap } from 'lucide-react';
import { isExpedited, shipSpeedLabel } from '@/lib/shipSpeed';
import getOrderCoaDetails from '@/actions/orders/getOrderCoaDetails';
import getOrderMemberWallets from '@/actions/orders/getOrderMemberWallets';
import { FAMILY_LABEL, parseMemberWallets, payerSentence } from '@/lib/memberWallets';
import getOrderPaymentSenders from '@/actions/orders/getOrderPaymentSenders';
import { CustomerBuyCard } from './CustomerBuyCard';
import { StorefrontKitRemoval } from './StorefrontKitRemoval';
import { MemberOrderDialog, type OrderPrefill } from './MemberOrderDialog';
import getStorefrontShipTo from '@/actions/storefront/getStorefrontShipTo';
import { parsePaymentSenders } from '@/lib/paymentSenders';
import { coaWebsiteHref } from '@/lib/coaDetails';
import { campaignMediaUrl } from '@/app/pages/storefront/steps/types';

type OrderRow = {
  id: number; order_number: string; external_id: string | null; status: string; group_buy_id: number;
  payment_rail: string | null; contact_name: string | null; contact_email: string | null;
  contact_phone: string | null; discord_username: string | null;
  address_line1: string | null; address_line2: string | null; city: string | null;
  state_code: string | null; postal_code: string | null;
  subtotal_usd: string; tip_usd: string; admin_fee_usd: string; shipping_fee_usd: string;
  shipping_insurance_usd: string; processor_fee_usd: string; total_usd: string; placed_at: string | null;
  admin_fee_override_usd: string | null; shipping_fee_override_usd: string | null;
  shipping_insurance_override_usd: string | null; tip_override_usd: string | null;
  customer_note: string | null; admin_note: string | null; hold_shipping: boolean;
  customer_name: string; customer_email: string | null;
  /** the label the member paid for (1790107100, src/lib/shipSpeed.ts); its fee is inside shipping_fee_usd */
  ship_speed?: string | null; expedite_fee_usd?: string | null;
  /** import provenance; source 'manual' = created in this app (createManualOrder), no upstream */
  raw_import: { source?: string; created_by?: string } | null;
  /** the storefront order, live (1790107300): who placed it from Ops (null = the member), no account, its status there */
  storefront_order_id?: number | null; storefront_placed_by?: string | null;
  storefront_no_account?: boolean | null; storefront_status?: string | null;
  /** a no-account order whose email an account uses now: cancel it and place it again in their account */
  storefront_account_now?: boolean | null;
  recon_status: string | null; received_usd: string | null; override_usd: string | null;
  effective_received_usd: string | null; diff_usd: string | null;
  comp_usd: string | null; writeoff_usd: string | null; due_usd: string | null;
  split_fee_usd: string | null;
  credits_usd: string | null; refunds_usd: string | null;
  pending_payment_count: string | null;
  /** kits taken off a p2collective.app order whose money stayed as the member's account credit (1790110700): billed */
  kit_credit_usd?: string | null;
  /** the payment option the member's order pays on, live from the storefront (prefills Add kits) */
  storefront_payment_option_id?: number | string | null;
};

type ItemRow = {
  id: number; qty: string; unit_price_usd: string; line_total_usd: string;
  comp_qty: string; comp_reason: string | null; comp_value_usd: string;
  direct_ship: boolean; direct_ship_source: string; direct_fulfilled_at: string | null;
  item_source: string; product_external_id: string | null;
  qty_override: string | null; removed_at: string | null; split_fee_usd: string;
  sku_code: string; product_name: string;
  // a COA line and the line it is for (1790109000): getOrderItems lists it
  // right after that product, and it is drawn under it (lib/coaLines.ts)
  group_buy_product_id: number | string; coa_for_line_id: number | string | null; coa_for_sku: string | null;
  // the label WE bought for this direct line (joined from the transfer
  // log through transfers.direct_order_item_id — never a copied value)
  direct_carrier: string | null; direct_tracking_number: string | null;
  // the VENDOR's label, entered when marking the line vendor-shipped
  direct_vendor_carrier: string | null; direct_vendor_tracking: string | null;
};
type PaymentRow = {
  id: number; method: string; tx_hash: string | null; receipt_ref: string | null;
  amount_usd: string; status: string; verify_source: string | null; verified_at: string | null; notes: string | null;
  native_amount: string | null; native_symbol: string | null; value_at_pay_usd: string | null;
};

export function OrderDetailSheet({ orderId, onClose }: { orderId: number | null; onClose: () => void }) {
  const { userName, settings, groupBuyId, groupBuy: selectedCampaign } = useApp();
  const open = orderId != null;
  // read-only assistant: facts come from the loads below, tools are pinned
  // to the selected campaign (the sheet already assumes it everywhere)
  const [askOpen, setAskOpen] = useState(false);
  // lookup_tx nets against THIS order's wallet, as Verify on this sheet does
  const assistantTools = useAssistantTools(groupBuyId, orderId);
  const [rawOrder, , , reloadOrder] = useLoadAction(getOrder, [], { order_id: orderId }, { enabled: open });
  const [rawItems, , , reloadItems] = useLoadAction(getOrderItems, [], { order_id: orderId }, { enabled: open });
  const [rawPayments, , , reloadPayments] = useLoadAction(listOrderPayments, [], { order_id: orderId }, { enabled: open });
  const [rawCampaignProducts, , , reloadCampaignProducts] = useLoadAction(listCampaignProducts, [], { group_buy_id: groupBuyId }, { enabled: open && groupBuyId != null });
  useReloadOnOpen(open && groupBuyId != null, reloadCampaignProducts);
  const [rawCredits, , , reloadCredits] = useLoadAction(listOrderCredits, [], { order_id: orderId }, { enabled: open });
  const [rawRefunds, , , reloadRefunds] = useLoadAction(listOrderRefunds, [], { order_id: orderId }, { enabled: open });
  const [rawSheetWallets, , , reloadSheetWallets] = useLoadAction(listWallets, [], {}, { enabled: open });
  useReloadOnOpen(open, reloadSheetWallets);
  const [rawShipRows, , , reloadShipRows] = useLoadAction(listOrderShipments, [], { order_id: orderId }, { enabled: open });
  const [rawShipPhotos, , , reloadShipPhotos] = useLoadAction(listShipmentPhotos, [], { order_id: orderId }, { enabled: open });
  // what the member wants printed on the COA this order bought (1790107200): member fields, so a load of its
  // own and never part of getOrder's row (the assistant's facts); re-read on every open, members change it
  const [rawCoa, , , reloadCoa] = useLoadAction(getOrderCoaDetails, [], { order_id: orderId }, { enabled: open });
  useReloadOnOpen(orderId, reloadCoa);
  const coa = firstRow<{ state: string | null; display_name: string | null; contact: string | null; contact_kind: string | null; logo_key: string | null; updated_at: string | null; locked_at: string | null }>(rawCoa);
  // the wallets the member pays from, saved on their p2collective.app account (1790107500): member fields
  // too, so their own load, and only evidence for the operator (Verify says whether a hash came from one)
  const [rawMemberWallets, memberWalletsLoading, , reloadMemberWallets] = useLoadAction(getOrderMemberWallets, [], { order_id: orderId }, { enabled: open });
  useReloadOnOpen(orderId, reloadMemberWallets);
  const memberWallets = memberWalletsLoading ? null : parseMemberWallets(rows(rawMemberWallets));
  // where each storefront payment came FROM, as the storefront recorded it on-chain (1790107900): member
  // fields as well, so their own load (never getOrder, which feeds the assistant), evidence only
  const [rawPaySenders, paySendersLoading, , reloadPaySenders] = useLoadAction(getOrderPaymentSenders, [], { order_id: orderId }, { enabled: open });
  useReloadOnOpen(orderId, reloadPaySenders);
  const paySenders = paySendersLoading ? null : parsePaymentSenders(rows(rawPaySenders));
  // our swap of a native-coin payment into a stablecoin (1790109400): evidence that the money sits in our
  // wallet, shown under the payment; nothing counts it (the override still does)
  const [rawSwaps, swapsLoading, , reloadSwaps] = useLoadAction(listOrderPaymentSwaps, [], { order_id: orderId }, { enabled: open });
  useReloadOnOpen(orderId, reloadSwaps);
  const swaps = swapsLoading ? new Map<string, PaymentSwap>() : parsePaymentSwaps(rows(rawSwaps));
  const shipPhotos = rows<{ id: number; shipment_id: number; thumb_data: string }>(rawShipPhotos);
  const [viewShipPhoto, setViewShipPhoto] = useState<string | null>(null);
  const [doGetShipPhoto] = useMutateAction(getShipmentPhoto);
  // list rows carry thumbnails only; the full image loads on demand
  const enlargeShipPhoto = async (photoId: number, shipmentId: number) => {
    try {
      const res = await doGetShipPhoto({ photo_id: photoId, shipment_id: shipmentId }) as { image_data?: string }[] | null;
      const row = Array.isArray(res) && res.length > 0 ? res[0] : null;
      if (row?.image_data) setViewShipPhoto(String(row.image_data));
    } catch { /* thumbnail stays; nothing to show */ }
  };
  // stranded-photo recovery: package captures saved on THIS DEVICE whose
  // upload never verified. The ship dialog auto-replays them, but a fully
  // shipped order may never open that dialog again — this sheet is
  // reachable forever, so the recovery surface lives here too. Bound
  // entries replay against their original shipment; unbound (recovered)
  // ones attach to the newest live shipment on explicit click.
  const [doAddShipPhoto] = useMutateAction(addShipmentPhoto);
  // read action invoked imperatively (getOrderTxRefs precedent): the
  // attach target must come from a JUST-IN-TIME authoritative read at
  // click time — another admin may have created or voided boxes since
  // the sheet's rows rendered
  const [fetchShipRowsJit] = useMutateAction(listOrderShipments);
  const [stranded, setStranded] = useState<StashedPhoto[]>([]);
  const [strandedMsg, setStrandedMsg] = useState('');
  // explicit attach target per recovered photo (stash key -> shipment id
  // as string; '' = default newest finalized box). Validated against a
  // fresh JIT read at click time.
  const [attachTarget, setAttachTarget] = useState<Record<string, string>>({});
  const refreshStranded = async () => {
    if (orderId == null) { setStranded([]); return; }
    const { photos, readOk } = await readStash(orderId);
    // every entry for the order is VISIBLE here (a fully shipped order
    // may never reopen the ship dialog, and photos must not be orphaned
    // invisibly) — but an ordinary unbound pending capture is not
    // attachable from this surface until the operator explicitly
    // "recover"s it: fresh captures belong to the ship dialog's next box,
    // never implicitly to an older one
    setStranded(photos.filter(s => s.order_id === orderId));
    if (!readOk) setStrandedMsg('Warning: saved photos on this device could not be read — this list may be incomplete. Reload the page to retry.');
  };
  useEffect(() => { if (open) { setStrandedMsg(''); refreshStranded(); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, orderId]);
  const retryStranded = async (s: StashedPhoto) => {
    // re-read first: another tab may have discarded, attached, or
    // reclassified this entry since the list rendered — never act on a
    // stale snapshot
    const cur = await stashGet(s.key);
    if (!cur) { setStrandedMsg('This photo was already handled (attached or discarded) in another tab.'); refreshStranded(); return; }
    if (cur.shipment_id !== s.shipment_id || !!cur.recovered !== !!s.recovered) {
      setStrandedMsg('This photo changed in another tab — the list has been refreshed; try again.');
      refreshStranded();
      return;
    }
    const wasBound = s.shipment_id != null;
    let target = s.shipment_id;
    if (target == null) {
      // resolve the target fresh, never from cached rows; prefer a
      // FINALIZED box over a draft (a deleted draft would leave the photo
      // only in audit tombstones), and NEVER attach silently — the
      // operator confirms the exact shipment the evidence will join
      try {
        type JitRow = { id: number; refund_status: string | null; cancelled_at: string | null; finalized_at: string | null; carrier: string | null; tracking_number: string | number | null };
        const res = await fetchShipRowsJit({ order_id: orderId }) as JitRow[] | null;
        const live = (Array.isArray(res) ? res : []).filter(r => r.refund_status !== 'SUCCESS' && !r.cancelled_at);
        // the operator's explicit pick wins; it must still exist LIVE in
        // the fresh read. No pick = newest finalized box (drafts only
        // when nothing finalized exists).
        const pickedId = attachTarget[s.key] ? Number(attachTarget[s.key]) : null;
        let chosen: JitRow | null = null;
        if (pickedId != null) {
          chosen = live.find(r => Number(r.id) === pickedId) ?? null;
          if (!chosen) { setStrandedMsg('The selected shipment is no longer live — the list has been refreshed; choose again.'); refreshStranded(); return; }
        } else {
          const pool = live.filter(r => r.finalized_at != null);
          chosen = (pool.length > 0 ? pool : live).reduce<JitRow | null>((acc, r) => (acc == null || Number(r.id) > Number(acc.id) ? r : acc), null);
        }
        if (!chosen) { setStrandedMsg('No live shipment to attach to — ship a box from the Fulfillment page first, or remove the photo.'); return; }
        const label = `#${chosen.id}${chosen.finalized_at ? '' : ' (unfinished draft)'}${chosen.carrier ? ` ${String(chosen.carrier).toUpperCase()}` : ''}${chosen.tracking_number ? ` ${dbText(chosen.tracking_number)}` : ''}`;
        if (!window.confirm(`Attach this photo to shipment ${label}? It becomes part of that box's evidence.`)) return;
        target = Number(chosen.id);
      } catch { setStrandedMsg('Could not load this order’s shipments — try again.'); return; }
    }
    // bind FIRST via CAS, before any network work: a committed insert
    // with a lost response must replay against THIS shipment later, never
    // migrate to a different "newest" box. The CAS applies only if the
    // entry still matches the state we just observed — a tab that changed
    // it in the microseconds since wins, and we abort.
    const preState = { shipment_id: s.shipment_id, recovered: !!s.recovered };
    const bindRes = await stashMutateIf(s.key, preState, { ...s, shipment_id: target });
    if (!bindRes.ok) {
      setStrandedMsg('This photo could not be updated safely (it changed in another tab, or this device’s storage is unavailable) — the list has been refreshed; try again.');
      refreshStranded();
      return;
    }
    const boundDurable = bindRes.durable; // false = page-lifetime only
    const boundState = { shipment_id: target, recovered: !!s.recovered };
    try {
      // a bound entry is an automatic replay (the insert may have already
      // committed); an unbound attach here is a deliberate operator act
      const res = await doAddShipPhoto({ shipment_id: target, image_data: s.full, thumb_data: s.thumb, actor: s.actor || userName, replay: wasBound }) as unknown[] | null;
      const ok = Array.isArray(res) ? res.length > 0 : !!res;
      if (ok) {
        const del = await stashMutateIf(s.key, boundState, null);
        // a non-durable removal (storage unavailable) is harmless: the
        // server's same-content dedupe recognizes a re-offer of this
        // photo and returns the existing row instead of duplicating
        setStrandedMsg(del.ok && del.durable ? 'Photo attached.' : 'Photo attached. (This device’s storage is unavailable, so it may be re-offered after a reload — re-attaching is harmless; the server recognizes it.)');
        reloadShipPhotos();
      }
      else if (wasBound) {
        // the original shipment refuses replay (deleted, voided, quota, or
        // the photo was deliberately removed) — mirror the ship dialog:
        // the entry becomes unbound + recovered, so "Attach" to a live
        // shipment is offered instead of retrying a dead one forever
        const rec = await stashMutateIf(s.key, boundState, { ...s, shipment_id: null, recovered: true });
        setStrandedMsg('Its original shipment refused this photo (deleted, voided, quota full, or it was removed on purpose) — it is now attachable: use "Attach" to put it on the newest live shipment, or discard it.'
          + (rec.ok && rec.durable ? '' : ' Warning: this device’s storage is unavailable — it survives only while this page stays open.'));
      } else {
        // roll the pre-upload bind BACK: a refused DELIBERATE attach must
        // stay an operator-driven Attach — left bound, a later automatic
        // retry would run with replay semantics against a box the
        // operator never confirmed
        const rb = await stashMutateIf(s.key, boundState, { ...s, shipment_id: null, recovered: true });
        setStrandedMsg('The shipment refused this photo (quota full, voided, already on another box of this order, or previously removed on purpose) — remove it here if it is no longer needed.'
          + (rb.ok && rb.durable ? '' : ' Warning: this device’s storage is unavailable — it survives only while this page stays open.'));
      }
    } catch {
      setStrandedMsg(boundDurable
        ? 'Upload failed — the photo stays saved on this device; retry.'
        : 'Upload failed AND this device’s storage is unavailable — the photo survives only while this page stays open. Retry now or re-take it.');
    }
    refreshStranded();
  };
  const o = firstRow<OrderRow>(rawOrder);
  // dbText strips the actions' '#' transport guard from tracking columns
  // (22-digit USPS numbers would otherwise arrive as rounded JS numbers)
  const items = rows<ItemRow>(rawItems).map(it => ({
    ...it,
    direct_vendor_tracking: it.direct_vendor_tracking == null ? null : dbText(it.direct_vendor_tracking),
    direct_tracking_number: it.direct_tracking_number == null ? null : dbText(it.direct_tracking_number),
  }));
  const itemPlacements = coaPlacements(items, it => it.group_buy_product_id, it => it.coa_for_line_id);
  const campaignProducts = rows<{ sku_code: string; gb_price_usd: string; status: string; coa_for_line_id: number | string | null }>(rawCampaignProducts)
    .filter(p => p.status === 'active');
  const feeDeltaUsd = o
    ? (Number(o.admin_fee_override_usd ?? o.admin_fee_usd) - Number(o.admin_fee_usd))
      + (Number(o.shipping_fee_override_usd ?? o.shipping_fee_usd) - Number(o.shipping_fee_usd))
      + (Number(o.shipping_insurance_override_usd ?? o.shipping_insurance_usd) - Number(o.shipping_insurance_usd))
      + (Number(o.tip_override_usd ?? o.tip_usd) - Number(o.tip_usd))
    : 0;
  const effQty = (i: ItemRow) => i.removed_at ? 0 : Number(i.qty_override ?? i.qty);
  const localItemsUsd = Math.round(items.filter(i => i.item_source === 'local')
    .reduce((s, i) => s + effQty(i) * Number(i.unit_price_usd), 0) * 100) / 100;
  // imported rows: billed delta from qty edits / removals (negative when
  // reduced). A removed line also releases its charged split fee — same
  // term as v_order_reconciliation's item delta and the push math, so the
  // displayed Expected total never diverges from billed.
  const itemDeltaUsd = Math.round(items.filter(i => i.item_source === 'import')
    .reduce((s, i) => s + (effQty(i) - Number(i.qty)) * Number(i.unit_price_usd)
      - (i.removed_at ? Number(i.split_fee_usd || 0) : 0), 0) * 100) / 100;
  // a p2collective.app order (1790110700): its lines live on the storefront, so kits come off through "Take kits
  // off" and are added as an add-on payment ("Add kits"), never edited here alone. Ops-only edits made before
  // this (Edit qty, Remove, Add item) never reached the member: they are flagged and only undone here
  const isStorefrontOrder = !!o && o.raw_import?.source === 'storefront' && o.storefront_order_id != null;
  const storefrontLive = isStorefrontOrder && o?.storefront_status !== 'cancelled' && !['cancelled', 'refunded'].includes(o?.status ?? '');
  const opsOnlyEdits = isStorefrontOrder && items.some(i => i.qty_override != null || !!i.removed_at || i.item_source === 'local');
  // kits taken off whose money stayed as the member's account credit: still billed on this order
  const kitCreditUsd = Number(o?.kit_credit_usd || 0);
  const removableLines = items
    .filter(i => !i.removed_at && i.item_source === 'import')
    .map(i => ({ gbp: Number(i.group_buy_product_id), label: i.sku_code, qty: Number(i.qty), unitUsd: Number(i.unit_price_usd) }));
  const payments = rows<PaymentRow>(rawPayments);
  type ShipRow = {
    id: number; status: string; carrier: string | null; tracking_number: string | null;
    label_cost_usd: string; label_url: string | null; from_label: string | null;
    refund_status: string | null; finalized_at: string | null; shipped_at: string | null;
    b44_pushed_at: string | null; push_epoch: number; created_by: string | null;
    items: { order_item_id: number; qty: string; sku_code: string; order_number?: string }[];
    /** every order the box carries, the lead first (1790109100) */
    box_orders: { id: number; order_number: string }[] | null;
    order_id: number;
    // recorded shipped by mistake (1790103200): empty, not a shipment
    cancelled_at: string | null; cancel_reason: string | null; upstream_reset_at: string | null;
    cancelled_items: { order_item_id: number; qty: string; sku_code: string }[];
  };
  type ShipPackableRow = {
    order_item_id: number; product_external_id: string | null; sku_code: string;
    effective_qty: string; shipped_qty: string; direct_ship: boolean; direct_fulfilled_at: string | null;
    digital: boolean;
  };
  const shipRows = rows<ShipRow>(rawShipRows).map(s => ({ ...s, tracking_number: s.tracking_number == null ? null : dbText(s.tracking_number) }));
  // per-line FINALIZED shipped quantity (voided/refunded boxes excluded) —
  // drives the shipped/partial badges and row tinting on the item list
  const shippedByItem = useMemo(() => {
    const m = new Map<number, number>();
    for (const s of shipRows) {
      if (!s.finalized_at || s.refund_status === 'SUCCESS' || s.cancelled_at) continue;
      for (const si of s.items || []) {
        m.set(Number(si.order_item_id), (m.get(Number(si.order_item_id)) || 0) + Number(si.qty || 0));
      }
    }
    return m;
  }, [shipRows]);

  const [doUpdate] = useMutateAction(updateOrderAdmin);
  const [doOverride] = useMutateAction(addOverride);
  const [doPayStatus] = useMutateAction(updatePaymentStatus);
  const [doAddHash] = useMutateAction(addPaymentHash);
  const [doGetTxRefs] = useMutateAction(getOrderTxRefs);
  const [doAppendNote] = useMutateAction(appendOrderAdminNote);
  const [doMarkShipPushed] = useMutateAction(markShipmentPushed);
  const [doClaimShipLease] = useMutateAction(claimOrderUpstream);
  const [doReleaseShipLease] = useMutateAction(releaseOrderUpstream);
  // read action invoked imperatively (getOrderTxRefs precedent): the push's
  // fully-shipped decision needs a JUST-IN-TIME authoritative read
  const [doFetchShipPackable] = useMutateAction(getPackableItems);
  const [shipPushMsg, setShipPushMsg] = useState('');
  const shipPushInFlight = React.useRef(false);

  // retry the ordering-app push for one shipped box (the fulfillment modal
  // pushes automatically; this covers failed pushes and the direct-line-
  // last case where no shipment row changed). Packable rows are fetched
  // FRESH — never from sheet-open hook state — because they decide
  // whether the upstream order advances to 'shipped'; the push reads them
  // only once it holds the order's upstream lease.
  const pushShipRow = async (s: { id: number; push_epoch: number; carrier: string | null; tracking_number: string | null; items: { order_item_id: number; qty: string; sku_code: string }[] }) => {
    if (!o || shipPushInFlight.current) return;
    shipPushInFlight.current = true;
    setShipPushMsg('Pushing to the ordering app…');
    try {
      const orderId = o.id;
      const out = await pushShipmentUpstream({
        cfg: { appId: settings.base44_app_id || B44_DEFAULT_APP_ID, token: settings.base44_token || '' },
        externalId: o.external_id || '', orderId, orderNumber: o.order_number,
        shipmentId: s.id, pushEpoch: Number(s.push_epoch || 0), carrier: s.carrier || '', tracking: s.tracking_number || '',
        shippedItems: (s.items || []).map(i => ({ sku: i.sku_code, qty: String(i.qty) })),
        loadPackable: async () => {
          const res = await doFetchShipPackable({ order_id: orderId }) as unknown[] | null;
          return ((Array.isArray(res) ? res : []) as ShipPackableRow[]).map(l => ({
            order_item_id: Number(l.order_item_id),
            product_external_id: l.product_external_id == null ? null : String(l.product_external_id),
            sku_code: l.sku_code, effective_qty: String(l.effective_qty), shipped_qty: String(l.shipped_qty),
            direct_ship: l.direct_ship, direct_fulfilled_at: l.direct_fulfilled_at, digital: l.digital,
          }));
        },
        userName, appendNote: doAppendNote, markPushed: doMarkShipPushed, claimLease: doClaimShipLease, releaseLease: doReleaseShipLease,
      });
      setShipPushMsg(out.message);
      reloadShipRows(); reloadOrder();
    } finally {
      shipPushInFlight.current = false;
    }
  };
  const [doCashPay] = useMutateAction(addManualPaymentByNumber);
  const [doReopenNetwork] = useMutateAction(reopenPaymentOnNetwork);
  const [doUndoRejection] = useMutateAction(undoPaymentRejection);
  const [doRecordVerification] = useMutateAction(recordChainVerification);
  const [doRecordSwap] = useMutateAction(recordPaymentSwap);
  const [doPreviewSwap] = useMutateAction(previewPaymentSwap);
  const [doRemoveSwap] = useMutateAction(removePaymentSwap);
  // read action invoked imperatively: the wallet a Verify nets against is
  // read at click time, never from a row the sheet loaded earlier
  const [doReadWallets] = useMutateAction(getReceivingWallets);
  const [doSetComp] = useMutateAction(setOrderItemComp);
  const [doSetDirectShip] = useMutateAction(setOrderItemDirectShip);
  const [doMarkDirectFulfilled] = useMutateAction(markOrderDirectFulfilled);
  const [doAddLocalItem] = useMutateAction(addLocalOrderItem);
  const [doSetFees] = useMutateAction(setOrderFees);
  const [doSetAddress] = useMutateAction(setManualOrderAddress);
  const [doSetItemQty] = useMutateAction(setOrderItemQty);
  const [doRemoveItem] = useMutateAction(removeOrderItem);
  const [fetchFreshOrder] = useMutateAction(getOrder);
  const [fetchFreshItems] = useMutateAction(getOrderItems);
  const [doAddCredit] = useMutateAction(addOrderCredit);
  const [doDelCredit] = useMutateAction(deleteOrderCredit);
  const [doAddRefund] = useMutateAction(addOrderRefund);
  const [doDelRefund] = useMutateAction(deleteOrderRefund);
  const [doDeleteLocalItem] = useMutateAction(deleteLocalOrderItem);
  const [doSetWriteoff] = useMutateAction(setOrderWriteoff);
  const [doUpdateRail] = useMutateAction(updateOrderRail);

  const [status, setStatus] = useState('imported');
  const [hold, setHold] = useState(false);
  const [adminNote, setAdminNote] = useState('');
  const [overrideAmt, setOverrideAmt] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // cash / P2P payment recording (right where the recon click lands)
  const [cashAmt, setCashAmt] = useState('');
  const [cashMethod, setCashMethod] = useState('zelle');
  const [cashRef, setCashRef] = useState('');
  const [cashMsg, setCashMsg] = useState('');

  // rail correction (order says ETH, money verified on SOL)
  const [railMsg, setRailMsg] = useState('');

  // write-off (forgive a small residual shortfall)
  const [woEditing, setWoEditing] = useState(false);
  const [woAmt, setWoAmt] = useState('');
  const [woReason, setWoReason] = useState('');
  const [woMsg, setWoMsg] = useState('');

  // comped (free) items
  const [compingId, setCompingId] = useState<number | null>(null);
  const [addSku, setAddSku] = useState('');
  const [addQty, setAddQty] = useState('');
  const [addMsg, setAddMsg] = useState('');
  const [qtyEditId, setQtyEditId] = useState<number | null>(null);
  const [qtyEditVal, setQtyEditVal] = useState('');
  const [addingCredit, setAddingCredit] = useState(false);
  const [creditAmt, setCreditAmt] = useState('');
  const [creditReason, setCreditReason] = useState('');
  const [addingRefund, setAddingRefund] = useState(false);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundMethod, setRefundMethod] = useState('eth');
  const [refundWallet, setRefundWallet] = useState('');
  const [refundTxRef, setRefundTxRef] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [crMsg, setCrMsg] = useState('');
  // a p2collective.app order's lines change on the storefront too (1790110700): a line's menu asks the
  // "Take kits off" panel for its kits; "Add kits" places an add-on for the member through Add order
  const [kitRequest, setKitRequest] = useState<{ gbp: number; seq: number } | null>(null);
  const [addKitsPrefill, setAddKitsPrefill] = useState<OrderPrefill | null>(null);
  const [addKitsBusy, setAddKitsBusy] = useState(false);
  const [addKitsMsg, setAddKitsMsg] = useState('');
  const [doGetShipTo] = useMutateAction(getStorefrontShipTo);
  const [editingFees, setEditingFees] = useState(false);
  const [feeAdmin, setFeeAdmin] = useState('');
  const [feeShipping, setFeeShipping] = useState('');
  const [feeInsurance, setFeeInsurance] = useState('');
  const [feeTip, setFeeTip] = useState('');
  const [feeMsg, setFeeMsg] = useState('');
  // ship-to of a manual order (no pull ever writes it)
  const [editingAddr, setEditingAddr] = useState(false);
  const [addrStreet1, setAddrStreet1] = useState('');
  const [addrStreet2, setAddrStreet2] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('');
  const [addrZip, setAddrZip] = useState('');
  const [addrMsg, setAddrMsg] = useState('');
  // live boxes the server named: their labels carry the current address
  const [addrAck, setAddrAck] = useState<{ id: number; carrier: string | null; tracking: string }[] | null>(null);
  const [compQty, setCompQty] = useState('');
  const [compReason, setCompReason] = useState('');
  const [compMsg, setCompMsg] = useState('');

  // payment corrections
  const [rejectingId, setRejectingId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [undoingId, setUndoingId] = useState<number | null>(null);
  const [undoReason, setUndoReason] = useState('');
  const [newHash, setNewHash] = useState('');
  const [newHashMethod, setNewHashMethod] = useState('eth');
  const [payMsg, setPayMsg] = useState('');
  // recording our swap of a native-coin payment (1790109400)
  const [swapForId, setSwapForId] = useState<number | null>(null);
  const [swapHash, setSwapHash] = useState('');
  // a swap read on-chain and what it would count as, waiting for the operator's confirm
  const [swapCheck, setSwapCheck] = useState<{ id: number; swap: SwapLookupResult; preview: SwapPreview } | null>(null);
  const [swapMsg, setSwapMsg] = useState<{ id: number; text: string } | null>(null);
  const [pushMsg, setPushMsg] = useState('');
  const [pushing, setPushing] = useState(false);

  useEffect(() => {
    if (o) {
      setStatus(o.status);
      setHold(!!o.hold_shipping);
      setAdminNote(o.admin_note || '');
      setOverrideAmt('');
      setOverrideReason('');
      setError('');
      setRejectingId(null); setRejectReason('');
      setUndoingId(null); setUndoReason('');
      setNewHash(''); setPayMsg(''); setPushMsg('');
      setSwapForId(null); setSwapHash(''); setSwapMsg(null); setSwapCheck(null);
      setNewHashMethod(o.payment_rail === 'sol' || o.payment_rail === 'base' ? o.payment_rail : 'eth');
      setCashAmt(''); setCashRef(''); setCashMsg('');
      setCashMethod(o.payment_rail === 'cash' ? 'zelle' : 'other');
      setCompingId(null); setCompQty(''); setCompReason(''); setCompMsg('');
      setWoEditing(false); setWoAmt(''); setWoReason(''); setWoMsg('');
      setRailMsg('');
      setEditingAddr(false); setAddrMsg(''); setAddrAck(null);
    }
  }, [o?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Right hash, wrong network": a rejected tx-hash payment can be re-opened
  // as pending on the network its hash format actually belongs to. addHash
  // deliberately refuses re-adding a same-order rejected hash, so this
  // explicit path is the correction route. Targets are derived from the hash
  // format — an 0x hash can only re-open on eth/base, base58 only on sol —
  // minus the network it was already rejected under.
  const reopenTargets = (p: PaymentRow): string[] => {
    const h = (p.tx_hash || '').trim();
    if (!h) return [];
    const plausible = /^0x[0-9a-fA-F]{64}$/.test(h) ? ['eth', 'base']
      : /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(h) ? ['sol'] : [];
    return plausible.filter(m => m !== p.method);
  };

  // Inline on-chain verification — same lookup + same write-if-still-pending
  // action as the Reconciliation page, so a hash just added (or re-opened)
  // can be confirmed without leaving the order.
  // `why` is an assistant proposal's evidence: it goes into the payment's
  // note with the [assistant-proposed] marker so the control's own row
  // carries the attribution; the Verify button passes none
  const verifyNow = async (p: PaymentRow, why = ''): Promise<FixResult> => {
    if (!o || !p.tx_hash) return { ok: false, message: 'Nothing to verify — the payment has no hash.' };
    setSaving(true); setPayMsg('');
    try {
      // the wallet THIS order was told to pay (a storefront buy's own
      // wallet), else the Settings wallet — public.order_receiving_wallets
      const w = firstRow<{ order_number: string | null; wallets: unknown }>(
        await doReadWallets({ group_buy_id: o.group_buy_id, order_id: o.id, tx_hash: '' }),
      );
      if (!w || w.order_number !== o.order_number) throw new Error(WALLETS_UNREAD);
      const res = await lookupTxPayment(p.method, p.tx_hash, settings, parseReceivingWallets(w.wallets));
      // Our own wallet's swap (it signed, or its stablecoins left) is never
      // a buyer's payment: nothing is written, the payment stays pending,
      // and the operator rejects it or sets an override — an assistant
      // proposal applied here is refused the same way
      if (res.needsPerson) {
        const message = `Not recorded — ${res.needsPerson}`;
        setPayMsg(message);
        return { ok: false, message };
      }
      // Native-token payments without a USD value become mismatch so someone
      // prices them; stablecoin payments verify at face value — order-level
      // recon decides matched/short/over.
      const status = res.amountUsd > 0 ? 'verified' : 'mismatch';
      const recorded = await doRecordVerification({
        payment_id: p.id,
        amount_usd: res.amountUsd,
        native_amount: res.nativeAmount != null ? String(res.nativeAmount) : '',
        native_symbol: res.nativeSymbol || '',
        value_at_pay_usd: '',
        status,
        notes: why ? `${res.note ? `${res.note} ` : ''}${why} [assistant-proposed]` : res.note,
        // the row must still be the pending payment on the network the
        // lookup ran against — re-opened elsewhere mid-lookup = no write
        expected_method: p.method,
        // and the wallet it netted against still the order's there
        expected_wallet: res.wallet.address,
        expected_ours_digest: res.wallet.oursDigest,
        actor: userName,
      }) as unknown[] | null;
      // Zero rows = the payment stopped being pending on this network
      // mid-lookup (e.g. it was rejected in another tab) — the stale result
      // was NOT written.
      const wrote = Array.isArray(recorded) ? recorded.length > 0 : !!recorded;
      const nativeOnly = res.amountUsd === 0 && res.nativeAmount != null && res.nativeAmount > 0;
      const message = !wrote ? 'Skipped — the payment is no longer pending on this network, or the order\'s wallet there changed. Reload and verify again.'
        : nativeOnly ? `Native ${res.nativeAmount} ${res.nativeSymbol} found, with no USD value yet. Once it is swapped to a stablecoin, record the swap under this payment to count it.`
        : `Verified on-chain: ${fmtUSD(res.amountUsd)}.`;
      // whether the money came from the wallet the member saved (1790107500): evidence on screen only, after the
      // write, never a gate. Not in the returned message: an applied assistant proposal writes that to its audit
      // row, which the assistant reads back, and wallet addresses are member fields
      const payer = wrote ? payerSentence(p.method, res.payers, memberWallets) : null;
      setPayMsg(payer ? `${message} ${payer}` : message);
      reloadPayments(); reloadOrder();
      return { ok: wrote, message };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Verification failed';
      setPayMsg(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };

  // Our swap of a member's native-coin payment into a stablecoin (1790109400), as that payment's value
  // (1790110300). Two steps: Check reads the swap on-chain against the wallet THIS order was told to pay, read at
  // click time like Verify's, and asks the database what it counts as here (the customer's share); the operator
  // then confirms that figure, and the database works it out again under the order's lock, refusing if it moved.
  // Either transaction of a relayed (1inch) swap may be pasted (1790110100). A hash that stands as a payment
  // anywhere is refused: a swap pasted as one is rejected there first.
  const checkSwap = async (p: PaymentRow, pasted: string) => {
    if (!o) return;
    const hash = pasted.trim();
    if (!hash) { setSwapMsg({ id: p.id, text: 'Paste the swap transaction first.' }); return; }
    setSaving(true); setSwapMsg(null); setSwapCheck(null);
    try {
      const w = firstRow<{ order_number: string | null; wallets: unknown }>(
        await doReadWallets({ group_buy_id: o.group_buy_id, order_id: o.id, tx_hash: '' }),
      );
      if (!w || w.order_number !== o.order_number) throw new Error(WALLETS_UNREAD);
      const swap = await lookupSwap(p.method, hash, settings, parseReceivingWallets(w.wallets), p.tx_hash ?? '');
      const preview = parseSwapPreview(firstRow<Record<string, unknown>>(await doPreviewSwap({
        payment_id: p.id,
        tx_hash: swap.txHash,
        native_spent: swap.nativeSpent != null ? String(swap.nativeSpent) : '',
        received_usd: swap.receivedUsd,
      })));
      if (!preview) throw new Error('Could not work out what this swap counts as: reload the order and try again.');
      setSwapCheck({ id: p.id, swap, preview });
    } catch (e: unknown) {
      setSwapMsg({ id: p.id, text: e instanceof Error ? e.message : 'The swap could not be read.' });
    } finally {
      setSaving(false);
    }
  };
  const recordSwap = async (p: PaymentRow) => {
    if (!swapCheck || swapCheck.id !== p.id) return;
    const { swap, preview } = swapCheck;
    setSaving(true); setSwapMsg(null);
    try {
      const out = firstRow<{ payment_id: unknown }>(await doRecordSwap({
        payment_id: p.id,
        tx_hash: swap.txHash,
        sent_tx_hash: swap.sentTxHash ?? '',
        expected_wallet: swap.wallet.address,
        native_spent: swap.nativeSpent != null ? String(swap.nativeSpent) : '',
        received: JSON.stringify(swap.received),
        count_usd: preview.countUsd != null ? String(preview.countUsd) : '',
        actor: userName,
      }));
      if (!out) throw new Error('The swap was not recorded: reload the order and try again.');
      setSwapMsg({ id: p.id, text: preview.countUsd != null ? `Recorded. This payment now counts ${fmtUSD(preview.countUsd)} from the swap.` : 'Recorded, without counting it.' });
      setSwapForId(null); setSwapHash(''); setSwapCheck(null);
      reloadSwaps(); reloadPayments(); reloadOrder();
    } catch (e: unknown) {
      setSwapCheck(null);
      setSwapMsg({ id: p.id, text: e instanceof Error ? e.message : 'The swap could not be recorded.' });
    } finally {
      setSaving(false);
    }
  };
  const removeSwap = async (p: PaymentRow, sw: PaymentSwap) => {
    setSaving(true); setSwapMsg(null); setSwapCheck(null);
    try {
      await doRemoveSwap({ payment_id: p.id, actor: userName, counted_usd: sw.countedUsd != null ? String(sw.countedUsd) : '' });
      setSwapMsg({ id: p.id, text: sw.countedUsd != null ? `Swap removed. The ${fmtUSD(sw.countedUsd)} it counted is off the order.` : 'Swap removed from this payment.' });
      reloadSwaps(); reloadPayments(); reloadOrder();
    } catch (e: unknown) {
      setSwapMsg({ id: p.id, text: e instanceof Error ? e.message : 'The swap could not be removed.' });
    } finally {
      setSaving(false);
    }
  };

  // Undo a MISTAKEN rejection (same network — the reopen buttons only offer
  // different ones). Explicit and audited: a reason is required, and the
  // payment goes back to pending to re-earn verification on-chain.
  const undoRejectionWith = async (p: PaymentRow, reason: string): Promise<FixResult> => {
    if (!o) return { ok: false, message: 'No order is open.' };
    const why = reason.trim();
    if (!why) { const message = 'A reason is required — why was the rejection wrong? (audited)'; setPayMsg(message); return { ok: false, message }; }
    setSaving(true); setPayMsg('');
    try {
      const ts = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
      const res = await doUndoRejection({
        payment_id: p.id, order_id: o.id, reason: why, actor: userName,
        note: `${ts} rejection undone (${why}) — back to pending for on-chain verification.`,
      }) as { reopened: string }[] | { reopened: string };
      const reopened = Number(Array.isArray(res) ? res[0]?.reopened : res?.reopened);
      const message = reopened
        ? 'Rejection undone — the payment is pending again; click Verify next to it.'
        : 'Could not undo — the payment is not rejected on this order, or its hash now lives on another non-rejected payment.';
      setPayMsg(message);
      reloadPayments(); reloadOrder();
      return { ok: reopened > 0, message };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to undo rejection';
      setPayMsg(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };
  // the row's own Undo control: reason from its inline field, cleared on success
  const undoRejection = async (p: PaymentRow) => {
    const r = await undoRejectionWith(p, undoReason);
    if (r.ok) { setUndoingId(null); setUndoReason(''); }
  };

  // `why` is extra context for the note (an assistant proposal's evidence);
  // the row's own buttons pass none
  const reopenOnNetwork = async (p: PaymentRow, method: string, why = ''): Promise<FixResult> => {
    if (!o) return { ok: false, message: 'No order is open.' };
    setSaving(true); setPayMsg('');
    try {
      const ts = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
      const res = await doReopenNetwork({
        payment_id: p.id, order_id: o.id, method,
        note: `${ts} re-opened as pending on ${method.toUpperCase()}: hash was recorded under the wrong network (${p.method}).${why ? ` ${why} [assistant-proposed]` : ''}`,
        actor: userName,
      }) as { reopened: string }[] | { reopened: string };
      const reopened = Number(Array.isArray(res) ? res[0]?.reopened : res?.reopened);
      const message = reopened
        ? `Re-opened as pending on ${method.toUpperCase()} — click Verify next to it to confirm on-chain.`
        : 'Could not re-open — the payment is not rejected on this order, its hash may already live on another non-rejected payment, or its format does not match that network.';
      setPayMsg(message);
      reloadPayments(); reloadOrder();
      return { ok: reopened > 0, message };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to re-open payment';
      setPayMsg(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };

  // Rail correction: pushTxRefs only syncs the HASH LIST, so when a payment
  // is re-opened on the right network the push correctly reports "already
  // matches" — what's wrong upstream is the order's payment_method field.
  // The upstream values per network live in src/lib/chains.ts
  // (UPSTREAM_METHOD); BASE has none, so a base correction is refused.

  // Offered only when the evidence is unambiguous: every VERIFIED tx-hash
  // payment sits on one single network and it isn't the order's rail.
  const verifiedTxMethods = [...new Set(payments.filter(p => p.status === 'verified' && p.tx_hash).map(p => p.method))];
  const railMismatch = o && ['eth', 'sol', 'base'].includes(o.payment_rail || '')
    && verifiedTxMethods.length === 1 && verifiedTxMethods[0] !== o.payment_rail
    ? verifiedTxMethods[0] : null;

  const correctRail = async (newRail: string) => {
    if (!o) return;
    setSaving(true); setRailMsg('');
    try {
      // ONE implementation with the auto-reconcile pass
      // (src/lib/railCorrection.ts): local first — updateOrderRail re-proves
      // the evidence in its transaction — then the ordering-app push with
      // its trail lines. Every trail line it writes must also patch the
      // admin-note editor state: the editor only rehydrates on order change,
      // and a later Admin Save with stale text would overwrite the trail.
      const r = await correctOrderRail(
        { id: o.id, external_id: o.external_id, payment_rail: o.payment_rail, source: o.raw_import?.source ?? null },
        newRail,
        { settings, actor: userName, updateRail: (p) => doUpdateRail(p), appendNote: (p) => doAppendNote(p) },
      );
      for (const n of r.notes) setAdminNote(prev => n.admin_note ?? (prev ? `${prev}\n${n.line}` : n.line));
      setRailMsg(r.message);
      reloadOrder();
    } catch (e: unknown) {
      setRailMsg(e instanceof Error ? e.message : 'Failed to correct rail');
    } finally {
      setSaving(false);
    }
  };

  // Write-off: forgive a small residual shortfall (fee dust, rounding, a
  // few dollars short). The SQL caps the amount at the order's CURRENT
  // shortfall in-transaction, so a write-off can never exceed what's
  // actually missing; the value stays tracked in recon and P&L.
  const saveWriteoff = async (amountStr: string, reason: string) => {
    if (!o) return;
    const clearing = Number(amountStr) === 0;
    if (!/^\d+(?:\.\d{1,2})?$/.test(amountStr.trim())) { setWoMsg('Amount must be a number with at most 2 decimals.'); return; }
    if (!clearing && !reason.trim()) { setWoMsg('A reason is required — write-offs are audited money.'); return; }
    setSaving(true); setWoMsg('');
    try {
      const res = await doSetWriteoff({
        order_id: o.id, amount: amountStr.trim(), reason: reason.trim(), actor: userName,
      }) as { written: string }[] | { written: string };
      const written = Number(Array.isArray(res) ? res[0]?.written : res?.written);
      if (!written) {
        setWoMsg(clearing ? 'Nothing to clear.' : 'Refused — the amount exceeds what the order is actually short (or the reason is missing).');
      } else {
        setWoEditing(false); setWoAmt(''); setWoReason('');
      }
      reloadOrder();
    } catch (e: unknown) {
      setWoMsg(e instanceof Error ? e.message : 'Failed to save write-off');
    } finally {
      setSaving(false);
    }
  };

  // Comp (free product) on one line: recon then owes billed − comp value,
  // and P&L books the give-away. Validation mirrors the SQL guards so the
  // refusal message is immediate instead of a silent no-row result.
  const saveComp = async (it: ItemRow, qtyStr: string, reason: string) => {
    if (!o) return;
    const clearing = Number(qtyStr) === 0;
    if (!/^\d+(?:\.\d{1,2})?$/.test(qtyStr.trim())) { setCompMsg('Comp qty must be a number with at most 2 decimals.'); return; }
    if (Number(qtyStr) > effQty(it)) { setCompMsg(`Can't comp more than the ${effQty(it)} the customer is getting.`); return; }
    if (!clearing && !reason.trim()) { setCompMsg('A reason is required — comps are audited money.'); return; }
    setSaving(true); setCompMsg('');
    try {
      const res = await doSetComp({
        item_id: it.id, order_id: o.id, comp_qty: qtyStr.trim(), reason: reason.trim(), actor: userName,
      }) as unknown[] | null;
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) { setCompMsg('Comp refused — check the quantity and reason.'); }
      else { setCompingId(null); setCompQty(''); setCompReason(''); }
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to save comp');
    } finally {
      setSaving(false);
    }
  };

  // Direct-ship toggle: fulfillment routing only, no money — the manual
  // source sticks so imports never overwrite an operator's decision.
  const toggleDirectShip = async (it: ItemRow) => {
    if (!o) return;
    setSaving(true); setCompMsg('');
    try {
      const res = await doSetDirectShip({
        item_id: it.id, order_id: o.id, direct_ship: !it.direct_ship, actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCompMsg('Direct-ship change refused.');
      reloadItems();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to change direct-ship');
    } finally {
      setSaving(false);
    }
  };

  // Locally added items: the ordering app can be closed to item changes
  // while THIS app (what fulfillment runs from) still needs the truth.
  // Local rows survive every pull, bill on top of the upstream total, and
  // get adopted if the SKU later appears upstream.
  const addItem = async () => {
    if (!o) return;
    if (!addSku) { setAddMsg('Pick a product.'); return; }
    if (!/^\d+(?:\.\d{1,2})?$/.test(addQty.trim()) || !(Number(addQty) > 0)) { setAddMsg('Qty must be positive with at most 2 decimals.'); return; }
    setSaving(true); setAddMsg('');
    try {
      const res = await doAddLocalItem({
        order_id: o.id, group_buy_id: o.group_buy_id, sku: addSku, qty: addQty.trim(), actor: userName,
      }) as unknown[] | null;
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      if (!wrote) setAddMsg('Refused — the product is already on the order (top-ups belong in the ordering app), or the order is already FULLY shipped (a new item on a closed order needs a shipment voided/refunded first).');
      else { setAddSku(''); setAddQty(''); }
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setAddMsg(e instanceof Error ? e.message : 'Failed to add item');
    } finally {
      setSaving(false);
    }
  };

  const removeLocalItem = async (it: ItemRow) => {
    if (!o) return;
    if (!window.confirm(`Remove ${it.sku_code} × ${it.qty} (added in this app) from ${o.order_number}?`)) return;
    setSaving(true); setAddMsg('');
    try {
      const res = await doDeleteLocalItem({ order_id: o.id, item_id: it.id, actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setAddMsg('Refused — only items added in this app can be removed, only while the order has not packed/shipped, and never the last active line (cancel the order instead).');
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setAddMsg(e instanceof Error ? e.message : 'Failed to remove item');
    } finally {
      setSaving(false);
    }
  };

  // Credits (price reductions agreed with the customer — reduce due, book
  // in P&L like comps) and refunds (money returned from an overpay — reduce
  // effective received, capped server-side at the current overpay).
  type CreditRow = { id: number; amount_usd: string; reason: string; created_by: string | null; created_at: string };
  type RefundRow = { id: number; amount_usd: string; method: string; wallet_id: number | null; wallet_name: string | null; tx_ref: string | null; reason: string; created_by: string | null; created_at: string };
  const credits = rows<CreditRow>(rawCredits);
  const refunds = rows<RefundRow>(rawRefunds);
  const sheetWallets = rows<{ id: number; name: string; chain: string; active: boolean }>(rawSheetWallets);
  const reloadMoney = () => { reloadCredits(); reloadRefunds(); reloadOrder(); };

  const submitCredit = async () => {
    if (!o) return;
    if (!/^\d+(?:\.\d{1,2})?$/.test(creditAmt.trim()) || !(Number(creditAmt) > 0)) { setCrMsg('Credit must be a positive dollar amount, max 2 decimals.'); return; }
    if (!creditReason.trim()) { setCrMsg('A reason is required — credits are audited money.'); return; }
    setSaving(true); setCrMsg('');
    try {
      const res = await doAddCredit({ order_id: o.id, amount_usd: creditAmt.trim(), reason: creditReason.trim(), actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCrMsg('Credit refused — check the amount and reason.');
      else { setAddingCredit(false); setCreditAmt(''); setCreditReason(''); }
      reloadMoney();
    } catch (e: unknown) {
      setCrMsg(e instanceof Error ? e.message : 'Failed to add credit');
    } finally {
      setSaving(false);
    }
  };
  const removeCredit = async (c: CreditRow) => {
    if (!o || !window.confirm(`Remove the ${fmtUSD(c.amount_usd)} credit (“${c.reason}”)? The order will owe that much more again.`)) return;
    setSaving(true); setCrMsg('');
    try {
      await doDelCredit({ credit_id: c.id, order_id: o.id, actor: userName });
      reloadMoney();
    } catch (e: unknown) {
      setCrMsg(e instanceof Error ? e.message : 'Failed to remove credit');
    } finally {
      setSaving(false);
    }
  };
  const submitRefund = async () => {
    if (!o) return;
    if (!/^\d+(?:\.\d{1,2})?$/.test(refundAmt.trim()) || !(Number(refundAmt) > 0)) { setCrMsg('Refund must be a positive dollar amount, max 2 decimals.'); return; }
    if (!refundReason.trim()) { setCrMsg('A reason is required — refunds are audited money.'); return; }
    setSaving(true); setCrMsg('');
    try {
      const res = await doAddRefund({
        order_id: o.id, amount_usd: refundAmt.trim(), method: refundMethod,
        wallet_id: refundWallet, tx_ref: refundTxRef.trim(), reason: refundReason.trim(), actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCrMsg('Refund refused — it cannot exceed the current overpayment.');
      else { setAddingRefund(false); setRefundAmt(''); setRefundTxRef(''); setRefundReason(''); setRefundWallet(''); }
      reloadMoney();
    } catch (e: unknown) {
      setCrMsg(e instanceof Error ? e.message : 'Failed to record refund');
    } finally {
      setSaving(false);
    }
  };
  const removeRefund = async (rf: RefundRow) => {
    if (!o || !window.confirm(`Remove the ${fmtUSD(rf.amount_usd)} refund record (“${rf.reason}”)? Only do this if it was recorded by mistake — it does not move any money.`)) return;
    setSaving(true); setCrMsg('');
    try {
      await doDelRefund({ refund_id: rf.id, order_id: o.id, actor: userName });
      reloadMoney();
    } catch (e: unknown) {
      setCrMsg(e instanceof Error ? e.message : 'Failed to remove refund');
    } finally {
      setSaving(false);
    }
  };

  // Item qty edits and removals (imported rows): overrides that survive
  // pulls; billing/demand/fulfillment follow the effective quantity. Local
  // rows keep their hard-delete path.
  const saveItemQty = async (it: ItemRow) => {
    if (!o) return;
    const v = qtyEditVal.trim();
    if (v !== '' && (!/^\d+(?:\.\d{1,2})?$/.test(v) || !(Number(v) > 0))) { setCompMsg('Qty must be positive with at most 2 decimals (blank = ordering app\'s qty).'); return; }
    setSaving(true); setCompMsg('');
    try {
      const res = await doSetItemQty({ item_id: it.id, order_id: o.id, qty: v, actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCompMsg('Qty edit refused — the new quantity may be below what shipments already packed/reserved for this line (void/refund that shipment first), or the line is removed.');
      else { setQtyEditId(null); setQtyEditVal(''); }
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to edit qty');
    } finally {
      setSaving(false);
    }
  };
  // a p2collective.app order's Ops-only qty edit is undone here (back to the member's quantity); kits come off
  // through "Take kits off" instead (1790110700)
  const clearItemQty = async (it: ItemRow) => {
    if (!o) return;
    setSaving(true); setCompMsg('');
    try {
      const res = await doSetItemQty({ item_id: it.id, order_id: o.id, qty: '', actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCompMsg('Refused — a shipment already packed/reserved more of this line than the member ordered (void/refund it first), or the line is removed.');
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to undo the qty edit');
    } finally {
      setSaving(false);
    }
  };
  // "Add kits for the member": Add order filled with this order's customer, its ship-to as the storefront holds it
  // ('#'-guarded, so a ZIP keeps its leading zero) and its payment option; p2collective.app makes it an add-on
  const openAddKits = async () => {
    if (!o || addKitsBusy) return;
    setAddKitsBusy(true); setAddKitsMsg('');
    try {
      const st = firstRow<{ contact_name: string; contact_phone: string; address_line1: string; address_line2: string; city: string; state_code: string; postal_code: string }>(await doGetShipTo({ order_id: o.id }) as unknown[]);
      if (!st || !o.contact_email) { setAddKitsMsg('The order\'s ship-to or email could not be read from p2collective.app. Try again.'); return; }
      setAddKitsPrefill({
        email: o.contact_email,
        addsTo: o.order_number,
        paymentOptionId: o.storefront_payment_option_id == null ? null : Number(o.storefront_payment_option_id),
        shipTo: {
          name: st.contact_name ?? '', phone: dbText(st.contact_phone), line1: dbText(st.address_line1), line2: dbText(st.address_line2),
          city: st.city ?? '', state: st.state_code ?? '', zip: dbText(st.postal_code),
        },
      });
    } catch (e: unknown) {
      setAddKitsMsg(e instanceof Error ? e.message : 'The order\'s ship-to could not be read.');
    } finally {
      setAddKitsBusy(false);
    }
  };
  const toggleRemoved = async (it: ItemRow) => {
    if (!o) return;
    if (!it.removed_at && !window.confirm(`Remove ${it.sku_code} × ${Number(it.qty)} from ${o.order_number}?\n\nBilling, demand, and fulfillment drop it immediately; push the change to the ordering app when ready.`)) return;
    setSaving(true); setCompMsg('');
    try {
      const res = await doRemoveItem({ item_id: it.id, order_id: o.id, removed: !it.removed_at, actor: userName }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCompMsg('Refused — a shipment already packed/reserved this line (void/refund it first), or this is the last active line (cancel the order instead of emptying it).');
      reloadItems(); reloadOrder();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to change the line');
    } finally {
      setSaving(false);
    }
  };

  // Fee overrides: blank = follow the ordering app; a value wins over every
  // future pull. Recon bills the delta, so edits move what the customer owes.
  const eff = (override: string | null, base: string) => override != null ? Number(override) : Number(base);
  const openFeeEditor = () => {
    if (!o) return;
    setFeeAdmin(o.admin_fee_override_usd ?? '');
    setFeeShipping(o.shipping_fee_override_usd ?? '');
    setFeeInsurance(o.shipping_insurance_override_usd ?? '');
    setFeeTip(o.tip_override_usd ?? '');
    setFeeMsg(''); setEditingFees(true);
  };
  const saveFees = async () => {
    if (!o) return;
    for (const [label, v] of [['Admin fee', feeAdmin], ['Shipping fee', feeShipping], ['Insurance', feeInsurance], ['Tip', feeTip]] as const) {
      if (v.trim() !== '' && !/^\d+(?:\.\d{1,2})?$/.test(v.trim())) { setFeeMsg(`${label} must be a dollar amount with at most 2 decimals (blank = ordering app's value).`); return; }
    }
    setSaving(true); setFeeMsg('');
    try {
      const res = await doSetFees({
        order_id: o.id, admin_fee: feeAdmin.trim(), shipping_fee: feeShipping.trim(),
        insurance: feeInsurance.trim(), tip: feeTip.trim(), actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setFeeMsg('Refused — check the values (cancelled orders cannot be edited).');
      else setEditingFees(false);
      reloadOrder();
    } catch (e: unknown) {
      setFeeMsg(e instanceof Error ? e.message : 'Failed to save fees');
    } finally {
      setSaving(false);
    }
  };

  // Ship-to of a MANUAL order: nothing upstream holds it, so this is the
  // only place it is ever set (an imported order's address is the ordering
  // app's — the next pull would overwrite an edit). Every ship path refuses
  // an order with no street, so a manual order created without one could
  // never be packed until this was set.
  const isManualOrder = (x: OrderRow) => !x.external_id && x.raw_import?.source === 'manual';
  const openAddrEditor = () => {
    if (!o) return;
    setAddrStreet1(o.address_line1 ?? ''); setAddrStreet2(o.address_line2 ?? '');
    setAddrCity(o.city ?? ''); setAddrState(o.state_code ?? '');
    // row boundary: a digit-only ZIP can arrive as a JS number
    setAddrZip(o.postal_code == null ? '' : String(o.postal_code));
    setAddrMsg(''); setAddrAck(null); setEditingAddr(true);
  };
  // ackIds: the live boxes the operator confirmed after the server named
  // them — a label already made for the current address stays on its box
  const saveAddress = async (ackIds = '') => {
    if (!o) return;
    if (!addrStreet1.trim() || !addrCity.trim()) { setAddrMsg('Street and city are required.'); return; }
    if (!/^[A-Za-z]{2}$/.test(addrState.trim())) { setAddrMsg('State must be the 2-letter code (e.g. TX).'); return; }
    if (!/^\d{5}(?:-\d{4})?$/.test(addrZip.trim())) { setAddrMsg('ZIP must be 5 digits, or ZIP+4 (12345-6789).'); return; }
    setSaving(true); setAddrMsg(''); setAddrAck(null);
    try {
      const row = firstRow<{ id: string | null; refused: string | null; boxes: { id: number; carrier: string | null; tracking: string; unsettled: boolean }[] | null }>(
        await doSetAddress({
          order_id: o.id, street1: addrStreet1.trim(), street2: addrStreet2.trim(),
          city: addrCity.trim(), state: addrState.trim(), zip: addrZip.trim(),
          ack_box_ids: ackIds, actor: userName,
        }) as unknown[]);
      const boxes = (row?.boxes || []).map(b => ({ ...b, tracking: dbText(b.tracking) }));
      if (row?.id) setEditingAddr(false);
      else if (row?.refused === 'boxes') setAddrAck(boxes);
      else if (row?.refused === 'purchase') {
        setAddrMsg(`A label purchase on box ${boxes.filter(b => b.unsettled).map(b => `#${b.id}`).join(', ')} hasn't settled — finish it, or verify there's no label, in the Ship dialog first. Then change the address.`);
      } else if (row?.refused === 'order') setAddrMsg('Refused — only a manual order that is not cancelled or refunded takes an address here.');
      else setAddrMsg('Refused — check the address and try again.');
      reloadOrder();
    } catch (e: unknown) {
      setAddrMsg(e instanceof Error ? e.message : 'Failed to save the address');
    } finally {
      setSaving(false);
    }
  };

  // Push local CHANGES — added items AND fee overrides — into the ordering
  // app's order record. The storefront being closed doesn't block this: it's
  // a direct entity write, same as the rail/tx-ref pushes. Read-merge-write
  // at click time; items already upstream and fees already matching are
  // skipped (retry-safe); the upstream subtotal/total move by the pushed
  // value so the next pull adopts the items and retires matching fee
  // overrides. Standing rules: local audit trail BEFORE the upstream
  // mutation, full-postcondition verification on error.
  const FEE_PUSH_MAP = [
    { field: 'admin_fee', label: 'admin fee', override: 'admin_fee_override_usd' },
    { field: 'shipping_fee', label: 'shipping fee', override: 'shipping_fee_override_usd' },
    { field: 'shipping_insurance_fee', label: 'insurance', override: 'shipping_insurance_override_usd' },
    { field: 'tip', label: 'tip', override: 'tip_override_usd' },
  ] as const;
  // the push builds from this sheet's React state, which can be stale when
  // the OTHER admin edits the same order: after every confirm, the local DB
  // state is re-read and compared on exactly the fields the push consumes —
  // any mismatch aborts, mirroring the upstream drift check on the local side
  const localItemsProj = (list: ItemRow[]) => JSON.stringify(list
    .map(i => [i.id, i.item_source, Number(i.qty), i.qty_override, i.removed_at ? 1 : 0, i.product_external_id, Number(i.unit_price_usd), i.direct_ship ? 1 : 0])
    .sort((a, b) => Number(a[0]) - Number(b[0])));
  const localOrderProj = (x: OrderRow) => JSON.stringify([
    x.admin_fee_override_usd, x.shipping_fee_override_usd, x.shipping_insurance_override_usd,
    x.tip_override_usd, x.total_usd, x.subtotal_usd, x.processor_fee_usd, x.external_id,
  ]);
  const localStateFresh = async () => {
    if (!o) return false;
    const freshItems = rows<ItemRow>(await fetchFreshItems({ order_id: o.id }) as unknown[]);
    const freshOrder = firstRow<OrderRow>(await fetchFreshOrder({ order_id: o.id }) as unknown[]);
    return !!freshOrder && localItemsProj(freshItems) === localItemsProj(items) && localOrderProj(freshOrder) === localOrderProj(o);
  };

  const pushChanges = async () => {
    if (!o || !o.external_id) return;
    const ts = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
    const locals = items.filter(i => i.item_source === 'local');
    const unsynced = locals.filter(i => !i.product_external_id);
    if (unsynced.length > 0) {
      setAddMsg(`Cannot push: ${unsynced.map(i => i.sku_code).join(', ')} ${unsynced.length === 1 ? 'has' : 'have'} no ordering-app product id — pull products on the Products → Ordering app tab first.`);
      return;
    }
    setSaving(true); setAddMsg('');
    try {
      const cfg = { appId: settings.base44_app_id || B44_DEFAULT_APP_ID, token: settings.base44_token || '' };
      const b44 = await getB44Order(cfg, o.external_id);
      const upstreamIds = new Set((b44.items || []).map(x => String(x.product_id || '')));
      const upstreamQty = new Map((b44.items || []).map(x => [String(x.product_id || ''), Number(x.quantity ?? 0)]));
      const upstreamPrice = new Map((b44.items || []).map(x => [String(x.product_id || ''), Number(x.price ?? 0)]));
      const toAdd = locals.filter(i => !i.removed_at && !upstreamIds.has(String(i.product_external_id)));
      // qty edits on imported rows where upstream still disagrees; deltas
      // priced at the UPSTREAM item's own price so its totals stay internally
      // consistent
      const qtyEdits = items.filter(i => i.item_source === 'import' && !i.removed_at && i.qty_override != null
        && i.product_external_id && upstreamIds.has(String(i.product_external_id))
        && Math.round(Number(i.qty_override) * 100) !== Math.round((upstreamQty.get(String(i.product_external_id)) || 0) * 100));
      // locally-removed rows the ordering app still carries
      const removals = items.filter(i => i.removed_at != null
        && i.product_external_id && upstreamIds.has(String(i.product_external_id)));
      // fee overrides that differ from what upstream currently says
      const feeChanges = FEE_PUSH_MAP
        .map(f => ({ ...f, value: o[f.override] != null ? Number(o[f.override]) : null, current: Number(b44[f.field] ?? 0) }))
        .filter(f => f.value != null && Math.round(f.value * 100) !== Math.round(f.current * 100));
      if (toAdd.length === 0 && feeChanges.length === 0 && qtyEdits.length === 0 && removals.length === 0) {
        const hasAnyLocalState = locals.length > 0 || FEE_PUSH_MAP.some(f => o[f.override] != null)
          || items.some(i => i.qty_override != null || i.removed_at != null);
        if (!hasAnyLocalState) {
          setAddMsg('Nothing to push.');
          return;
        }
        // Items and fees match upstream — but a PARTIAL earlier push (or a
        // hand-edit of the fee fields upstream) can leave the TOTAL stale,
        // and a pull would then retire the overrides against a wrong total.
        // The expected figure is rebuilt from the upstream snapshot ITSELF
        // (items × upstream prices + upstream fees + the locally-known cash
        // processor gross-up), so it is internally consistent with the
        // upstream arrays by construction — local prices can never skew it.
        const expectedSubtotal = Math.round((b44.items || [])
          .reduce((s, x) => s + Number(x.quantity ?? 0) * Number(x.price ?? 0), 0) * 100) / 100;
        const upstreamFees = FEE_PUSH_MAP.reduce((s, f) => s + Number(b44[f.field] ?? 0), 0);
        // split-kit fees live inside the upstream total but NOT in its named
        // fee fields — without this term a correct split-order total would
        // read as drift and get "repaired" $5 low
        const expectedTotal = Math.round((expectedSubtotal + upstreamFees + Number(o.processor_fee_usd || 0) + Number(o.split_fee_usd || 0)) * 100) / 100;
        if (Math.round(Number(b44.total || 0) * 100) !== Math.round(expectedTotal * 100)) {
          if (!window.confirm(`The ordering app's items and fees match, but its TOTAL is ${fmtUSD(Number(b44.total || 0))} where ${fmtUSD(expectedTotal)} is expected (a partial earlier push, or an upstream edit).\n\nRepair the upstream total to ${fmtUSD(expectedTotal)}?`)) {
            setAddMsg('Upstream total left as-is — do NOT pull until it is fixed, or the fee edits will retire against the wrong total.');
            return;
          }
          // same discipline as the main push: the confirm is an unbounded
          // wait — re-read BOTH sides and abort on any drift in what this
          // PUT reads or overwrites before touching upstream
          if (!(await localStateFresh())) {
            setAddMsg('This order changed in this app while you were confirming — nothing was repaired. Review the refreshed order and retry.');
            reloadItems(); reloadOrder();
            return;
          }
          const freshR = await getB44Order(cfg, o.external_id);
          const repairDrifted = JSON.stringify(freshR.items || []) !== JSON.stringify(b44.items || [])
            || Number(freshR.subtotal || 0) !== Number(b44.subtotal || 0)
            || Number(freshR.total || 0) !== Number(b44.total || 0)
            || String(freshR.notes || '') !== String(b44.notes || '')
            || FEE_PUSH_MAP.some(f => Number(freshR[f.field] ?? 0) !== Number(b44[f.field] ?? 0));
          if (repairDrifted) {
            setAddMsg('The ordering app order changed while you were confirming — nothing was repaired. Re-check the order and retry.');
            return;
          }
          const repairLine = `${ts} repairing the ordering app's total: ${fmtUSD(Number(b44.total || 0))} → ${fmtUSD(expectedTotal)} (items/fees already matched).`;
          const repairRes = await doAppendNote({
            order_id: o.id, note: repairLine, actor: userName,
            detail: JSON.stringify({ total_repair: true, from: Number(b44.total || 0), to: expectedTotal }),
          }) as { admin_note: string }[] | { admin_note: string };
          setAdminNote(prev => (Array.isArray(repairRes) ? repairRes[0]?.admin_note : repairRes?.admin_note) ?? (prev ? `${prev}\n${repairLine}` : repairLine));
          const upRepairLine = `${ts} total corrected to $${expectedTotal.toFixed(2)} by SND GB Ops.`;
          let repErrMsg: string | null = null;
          try {
            await updateB44Order(cfg, o.external_id, {
              subtotal: expectedSubtotal,
              total: expectedTotal,
              notes: b44.notes ? `${b44.notes}\n${upRepairLine}` : upRepairLine,
            });
          } catch (repErr: unknown) {
            repErrMsg = repErr instanceof Error ? repErr.message : 'unknown error';
          }
          // verify on EVERY outcome, not just thrown errors
          let repLanded = false;
          try {
            const after = await getB44Order(cfg, o.external_id);
            repLanded = Math.round(Number(after.total || 0) * 100) === Math.round(expectedTotal * 100)
              && Math.round(Number(after.subtotal || 0) * 100) === Math.round(expectedSubtotal * 100)
              && String(after.notes || '').includes(upRepairLine);
          } catch { /* keep false */ }
          if (!repLanded) {
            const failLine = `${ts} total repair ${repErrMsg ? `error (${repErrMsg})` : 'did not verify after an apparently-successful write'} — check the ordering app and do NOT pull until its total is fixed.`;
            try {
              const failRes = await doAppendNote({ order_id: o.id, note: failLine, actor: userName, detail: JSON.stringify({ total_repair_error: true, landed: false, push_error: repErrMsg }) }) as { admin_note: string }[] | { admin_note: string };
              setAdminNote(prev => (Array.isArray(failRes) ? failRes[0]?.admin_note : failRes?.admin_note) ?? (prev ? `${prev}\n${failLine}` : failLine));
            } catch { /* surfaced below */ }
            setAddMsg('Total repair failed or did not verify — check the ordering app and do NOT pull until its total is fixed.');
            return;
          }
          setAddMsg('Upstream total repaired and verified. Run a pull — badges and edit markers clear automatically.');
          return;
        }
        setAddMsg('The ordering app already matches — run a pull and the badges/edit markers will clear automatically.');
        return;
      }
      const addValue = Math.round(toAdd.reduce((s, i) => s + effQty(i) * Number(i.unit_price_usd), 0) * 100) / 100;
      const editsDelta = Math.round(qtyEdits.reduce((s, i) => {
        const pid = String(i.product_external_id);
        return s + (Number(i.qty_override) - (upstreamQty.get(pid) || 0)) * (upstreamPrice.get(pid) || 0);
      }, 0) * 100) / 100;
      const removalsDelta = Math.round(removals.reduce((s, i) => {
        const pid = String(i.product_external_id);
        return s - (upstreamQty.get(pid) || 0) * (upstreamPrice.get(pid) || 0);
      }, 0) * 100) / 100;
      // removing a split (half-kit) line also releases its charged split
      // fee: the fee lives in the upstream TOTAL (not the subtotal), so it
      // gets its own delta term. Whole<->half transitions are refused
      // locally, so removals are the only path that moves a fee.
      const splitFeeDelta = Math.round(removals.reduce((s, i) => s - Number(i.split_fee_usd || 0), 0) * 100) / 100;
      const feeDelta = Math.round(feeChanges.reduce((s, f) => s + (f.value! - f.current), 0) * 100) / 100;
      const itemsSummary = [
        toAdd.map(i => `add ${i.sku_code} × ${effQty(i)}`).join(', '),
        qtyEdits.map(i => `${i.sku_code} qty ${upstreamQty.get(String(i.product_external_id))} → ${Number(i.qty_override)}`).join(', '),
        removals.map(i => `remove ${i.sku_code} × ${upstreamQty.get(String(i.product_external_id))}${Number(i.split_fee_usd || 0) > 0 ? ` (releases ${fmtUSD(i.split_fee_usd)} split fee)` : ''}`).join(', '),
      ].filter(Boolean).join('; ');
      const feesSummary = feeChanges.map(f => `${f.label} ${fmtUSD(f.current)} → ${fmtUSD(f.value!)}`).join(', ');
      const summary = [itemsSummary, feesSummary].filter(Boolean).join('; ');
      const productDelta = Math.round((addValue + editsDelta + removalsDelta) * 100) / 100;
      const totalDelta = Math.round((productDelta + feeDelta + splitFeeDelta) * 100) / 100;
      // an order can't exist upstream with zero items — removing everything
      // is a cancellation, which has its own flow
      const removedIds = new Set(removals.map(i => String(i.product_external_id)));
      if ((b44.items || []).every(x => removedIds.has(String(x.product_id || ''))) && toAdd.length === 0) {
        setAddMsg('This would remove every item from the upstream order — cancel the order instead of pushing an empty item list.');
        return;
      }
      if (!window.confirm(`Push to the ordering app order ${o.order_number}?\n\n${summary}\n\nUpstream total ${totalDelta >= 0 ? 'increases' : 'decreases'} by ${fmtUSD(Math.abs(totalDelta))}.`)) return;

      // The confirm dialog is an unbounded wait between read and write — a
      // PUT built on a stale snapshot would silently erase any upstream
      // change made meanwhile. Re-read BOTH sides after the confirm: the
      // local DB (the other admin may have changed the very edits this push
      // carries) and the upstream order; abort on any drift.
      if (!(await localStateFresh())) {
        setAddMsg('This order changed in this app while you were confirming — nothing was pushed. Review the refreshed order and retry.');
        reloadItems(); reloadOrder();
        return;
      }
      const fresh = await getB44Order(cfg, o.external_id);
      const drifted = JSON.stringify(fresh.items || []) !== JSON.stringify(b44.items || [])
        || Number(fresh.subtotal || 0) !== Number(b44.subtotal || 0)
        || Number(fresh.total || 0) !== Number(b44.total || 0)
        || String(fresh.notes || '') !== String(b44.notes || '')
        || FEE_PUSH_MAP.some(f => Number(fresh[f.field] ?? 0) !== Number(b44[f.field] ?? 0));
      if (drifted) {
        setAddMsg('The ordering app order changed while you were confirming — nothing was pushed. Re-check the order and retry.');
        return;
      }

      const pushingLine = `${ts} pushing changes to the ordering app: ${summary} (total ${totalDelta >= 0 ? '+' : '−'}${fmtUSD(Math.abs(totalDelta))}).`;
      const pushingRes = await doAppendNote({
        order_id: o.id, note: pushingLine, actor: userName,
        detail: JSON.stringify({ changes_push: true, skus: toAdd.map(i => i.sku_code), fees: feeChanges.map(f => f.field), total_delta_usd: totalDelta }),
      }) as { admin_note: string }[] | { admin_note: string };
      setAdminNote(prev => (Array.isArray(pushingRes) ? pushingRes[0]?.admin_note : pushingRes?.admin_note) ?? (prev ? `${prev}\n${pushingLine}` : pushingLine));

      const editedQtyByPid = new Map(qtyEdits.map(i => [String(i.product_external_id), Number(i.qty_override)]));
      const newItems = [
        ...(b44.items || [])
          .filter(x => !removedIds.has(String(x.product_id || '')))
          .map(x => editedQtyByPid.has(String(x.product_id || ''))
            ? { ...x, quantity: editedQtyByPid.get(String(x.product_id || '')) }
            : x),
        ...toAdd.map(i => ({
          product_id: i.product_external_id,
          product_name: i.product_name || i.sku_code,
          price: Number(i.unit_price_usd),
          quantity: effQty(i),
          shipped_date: null,
          vendor_paid: false,
          coa_link: null,
          wants_direct_ship: i.direct_ship || null,
          direct_ship_threshold: null,
        })),
      ];
      const upLine = `${ts} order updated by SND GB Ops (ordering closed): ${summary} (total ${totalDelta >= 0 ? '+' : '−'}$${Math.abs(totalDelta).toFixed(2)}).`;
      const newSubtotal = Math.round((Number(b44.subtotal || 0) + productDelta) * 100) / 100;
      const newTotal = Math.round((Number(b44.total || 0) + totalDelta) * 100) / 100;
      const feeFields = Object.fromEntries(feeChanges.map(f => [f.field, f.value]));
      let pushErrMsg: string | null = null;
      try {
        await updateB44Order(cfg, o.external_id, {
          items: newItems,
          ...feeFields,
          subtotal: newSubtotal,
          total: newTotal,
          notes: b44.notes ? `${b44.notes}\n${upLine}` : upLine,
        });
      } catch (pushErr: unknown) {
        pushErrMsg = pushErr instanceof Error ? pushErr.message : 'unknown error';
      }
      // verify the FULL intended postcondition on EVERY outcome — a 2xx that
      // partially applied or normalized fields away must never read as
      // success and send the operator to a pull that retires markers wrongly
      let landed = false;
      let outcome = 'outcome UNKNOWN — check the ordering app before retrying';
      try {
        const after = await getB44Order(cfg, o.external_id);
        const afterIds = new Set((after.items || []).map(x => String(x.product_id || '')));
        const afterQty = new Map((after.items || []).map(x => [String(x.product_id || ''), Number(x.quantity ?? 0)]));
        const afterPrice = new Map((after.items || []).map(x => [String(x.product_id || ''), Number(x.price ?? 0)]));
        // added rows verify qty AND price — an upstream normalization that
        // kept the row but changed either would adopt wrong demand/money
        const itemsOk = toAdd.every(i => afterIds.has(String(i.product_external_id))
            && Math.round((afterQty.get(String(i.product_external_id)) || 0) * 100) === Math.round(effQty(i) * 100)
            && Math.round((afterPrice.get(String(i.product_external_id)) || 0) * 100) === Math.round(Number(i.unit_price_usd) * 100))
          && qtyEdits.every(i => Math.round((afterQty.get(String(i.product_external_id)) || 0) * 100) === Math.round(Number(i.qty_override) * 100))
          && removals.every(i => !afterIds.has(String(i.product_external_id)));
        const feesOk = feeChanges.every(f => Math.round(Number(after[f.field] ?? 0) * 100) === Math.round(f.value! * 100));
        const noteOk = String(after.notes || '').includes(upLine);
        // the totals ARE the money invariant: changes landing without the
        // adjusted subtotal/total would converge on the next pull against
        // a stale total and misbill — never call that landed
        const totalsOk = Math.round(Number(after.subtotal || 0) * 100) === Math.round(newSubtotal * 100)
          && Math.round(Number(after.total || 0) * 100) === Math.round(newTotal * 100);
        landed = itemsOk && feesOk && noteOk && totalsOk;
        outcome = landed ? 'verified upstream (items + fees + totals + note)'
          : (itemsOk && feesOk && !totalsOk) ? `PARTIAL: items/fees are upstream but subtotal/total do NOT match the intended ${fmtUSD(newSubtotal)}/${fmtUSD(newTotal)} — fix the totals upstream manually BEFORE the next pull, or it will import a wrong total`
          : (itemsOk && feesOk) ? 'PARTIAL: items, fees, and totals are upstream but the note is missing — add the note upstream manually'
          : 'upstream is unchanged or partially changed — check the ordering app, then retry the push';
      } catch { /* keep UNKNOWN */ }
      if (!landed) {
        const failLine = `${ts} changes push ${pushErrMsg ? `error (${pushErrMsg})` : 'verification failed after an apparently-successful write'} — ${outcome}.`;
        let noted = false;
        try {
          const failRes = await doAppendNote({ order_id: o.id, note: failLine, actor: userName, detail: JSON.stringify({ changes_push_error: true, landed, push_error: pushErrMsg }) }) as { admin_note: string }[] | { admin_note: string };
          setAdminNote(prev => (Array.isArray(failRes) ? failRes[0]?.admin_note : failRes?.admin_note) ?? (prev ? `${prev}\n${failLine}` : failLine));
          noted = true;
        } catch { /* surfaced below */ }
        setAddMsg(`Ordering app push ${pushErrMsg ? 'failed' : 'did not verify'} (${outcome}).${noted ? '' : ' The audit note ALSO failed to write — record this manually.'}`);
        return;
      }
      setAddMsg('Pushed and verified. Run a pull — added items adopt, qty and fee edits retire, and removed lines clear automatically.');
    } catch (e: unknown) {
      setAddMsg(e instanceof Error ? e.message : 'Failed to push changes');
    } finally {
      setSaving(false);
    }
  };

  // Per-LINE vendor-shipped state: two direct SKUs (possibly from different
  // vendors) complete separately — the fulfillment tab's bulk button covers
  // the everything-shipped case.
  const markLineDirectFulfilled = async (it: ItemRow, fulfilled: boolean) => {
    if (!o) return;
    setSaving(true); setCompMsg('');
    try {
      const res = await doMarkDirectFulfilled({
        order_id: o.id, item_id: String(it.id), expected_ids: '', expected_qty: '', fulfilled,
        vendor_carrier: '', vendor_tracking: '', actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) setCompMsg('Nothing to change on that line.');
      reloadItems();
    } catch (e: unknown) {
      setCompMsg(e instanceof Error ? e.message : 'Failed to update vendor-shipped state');
    } finally {
      setSaving(false);
    }
  };

  const recordCashPayment = async () => {
    if (!o) return;
    const amt = Number(cashAmt);
    if (!(amt > 0)) { setCashMsg('Amount must be positive.'); return; }
    setSaving(true); setCashMsg('');
    try {
      // Same atomic action as the recon manual tab: resolves by campaign +
      // order number, refuses cancelled/refunded, audited.
      const res = await doCashPay({
        group_buy_id: o.group_buy_id, order_number: o.order_number, method: cashMethod,
        tx_hash: '', receipt_ref: cashRef, amount_usd: amt, notes: '', actor: userName,
      }) as { inserted: string }[] | { inserted: string };
      const inserted = Number(Array.isArray(res) ? res[0]?.inserted : res?.inserted);
      if (!inserted) { setCashMsg('Could not record — the order may be cancelled/refunded.'); }
      else { setCashAmt(''); setCashRef(''); setCashMsg('Recorded — counts as received immediately.'); }
      reloadPayments(); reloadOrder();
    } catch (e: unknown) {
      setCashMsg(e instanceof Error ? e.message : 'Failed to record payment');
    } finally {
      setSaving(false);
    }
  };

  const rejectPaymentWith = async (p: PaymentRow, reason: string): Promise<FixResult> => {
    const why = reason.trim();
    if (!why) { const message = 'A reason is required — rejections are audited.'; setPayMsg(message); return { ok: false, message }; }
    setSaving(true); setPayMsg('');
    try {
      // Guarded by the status AND network this row showed when Reject was
      // clicked — if the verifier changed it mid-flight, or it was re-opened
      // on another chain, nothing is written and the fresh state is
      // reloaded for a deliberate second look.
      const res = await doPayStatus({
        payment_id: p.id, status: 'rejected', amount_usd: 0,
        notes: why, actor: userName, expected_status: p.status, expected_method: p.method,
      }) as unknown[] | null;
      const wrote = Array.isArray(res) ? res.length > 0 : !!res;
      const message = wrote
        ? 'Rejected — it no longer counts toward this order.'
        : 'This payment changed while you were looking at it (verified, or moved to another network) — review the fresh state before rejecting.';
      if (!wrote) setPayMsg(message);
      reloadPayments(); reloadOrder();
      return { ok: wrote, message };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to reject payment';
      setPayMsg(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };
  // the row's own Reject control: reason from its inline field, cleared on success
  const rejectPayment = async (p: PaymentRow) => {
    const r = await rejectPaymentWith(p, rejectReason);
    if (r.ok) { setRejectingId(null); setRejectReason(''); }
  };

  const addHashWith = async (method: string, raw: string): Promise<FixResult> => {
    if (!o) return { ok: false, message: 'No order is open.' };
    const h = normalizeTxHash(method, raw);
    if (!h) { const message = `That doesn't look like a valid ${method.toUpperCase()} transaction hash (bare hash or explorer URL).`; setPayMsg(message); return { ok: false, message }; }
    setSaving(true); setPayMsg('');
    try {
      const res = await doAddHash({ order_id: o.id, method, tx_hash: h, actor: userName }) as { inserted: string }[] | { inserted: string };
      const inserted = Number(Array.isArray(res) ? res[0]?.inserted : res?.inserted);
      const message = inserted
        ? 'Added as pending — click Verify next to it to confirm on-chain.'
        : 'That hash is already recorded on a non-rejected payment — or was rejected on this very order.';
      setPayMsg(message);
      reloadPayments();
      return { ok: inserted > 0, message };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to add hash';
      setPayMsg(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };
  // the sheet's own Add control: hash and network from its fields, cleared on success
  const addHash = async () => {
    const r = await addHashWith(newHashMethod, newHash);
    if (r.ok) setNewHash('');
  };

  const pushTxRefs = async () => {
    if (!o?.external_id) return;
    setPushing(true); setPushMsg('');
    try {
      const cfg = { appId: settings.base44_app_id || B44_DEFAULT_APP_ID, token: settings.base44_token || '' };
      // Read the local ref state from the DB at push time — never from this
      // render's payments array, which can lag a just-completed reject/add.
      const res = await doGetTxRefs({ order_id: o.id }) as { refs: string; rejected_refs: string }[] | { refs: string; rejected_refs: string };
      const row = Array.isArray(res) ? res[0] : res;
      const local = (row?.refs ?? '').split('|').map(s => s.trim()).filter(Boolean);
      // Canonical comparison (EVM hashes lowercase) so a checksum-cased copy
      // upstream still matches the locally stored form; SOL stays verbatim.
      const rejected = new Set((row?.rejected_refs ?? '').split('|').map(s => canonicalTxRef(s)).filter(Boolean));
      // Read-merge-write, not last-writer-wins: keep every upstream entry we
      // didn't explicitly reject (a ref added in the ordering app since the
      // last pull must survive this push), then append our refs not present.
      const remote = await getB44Order(cfg, o.external_id);
      const upstream = String(remote.transaction_hashtags || '').split('|').map(s => s.trim()).filter(Boolean);
      const removed = upstream.filter(u => rejected.has(canonicalTxRef(u)));
      const kept = upstream.filter(u => !rejected.has(canonicalTxRef(u)));
      const keptSet = new Set(kept.map(canonicalTxRef));
      const added = local.filter(h => !keptSet.has(canonicalTxRef(h)));
      if (removed.length === 0 && added.length === 0) {
        setPushMsg('Upstream already matches — nothing pushed, no note added.');
        return;
      }
      const merged = [...kept, ...added];
      // Every upstream mutation leaves a local trail. The note is written
      // BEFORE the PUT: a note for a push that then fails is visible and gets
      // a follow-up failure line, whereas a push without a note would be an
      // invisible upstream mutation — the exact thing the trail exists for.
      const ts = () => `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
      const parts = [
        removed.length ? `removed ${removed.map(h => shortHash(h)).join(', ')}` : '',
        added.length ? `added ${added.map(h => shortHash(h)).join(', ')}` : '',
        `kept ${kept.length} upstream ref(s)`,
      ].filter(Boolean).join('; ');
      const note = `${ts()} ${userName} pushed tx refs to ordering app: ${parts}.`;
      const syncNote = (line: string, dbNote: string | undefined) => {
        // Pristine editor follows the DB; a dirty draft gets the trail line
        // appended so a later manual save can't erase it.
        setAdminNote(prev => {
          const pristine = prev === (o.admin_note || '');
          if (pristine && typeof dbNote === 'string') return dbNote;
          if (prev.includes(line)) return prev; // retries must not duplicate trail lines
          return prev ? `${prev}\n${line}` : line;
        });
      };
      const noteRes = await doAppendNote({
        order_id: o.id, note, actor: userName,
        detail: JSON.stringify({ removed, added, kept_count: kept.length, pushed: merged }),
      }) as { admin_note: string }[] | { admin_note: string };
      const writtenNote = Array.isArray(noteRes) ? noteRes[0]?.admin_note : noteRes?.admin_note;
      if (typeof writtenNote !== 'string') {
        throw new Error('Could not write the admin-note trail entry — upstream NOT pushed.');
      }
      syncNote(note, writtenNote);
      // Mirror the correction note into the ordering app's own notes field,
      // in the SAME PUT as the ref list (one atomic upstream write). Append
      // to whatever is upstream already; skip if this exact line is present.
      const upstreamNotes = String(remote.notes || '');
      const mirroredNotes = upstreamNotes.includes(note)
        ? upstreamNotes
        : (upstreamNotes ? `${upstreamNotes}\n${note}` : note);
      try {
        await updateB44Order(cfg, o.external_id, { transaction_hashtags: merged.join(' | '), notes: mirroredNotes });
      } catch (pushErr: unknown) {
        // A thrown PUT is not proof the write didn't land (timeouts can follow
        // acceptance). Verify by re-reading upstream before asserting anything.
        let outcome = 'outcome UNKNOWN — could not re-check upstream; verify manually before retrying';
        try {
          const check = await getB44Order(cfg, o.external_id);
          const nowSet = new Set(String(check.transaction_hashtags || '').split('|').map(s => canonicalTxRef(s.trim())).filter(Boolean));
          const wantSet = new Set(merged.map(h => canonicalTxRef(h)));
          const same = nowSet.size === wantSet.size && [...wantSet].every(h => nowSet.has(h));
          outcome = same
            ? 'verified: the push actually LANDED despite the error — the line above IS in effect'
            : 'verified: upstream unchanged — the line above did not take effect';
        } catch { /* keep UNKNOWN */ }
        const failLine = `${ts()} push error (${pushErr instanceof Error ? pushErr.message : 'unknown error'}) — ${outcome}.`;
        try {
          const failRes = await doAppendNote({ order_id: o.id, note: failLine, actor: userName, detail: JSON.stringify({ push_error: true, outcome }) }) as { admin_note: string }[] | { admin_note: string };
          syncNote(failLine, Array.isArray(failRes) ? failRes[0]?.admin_note : failRes?.admin_note);
        } catch { /* the visible error below still tells the operator */ }
        throw pushErr;
      }
      reloadOrder();
      setPushMsg(`Pushed ${merged.length} tx ref(s) (${removed.length} removed, ${added.length} added) — noted locally and in the ordering app's notes.`);
    } catch (e: unknown) {
      setPushMsg(e instanceof Error ? e.message : 'Push failed');
    } finally {
      setPushing(false);
    }
  };

  const save = async () => {
    if (!o) return;
    setSaving(true); setError('');
    try {
      await doUpdate({ order_id: o.id, status, hold_shipping: hold, admin_note: adminNote, actor: userName });
      reloadOrder();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const saveOverrideWith = async (amt: number, reason: string): Promise<FixResult> => {
    if (!o) return { ok: false, message: 'No order is open.' };
    if (!(amt >= 0) || !reason.trim()) {
      const message = 'Override needs an amount and a reason — overrides are audited.';
      setError(message);
      return { ok: false, message };
    }
    setSaving(true); setError('');
    try {
      await doOverride({ order_id: o.id, amount_usd: amt, reason: reason.trim(), created_by: userName });
      reloadOrder();
      return { ok: true, message: `Override saved — the order now counts ${fmtUSD(amt)} as its TOTAL received.` };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to save override';
      setError(message);
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };
  // the admin section's own Override control: amount and reason from its fields, cleared on success
  const saveOverride = async () => {
    const r = await saveOverrideWith(Number(overrideAmt), overrideReason);
    if (r.ok) { setOverrideAmt(''); setOverrideReason(''); }
  };

  // The assistant's proposed fixes land HERE, through the same handlers the
  // controls above call — never through a path of their own. The payment is
  // looked up in the sheet's CURRENT list (a proposal names an id the model
  // read from the facts; one that changed status since is refused by the
  // handler's own guard), and only this order's payments qualify. The
  // operator-confirmed reason carries an [assistant-proposed] marker into
  // the note the control writes; the dialog audits the apply separately.
  const applyAssistantFix = async (fix: ProposedFix): Promise<FixResult> => {
    if (!o) return { ok: false, message: 'No order is open.' };
    const reason = `${fix.reason.trim()} [assistant-proposed]`;
    const payment = fix.payment_id == null ? undefined : payments.find(p => Number(p.id) === fix.payment_id);
    const needsPayment = fix.kind !== 'add_hash' && fix.kind !== 'set_override';
    if (needsPayment && !payment) return { ok: false, message: `Payment #${fix.payment_id} is not on this order — nothing was changed.` };
    // the proposal was reasoned from a snapshot of this payment (status,
    // network, hash); a payment that moved since — verified by another tab,
    // re-opened, rejected — is refused here rather than acted on with stale
    // evidence, and the SQL guard below gets the status the operator saw
    if (payment) {
      if (!fix.expected) return { ok: false, message: 'This proposal carries no snapshot of the payment it names — nothing was changed. Ask again for a fresh look.' };
      const same = payment.status === fix.expected.status && payment.method === fix.expected.method && (payment.tx_hash || null) === fix.expected.tx_hash;
      if (!same) {
        return { ok: false, message: `Payment #${fix.payment_id} changed since this was proposed (it was ${fix.expected.status} on ${fix.expected.method.toUpperCase()}, it is now ${payment.status} on ${payment.method.toUpperCase()}) — nothing was changed. Ask again for a fresh look.` };
      }
    }
    switch (fix.kind) {

      case 'verify_payment':
        if (!payment || payment.status !== 'pending' || !payment.tx_hash || !['eth', 'sol', 'base'].includes(payment.method)) {
          return { ok: false, message: `Payment #${fix.payment_id} is not a pending crypto payment with a hash — only those can be verified on-chain.` };
        }
        return verifyNow(payment, fix.reason.trim());
      case 'reject_payment':
        if (!payment || payment.status === 'rejected') return { ok: false, message: `Payment #${fix.payment_id} is already rejected.` };
        return rejectPaymentWith(payment, reason);
      case 'undo_rejection':
        if (!payment || payment.status !== 'rejected') return { ok: false, message: `Payment #${fix.payment_id} is not rejected.` };
        return undoRejectionWith(payment, reason);
      case 'reopen_on_network':
        if (!payment || !fix.method) return { ok: false, message: 'A target network is required.' };
        if (payment.status !== 'rejected') return { ok: false, message: `Payment #${fix.payment_id} is not rejected — re-opening on another network applies to rejected payments only (reject it first).` };
        return reopenOnNetwork(payment, fix.method, fix.reason.trim());
      case 'add_hash':
        if (!fix.method || !fix.tx_hash) return { ok: false, message: 'A hash and its network are required.' };
        return addHashWith(fix.method, fix.tx_hash);
      case 'set_override':
        if (fix.amount_usd == null) return { ok: false, message: 'An amount is required.' };
        return saveOverrideWith(fix.amount_usd, reason);
      default:
        return { ok: false, message: 'Unknown fix kind.' };
    }
  };

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        {o && (
          <>
            <SheetHeader>
              <SheetTitle className="flex items-center gap-2">
                {/* a cancelled or refunded order has no reconciliation row: say so, never "awaiting" */}
                {o.order_number} <StatusPill value={['cancelled', 'refunded'].includes(o.status) ? o.status : (o.recon_status || 'awaiting')} />
                {isExpedited(o.ship_speed) && (
                  <span className="inline-flex items-center gap-1 rounded bg-rose-600 text-white text-[10px] font-bold px-1.5 py-0.5 uppercase tracking-wide"
                    title={`The member paid ${fmtUSD(o.expedite_fee_usd || 0)} for ${shipSpeedLabel(o.ship_speed)}; ship every box of this order by it.`}>
                    <Zap className="w-3 h-3" />{shipSpeedLabel(o.ship_speed)}
                  </span>
                )}
                <Button size="sm" variant="outline" className="ml-auto mr-6 h-7 text-xs gap-1" onClick={() => setAskOpen(true)}>
                  <Sparkles className="h-3.5 w-3.5 text-cyan-300" /> Ask
                </Button>
              </SheetTitle>
              {o.raw_import?.source === 'manual' && (
                <p className="text-xs text-amber-300">
                  Manual order — exists only in this app{o.raw_import.created_by ? ` (added by ${o.raw_import.created_by})` : ''}. Its lines are local items; it is billed at their value plus any fees set below, and no pull or paste will ever touch it.
                </p>
              )}
              {o.storefront_placed_by && (
                <StorefrontPlacedNote
                  key={o.id}
                  placedBy={o.storefront_placed_by}
                  noAccount={!!o.storefront_no_account}
                  storefrontOrderId={o.storefront_order_id == null ? null : Number(o.storefront_order_id)}
                  storefrontStatus={o.storefront_status ?? null}
                  accountNow={!!o.storefront_account_now}
                />
              )}
            </SheetHeader>
            <AskAssistant
              open={askOpen}
              onClose={() => setAskOpen(false)}
              title={`Ask about ${o.order_number}`}
              context={{
                kind: 'order',
                // the label keys the dialog's "new subject" reset — the order
                // only, so an applied fix that changes the recon status does
                // not wipe the conversation it came from (status is in facts)
                label: `order ${o.order_number}`,
                facts: orderFacts({ order: o, items, payments, credits, refunds, shipments: shipRows, campaign: selectedCampaign }),
              }}
              tools={assistantTools}
              scope={{ table: 'orders', rowPk: o.id }}
              suggestions={[
                'Why is this order in its current reconciliation state, and what are my options?',
                'Check the crypto payments on-chain and propose what to fix',
                'What happened to this order, in order?',
                'Draft an admin note summarizing where this order stands',
                'Draft a tracking email for the latest shipment',
              ]}
              onUseDraft={(t) => setAdminNote(prev => (prev ? `${prev}\n${t}` : t))}
              useDraftLabel="Add to admin note"
              onApplyFix={applyAssistantFix}
            />

            {/* section jump nav — this sheet is ~10 sections deep; blind
                scrolling on a phone was the audit's #3 finding (2026-09-10) */}
            <div className="sticky top-0 z-10 -mx-6 px-4 mt-3 bg-card/95 backdrop-blur-sm border-b flex gap-1 py-1.5 overflow-x-auto">
              {([['ods-items', 'Items'], ['ods-shipments', 'Shipments'], ['ods-payments', 'Payments'], ['ods-admin', 'Admin']] as const).map(([id, label]) => (
                <button key={id} type="button"
                  className="h-8 px-3 rounded-md text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground whitespace-nowrap"
                  onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                  {label}
                </button>
              ))}
            </div>
            <div className="space-y-5 mt-4 text-sm">
              <div>
                <div className="font-medium">{o.customer_name}</div>
                <div className="text-muted-foreground">{o.contact_email} {o.contact_phone ? `· ${o.contact_phone}` : ''} {o.discord_username ? `· ${o.discord_username}` : ''}</div>
                {o.address_line1 ? (
                  <div className="text-muted-foreground mt-1">
                    {/* a p2collective.app order's label recipient, when it is not the customer (a gift, a forwarding suite) */}
                    {o.raw_import?.source === 'storefront' && o.contact_name && o.contact_name !== o.customer_name ? `To ${o.contact_name}: ` : ''}
                    {o.address_line1}{o.address_line2 ? `, ${o.address_line2}` : ''}, {o.city}, {o.state_code} {o.postal_code}
                  </div>
                ) : (
                  <div className="text-amber-300 mt-1">
                    No ship-to address — it can't be packed or shipped until one is set{isManualOrder(o) ? '' : ' (it comes from the ordering app: fix it there, then pull)'}.
                  </div>
                )}
                {isManualOrder(o) && !['cancelled', 'refunded'].includes(o.status) && (
                  !editingAddr ? (
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] mt-1" onClick={openAddrEditor}>
                      {o.address_line1 ? 'Edit ship-to' : 'Add ship-to address'}
                    </Button>
                  ) : (
                    <div className="space-y-1.5 mt-1.5 rounded border p-2">
                      <Input placeholder="Street" value={addrStreet1} onChange={e => setAddrStreet1(e.target.value)} className="h-8 text-xs" />
                      <Input placeholder="Apt / suite · optional" value={addrStreet2} onChange={e => setAddrStreet2(e.target.value)} className="h-8 text-xs" />
                      <div className="flex flex-wrap gap-1.5">
                        <Input placeholder="City" value={addrCity} onChange={e => setAddrCity(e.target.value)} className="h-8 text-xs flex-1 min-w-[120px]" />
                        <Input placeholder="State" maxLength={2} value={addrState} onChange={e => setAddrState(e.target.value.toUpperCase())} className="h-8 text-xs w-16" />
                        <Input placeholder="ZIP" inputMode="numeric" value={addrZip} onChange={e => setAddrZip(e.target.value)} className="h-8 text-xs w-28" />
                      </div>
                      <div className="flex gap-1.5">
                        <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => saveAddress()}>Save address</Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setEditingAddr(false); setAddrAck(null); }}>Cancel</Button>
                      </div>
                      {addrAck && (
                        <div className="rounded border border-amber-400/40 p-2 space-y-1.5">
                          <p className="text-xs text-amber-300">
                            {addrAck.map(b => `Box #${b.id}${b.carrier ? ` (${b.carrier.toUpperCase()} ${b.tracking})` : ''}`).join(', ')} {addrAck.length === 1 ? 'has a label' : 'have labels'} for the current address, and a label can't be changed.
                            The new address applies only to boxes shipped from now on. If {addrAck.length === 1 ? 'that box hasn\'t' : 'one hasn\'t'} gone out yet, cancel it or refund its label in the Ship dialog instead.
                          </p>
                          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={saving}
                            onClick={() => saveAddress(addrAck.map(b => String(b.id)).join(','))}>
                            {addrAck.length === 1 ? 'That box went out — change the address' : 'Those boxes went out — change the address'}
                          </Button>
                        </div>
                      )}
                      <p className="text-[11px] text-muted-foreground">US only. A label already quoted for the old address will refuse to buy, so re-quote after changing it.</p>
                      {addrMsg && <p className="text-xs text-rose-400">{addrMsg}</p>}
                    </div>
                  )
                )}
                {/* a p2collective.app order's ship-to lives on the storefront: corrected there and here together,
                    before any box exists (1790109300); the member changes it themselves while no payment is in */}
                {o.raw_import?.source === 'storefront' && o.storefront_order_id != null
                  && o.storefront_status !== 'cancelled' && !['cancelled', 'refunded'].includes(o.status) && (
                  <StorefrontShipToEditor key={o.id} orderId={o.id} onSaved={reloadOrder} />
                )}
                {/* a p2collective.app order's direct ship is the whole order's choice, every payment of it, switched on
                    the storefront and here together (1790109800); other orders keep the per-line toggle */}
                {o.raw_import?.source === 'storefront' && o.storefront_order_id != null
                  && o.storefront_status !== 'cancelled' && !['cancelled', 'refunded'].includes(o.status) && (
                  <StorefrontDirectShip key={`ds-${o.id}`} orderId={o.id} onSaved={reloadOrder} />
                )}
                <div className="text-xs text-muted-foreground mt-1">Placed {fmtDateTime(o.placed_at)} · rail: {o.payment_rail}</div>
              </div>

              {coa && (coa.state === 'open' || coa.state === 'locked') && (
                <div className="rounded border p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase">On the COA</span>
                    <span className="text-xs text-muted-foreground">
                      {coa.state === 'locked' ? `locked for the lab ${fmtDateTime(coa.locked_at)}` : 'the member can still change it'} · <Link to="/coa-reports" className="text-cyan-300 hover:underline">COA Reports</Link>
                    </span>
                  </div>
                  {coa.display_name != null ? (
                    <div className="mt-1.5 flex items-start gap-3">
                      {coa.logo_key ? (
                        <a href={campaignMediaUrl(coa.logo_key)} target="_blank" rel="noreferrer" title="Open the 300 × 300 PNG">
                          <img src={campaignMediaUrl(coa.logo_key)} alt="Logo for the COA" className="h-12 w-12 rounded border object-contain bg-white/5" />
                        </a>
                      ) : null}
                      <div className="min-w-0">
                        <div className="font-medium break-words">{dbText(coa.display_name)}</div>
                        {coa.contact && (() => {
                          const href = coaWebsiteHref(coa.contact, coa.contact_kind);
                          return <div className="text-xs break-all">{href ? <a href={href} target="_blank" rel="noreferrer nofollow" className="text-cyan-300 hover:underline">{coa.contact}</a> : coa.contact}</div>;
                        })()}
                        {!coa.logo_key && <div className="text-xs text-muted-foreground">No logo</div>}
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-amber-300">No name or logo given yet: this COA prints plain unless the member adds them on p2collective.app.</p>
                  )}
                </div>
              )}

              {/* everything this customer ordered in the buy, across their
                  orders (Ian 2026-12-06); its own load, never in getOrder */}
              <CustomerBuyCard orderId={orderId} open={open} />

              {o.customer_note && (
                <div className="rounded border border-amber-200 bg-amber-400/5 p-2 text-amber-200">
                  <span className="text-xs font-semibold uppercase">Customer note</span>
                  <p className="mt-0.5 whitespace-pre-wrap">{o.customer_note}</p>
                </div>
              )}

              <div>
                <h3 id="ods-items" className="font-semibold mb-1 scroll-mt-14">Items</h3>
                {opsOnlyEdits && (
                  <p className="mb-1 rounded border border-amber-400/40 bg-amber-400/5 px-2 py-1 text-xs text-amber-200">
                    Lines marked edited, removed or added here were changed in Ops only. The member's order on p2collective.app still shows what they placed, and they never saw these changes. Undo them (Undo Ops-only qty, Restore, Remove the added line), then use Take kits off or Add kits, which change the member's order too.
                  </p>
                )}
                {items.map((it, itemIdx) => {
                  // finalized-shipped progress for packable lines: green =
                  // whole line shipped, amber = part of it, plain = none.
                  // Direct lines keep their own vendor chips; removed
                  // lines keep their strike-through.
                  const lineShipped = shippedByItem.get(Number(it.id)) || 0;
                  const lineEff = effQty(it);
                  const shipState = it.removed_at || it.direct_ship || !(lineShipped > 0) ? 'none'
                    : lineShipped >= lineEff ? 'full' : 'part';
                  return (
                  <div key={it.id} className={`py-0.5 ${shipState === 'full' ? 'bg-emerald-400/10 rounded px-1 -mx-1' : shipState === 'part' ? 'bg-amber-400/5 rounded px-1 -mx-1' : ''} ${itemPlacements[itemIdx] === 'under' ? 'pl-4' : ''}`}>
                    <div className="flex justify-between items-center gap-2">
                      <span className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
                        {itemPlacements[itemIdx] === 'under' && <span aria-hidden className="text-muted-foreground/70">└</span>}
                        <span className={`truncate ${it.removed_at ? 'line-through text-muted-foreground' : ''}`}>
                          {it.sku_code} × {effQty(it) || Number(it.qty)}
                          {itemPlacements[itemIdx] === 'under' && <span className="sr-only">, COA for {it.coa_for_sku}</span>}
                          {itemPlacements[itemIdx] === 'alone' && it.coa_for_sku && (
                            <span className="text-muted-foreground" title="This order has the COA but not the product it tests"> · for {it.coa_for_sku}</span>
                          )}
                          {it.qty_override != null && !it.removed_at && (
                            <span className="text-amber-300" title={`Ordering app: ${Number(it.qty)}`}> (edited)</span>
                          )}
                        </span>
                        {shipState === 'full' && (
                          <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap" title="Every unit of this line is in a finalized shipment">shipped</span>
                        )}
                        {shipState === 'part' && (
                          <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap" title={`${fmtNum(lineShipped)} of ${fmtNum(lineEff)} units are in finalized shipments — the rest is still to pack`}>{fmtNum(lineShipped)}/{fmtNum(lineEff)} shipped</span>
                        )}
                        {it.removed_at && (
                          <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                            title="Removed in this app — the ordering app still carries it until you push">
                            removed
                          </span>
                        )}
                        {Number(it.comp_qty) > 0 && (
                          <span
                            className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                            title={it.comp_reason || ''}
                          >
                            comp {Number(it.comp_qty)} · −{fmtUSD(it.comp_value_usd)}
                          </span>
                        )}
                        {it.item_source === 'local' && (
                          <span
                            className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                            title="Added in this app — not in the ordering app yet; survives pulls and bills on top of the order total"
                          >
                            added here
                          </span>
                        )}
                        {effQty(it) % 1 !== 0 && (
                          <span
                            className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                            title="Half kit — billed at half the kit price plus the split kit fee (already in the order total)"
                          >
                            split kit
                          </span>
                        )}
                        {it.direct_ship && (
                          <span
                            className={`rounded text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap ${it.direct_fulfilled_at ? 'bg-emerald-400/10 text-emerald-300' : 'bg-violet-400/10 text-violet-300'}`}
                            title={`${it.direct_ship_source === 'manual' ? 'Set manually here' : 'From the ordering app'}${it.direct_fulfilled_at ? ` · shipped ${fmtDateTime(it.direct_fulfilled_at)}` : ' · not shipped yet'}${it.direct_tracking_number ? ` · ${(it.direct_carrier || '').toUpperCase()} ${it.direct_tracking_number} (label bought via Receiving → Transfers)` : ''}`}
                          >
                            {it.direct_fulfilled_at ? 'direct ✓' : 'direct ship'}
                          </span>
                        )}
                        {it.direct_tracking_number && (
                          <span className="text-[10px] font-mono text-muted-foreground whitespace-nowrap" title="Tracking from the transfer label bought for this line">
                            {(it.direct_carrier || '').toUpperCase()} <TrackingLink carrier={it.direct_carrier} tracking={it.direct_tracking_number} />
                          </span>
                        )}
                        {!it.direct_tracking_number && it.direct_vendor_tracking && (
                          <span className="text-[10px] font-mono text-muted-foreground whitespace-nowrap" title="The vendor's tracking, entered when this line was marked vendor shipped">
                            {(it.direct_vendor_carrier || '').toUpperCase()} {String(it.direct_vendor_tracking)}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className={it.removed_at ? 'line-through text-muted-foreground' : ''}>{fmtUSD(effQty(it) * Number(it.unit_price_usd))}</span>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="sm" variant="outline" className="h-6 w-6 p-0 text-muted-foreground" disabled={saving} title="Line actions">⋯</Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="text-xs">
                            {!it.removed_at && (
                              <DropdownMenuItem onClick={() => { setCompingId(it.id); setCompQty(String(Number(it.comp_qty) || '')); setCompReason(it.comp_reason || ''); setCompMsg(''); }}>
                                {Number(it.comp_qty) > 0 ? 'Edit comp' : 'Comp'}
                              </DropdownMenuItem>
                            )}
                            {!it.removed_at && !isStorefrontOrder && (
                              <DropdownMenuItem onClick={() => { setQtyEditId(it.id); setQtyEditVal(it.qty_override ?? ''); setCompMsg(''); }}>
                                Edit qty
                              </DropdownMenuItem>
                            )}
                            {/* a p2collective.app order (1790110700): an Ops-only qty edit is only undone here; kits come
                                off on the storefront too through "Take kits off" */}
                            {!it.removed_at && isStorefrontOrder && it.qty_override != null && (
                              <DropdownMenuItem onClick={() => clearItemQty(it)} title="Changed in Ops only, so the member never saw it: back to the quantity they ordered">
                                Undo Ops-only qty
                              </DropdownMenuItem>
                            )}
                            {!it.removed_at && storefrontLive && it.item_source === 'import' && (
                              <DropdownMenuItem onClick={() => setKitRequest({ gbp: Number(it.group_buy_product_id), seq: Date.now() })}>
                                Take kits off…
                              </DropdownMenuItem>
                            )}
                            {/* a p2collective.app order switches as a whole with "Direct ship" above (1790109800):
                                a line flipped here alone would differ from the member's order on p2collective.app */}
                            {!it.removed_at && o.raw_import?.source !== 'storefront' && (
                              <DropdownMenuItem onClick={() => toggleDirectShip(it)} title="Who ships this line to the customer">
                                {it.direct_ship ? 'Ships from us' : 'Direct ship from vendor'}
                              </DropdownMenuItem>
                            )}
                            {it.direct_ship && !it.removed_at && (
                              <DropdownMenuItem onClick={() => markLineDirectFulfilled(it, !it.direct_fulfilled_at)} title="Track whether the vendor has shipped this line">
                                {it.direct_fulfilled_at ? 'Undo vendor shipped' : 'Vendor shipped'}
                              </DropdownMenuItem>
                            )}
                            {it.item_source === 'local' ? (
                              <DropdownMenuItem className="text-rose-400" onClick={() => removeLocalItem(it)}>
                                Remove
                              </DropdownMenuItem>
                            ) : it.removed_at ? (
                              <DropdownMenuItem onClick={() => toggleRemoved(it)}>
                                Restore
                              </DropdownMenuItem>
                            ) : !isStorefrontOrder ? (
                              <DropdownMenuItem className="text-rose-400" onClick={() => toggleRemoved(it)}>
                                Remove
                              </DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </span>
                    </div>
                    {qtyEditId === it.id && (
                      <Field label={`New qty · app has ${Number(it.qty)}`} hint="blank = follow the ordering app; billing and demand shift by the difference" className="mt-1">
                        <div className="flex flex-wrap gap-2 items-center">
                          <Input inputMode="numeric" value={qtyEditVal} onChange={e => setQtyEditVal(e.target.value)} className="h-7 w-28 text-xs" />
                          <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => saveItemQty(it)}>Save</Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setQtyEditId(null); setCompMsg(''); }}>Cancel</Button>
                        </div>
                      </Field>
                    )}
                    {compingId === it.id && (
                      <div className="flex flex-wrap gap-2 mt-1 items-end">
                        <Field label={`Free units · max ${effQty(it)}`}>
                          <Input inputMode="numeric" value={compQty} onChange={e => setCompQty(e.target.value)} className="h-7 w-28 text-xs" />
                        </Field>
                        <Field label="Why free? · audited" className="flex-1 min-w-40">
                          <Input value={compReason} onChange={e => setCompReason(e.target.value)} className="h-7 text-xs" />
                        </Field>
                        <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => saveComp(it, compQty || '0', compReason)}>Save</Button>
                        {Number(it.comp_qty) > 0 && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400" disabled={saving} onClick={() => saveComp(it, '0', '')}>Remove comp</Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setCompingId(null); setCompMsg(''); }}>Cancel</Button>
                      </div>
                    )}
                  </div>
                  );
                })}
                {compMsg && <p className="text-xs text-rose-400 mt-1">{compMsg}</p>}
                {isStorefrontOrder ? (
                  storefrontLive && (
                    <>
                      <div className="flex flex-wrap gap-1.5 mt-2 items-center">
                        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={saving || addKitsBusy} onClick={openAddKits}>
                          {addKitsBusy ? 'Opening…' : 'Add kits for the member…'}
                        </Button>
                        <span className="text-[11px] text-muted-foreground">An add-on payment to this order on p2collective.app, to the same ship-to: shipping and the organizer fee are charged once.</span>
                      </div>
                      {addKitsMsg && <p className="text-xs text-rose-400 mt-1">{addKitsMsg}</p>}
                      <StorefrontKitRemoval
                        orderId={o.id}
                        lines={removableLines}
                        request={kitRequest}
                        onChanged={() => { reloadItems(); reloadOrder(); reloadPayments(); }}
                        onRecordRefund={(amount, why) => {
                          setAddingRefund(true); setAddingCredit(false);
                          setRefundAmt(amount.toFixed(2));
                          setRefundMethod(['eth', 'sol', 'base'].includes(o.payment_rail || '') ? (o.payment_rail as string) : 'zelle');
                          setRefundWallet(''); setRefundTxRef(''); setRefundReason(why); setCrMsg('');
                        }}
                      />
                    </>
                  )
                ) : (<>
                <div className="flex flex-wrap gap-1.5 mt-2 items-center">
                  <Select value={addSku} onValueChange={v => { setAddSku(v); setAddMsg(''); }}>
                    <SelectTrigger className="h-7 flex-1 min-w-36 text-xs"><SelectValue placeholder="Add item…" /></SelectTrigger>
                    <SelectContent>
                      {campaignProducts.map(p => (
                        <SelectItem key={p.sku_code} value={p.sku_code}>{p.coa_for_line_id != null ? '└ ' : ''}{p.sku_code} @ {fmtUSD(p.gb_price_usd)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input placeholder="Qty" value={addQty} onChange={e => setAddQty(e.target.value)} className="h-7 w-16 text-xs" />
                  <Button size="sm" className="h-7 text-xs" disabled={saving || !addSku} onClick={addItem}>Add</Button>
                  {(localItemsUsd > 0 || feeDeltaUsd !== 0 || itemDeltaUsd !== 0) && o.external_id && (
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={saving} onClick={pushChanges}
                      title="Write added items and fee edits into the ordering app's order (works even while ordering is closed) and adjust its total to match">
                      Push changes to ordering app
                    </Button>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Added items bill on top of the order total and survive pulls; they're marked until the ordering app learns about them.
                </p>
                {addMsg && <p className="text-xs text-rose-400 mt-1">{addMsg}</p>}
                </>)}
                <Separator className="my-2" />
                <div className="space-y-0.5 text-muted-foreground">
                  <div className="flex justify-between"><span>Subtotal</span><span>{fmtUSD(o.subtotal_usd)}</span></div>
                  {(eff(o.tip_override_usd, o.tip_usd) > 0 || o.tip_override_usd != null) && (
                    <div className="flex justify-between"><span>Tip{o.tip_override_usd != null && <span className="text-amber-300" title={`Ordering app: ${fmtUSD(o.tip_usd)}`}> (edited)</span>}</span><span>{fmtUSD(eff(o.tip_override_usd, o.tip_usd))}</span></div>
                  )}
                  <div className="flex justify-between"><span>Admin fee{o.admin_fee_override_usd != null && <span className="text-amber-300" title={`Ordering app: ${fmtUSD(o.admin_fee_usd)}`}> (edited)</span>}</span><span>{fmtUSD(eff(o.admin_fee_override_usd, o.admin_fee_usd))}</span></div>
                  <div className="flex justify-between"><span>Shipping fee{o.shipping_fee_override_usd != null && <span className="text-amber-300" title={`Ordering app: ${fmtUSD(o.shipping_fee_usd)}`}> (edited)</span>}</span><span>{fmtUSD(eff(o.shipping_fee_override_usd, o.shipping_fee_usd))}</span></div>
                  {isExpedited(o.ship_speed) && (
                    <div className="text-[11px] text-rose-300 -mt-0.5">includes {fmtUSD(o.expedite_fee_usd || 0)} for {shipSpeedLabel(o.ship_speed)}</div>
                  )}
                  {(eff(o.shipping_insurance_override_usd, o.shipping_insurance_usd) > 0 || o.shipping_insurance_override_usd != null) && (
                    <div className="flex justify-between"><span>Shipping insurance{o.shipping_insurance_override_usd != null && <span className="text-amber-300" title={`Ordering app: ${fmtUSD(o.shipping_insurance_usd)}`}> (edited)</span>}</span><span>{fmtUSD(eff(o.shipping_insurance_override_usd, o.shipping_insurance_usd))}</span></div>
                  )}
                  {Number(o.split_fee_usd) > 0 && (
                    <div className="flex justify-between"><span title="Charged by the ordering app for splitting a kit — already inside the total">Split kit fee</span><span>{fmtUSD(o.split_fee_usd)}</span></div>
                  )}
                  {Number(o.processor_fee_usd) > 0 && <div className="flex justify-between"><span>Processor fee</span><span>{fmtUSD(o.processor_fee_usd)}</span></div>}
                  <div className="flex justify-between font-semibold text-foreground"><span>Total</span><span>{fmtUSD(o.total_usd)}</span></div>
                  {(localItemsUsd > 0 || feeDeltaUsd !== 0 || itemDeltaUsd !== 0 || kitCreditUsd > 0) && (
                    <>
                      {localItemsUsd > 0 && <div className="flex justify-between text-amber-300"><span>Added in this app</span><span>+{fmtUSD(localItemsUsd)}</span></div>}
                      {itemDeltaUsd !== 0 && <div className="flex justify-between text-amber-300"><span>Item edits</span><span>{itemDeltaUsd > 0 ? '+' : '−'}{fmtUSD(Math.abs(itemDeltaUsd))}</span></div>}
                      {feeDeltaUsd !== 0 && <div className="flex justify-between text-amber-300"><span>Fee edits</span><span>{feeDeltaUsd > 0 ? '+' : '−'}{fmtUSD(Math.abs(feeDeltaUsd))}</span></div>}
                      {kitCreditUsd > 0 && (
                        <div className="flex justify-between text-sky-300">
                          <span title="Kits taken off this order whose money stayed with us as the member's account credit (1790110700)">Kits taken off, kept as account credit</span>
                          <span>+{fmtUSD(kitCreditUsd)}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-semibold text-foreground"><span>Expected total</span><span>{fmtUSD(Number(o.total_usd) + localItemsUsd + feeDeltaUsd + itemDeltaUsd + kitCreditUsd)}</span></div>
                    </>
                  )}
                  <div className="pt-1">
                    {!editingFees ? (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={openFeeEditor}>Edit fees</Button>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex flex-wrap gap-1.5">
                          <Input placeholder={`Admin (${Number(o.admin_fee_usd)})`} value={feeAdmin} onChange={e => setFeeAdmin(e.target.value)} className="h-7 w-24 text-xs" />
                          <Input placeholder={`Shipping (${Number(o.shipping_fee_usd)})`} value={feeShipping} onChange={e => setFeeShipping(e.target.value)} className="h-7 w-24 text-xs" />
                          <Input placeholder={`Insurance (${Number(o.shipping_insurance_usd)})`} value={feeInsurance} onChange={e => setFeeInsurance(e.target.value)} className="h-7 w-24 text-xs" />
                          <Input placeholder={`Tip (${Number(o.tip_usd)})`} value={feeTip} onChange={e => setFeeTip(e.target.value)} className="h-7 w-24 text-xs" />
                          <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={saveFees}>Save</Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingFees(false)}>Cancel</Button>
                        </div>
                        <p className="text-[11px] text-muted-foreground">Blank = follow the ordering app. A value wins over every pull; billing shifts by the difference.</p>
                        {feeMsg && <p className="text-xs text-rose-400">{feeMsg}</p>}
                      </div>
                    )}
                  </div>
                  {Number(o.comp_usd) > 0 && (
                    <div className="flex justify-between text-emerald-300"><span>Comped items</span><span>−{fmtUSD(o.comp_usd)}</span></div>
                  )}
                  {credits.map(c => (
                    <div key={c.id} className="flex justify-between text-emerald-300 items-center gap-2">
                      <span className="truncate" title={c.reason}>Credit — {c.reason}</span>
                      <span className="flex items-center gap-1 shrink-0">
                        −{fmtUSD(c.amount_usd)}
                        <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-xs text-rose-400" disabled={saving} onClick={() => removeCredit(c)}>✕</Button>
                      </span>
                    </div>
                  ))}
                  {Number(o.writeoff_usd) > 0 && (
                    <div className="flex justify-between text-emerald-300"><span>Write-off</span><span>−{fmtUSD(o.writeoff_usd)}</span></div>
                  )}
                  {(Number(o.comp_usd) > 0 || Number(o.writeoff_usd) > 0 || credits.length > 0) && (
                    <div className="flex justify-between font-semibold text-foreground"><span>Due</span><span>{fmtUSD(o.due_usd)}</span></div>
                  )}
                  <div className="flex justify-between"><span>Received (effective)</span><span>{fmtUSD(o.effective_received_usd)}</span></div>
                  {refunds.map(rf => (
                    <div key={rf.id} className="flex justify-between text-amber-300 items-center gap-2">
                      <span className="truncate" title={`${rf.reason}${rf.tx_ref ? ` · ${rf.tx_ref}` : ''}`}>
                        Refunded ({rf.method}{rf.wallet_name ? ` · ${rf.wallet_name}` : ''}) — {rf.reason}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        −{fmtUSD(rf.amount_usd)}
                        <Button size="sm" variant="ghost" className="h-8 w-8 p-0 text-xs text-rose-400" disabled={saving} onClick={() => removeRefund(rf)}>✕</Button>
                      </span>
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2 mt-1">
                    {!addingCredit && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => { setAddingCredit(true); setAddingRefund(false); setCrMsg(''); }}>Add credit</Button>
                    )}
                    {/* post-clear overpay: recording a refund auto-clears a standing
                        write-off, which raises due by writeoff_usd — offer/prefill
                        the amount that will still be over AFTER that clear (matches
                        the server cap) */}
                    {!addingRefund && Number(o.diff_usd) + Number(o.writeoff_usd || 0) < -0.005 && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] text-amber-300 border-amber-400/40"
                        onClick={() => {
                          setAddingRefund(true); setAddingCredit(false);
                          setRefundAmt(String(-(Number(o.diff_usd) + Number(o.writeoff_usd || 0))));
                          setRefundMethod(['eth', 'sol', 'base'].includes(o.payment_rail || '') ? (o.payment_rail as string) : 'zelle');
                          setRefundWallet(''); setCrMsg('');
                        }}>
                        Record refund (over by {fmtUSD(-(Number(o.diff_usd) + Number(o.writeoff_usd || 0)))})
                      </Button>
                    )}
                  </div>
                  {addingCredit && (
                    <div className="flex flex-wrap gap-2 mt-1 items-end">
                      <Field label="Credit $">
                        <Input inputMode="decimal" value={creditAmt} onChange={e => setCreditAmt(e.target.value)} className="h-7 w-24 text-xs" />
                      </Field>
                      <Field label="Why credited? · audited" className="flex-1 min-w-40">
                        <Input value={creditReason} onChange={e => setCreditReason(e.target.value)} className="h-7 text-xs" />
                      </Field>
                      <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={submitCredit}>Save</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setAddingCredit(false); setCrMsg(''); }}>Cancel</Button>
                    </div>
                  )}
                  {addingRefund && (
                    <div className="mt-1 space-y-1.5">
                      <div className="grid gap-1.5 grid-cols-[6rem_5.5rem_1fr] items-end">
                        <Field label="Refund $">
                          <Input inputMode="decimal" value={refundAmt} onChange={e => setRefundAmt(e.target.value)} className="h-7 text-xs" />
                        </Field>
                        <Field label="Method">
                          <Select value={refundMethod} onValueChange={v => { setRefundMethod(v); setRefundWallet(''); }}>
                            <SelectTrigger className="h-7 w-full text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {/* the refund rail must match the order's rail (server-enforced) */}
                              {(['eth', 'sol', 'base'].includes(o.payment_rail || '') ? [o.payment_rail as string] : ['zelle', 'venmo', 'paypal', 'other'])
                                .map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field label="Wallet · optional">
                          <Select value={refundWallet} onValueChange={setRefundWallet}>
                            <SelectTrigger className="h-7 w-full text-xs"><SelectValue placeholder="Pick…" /></SelectTrigger>
                            <SelectContent>
                              {sheetWallets
                                .filter(w => w.active && (['eth', 'sol', 'base'].includes(refundMethod) ? w.chain === refundMethod : w.chain === 'fiat'))
                                .map(w => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </Field>
                      </div>
                      <div className="flex flex-wrap gap-1.5 items-end">
                        <Field label="Tx ref · optional" className="flex-1 min-w-32">
                          <Input value={refundTxRef} onChange={e => setRefundTxRef(e.target.value)} className="h-7 text-xs" />
                        </Field>
                        <Field label="Why refunded? · audited" className="flex-1 min-w-40">
                          <Input value={refundReason} onChange={e => setRefundReason(e.target.value)} className="h-7 text-xs" />
                        </Field>
                        <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={submitRefund}>Save</Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setAddingRefund(false); setCrMsg(''); }}>Cancel</Button>
                      </div>
                    </div>
                  )}
                  {crMsg && <p className="text-xs text-rose-400 mt-0.5">{crMsg}</p>}
                  {(Number(o.diff_usd) > 0.005 || Number(o.writeoff_usd) > 0) && (
                    <div className="mt-1">
                      {Number(o.pending_payment_count) > 0 && Number(o.writeoff_usd) === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          Write-off unavailable while {o.pending_payment_count} payment(s) are pending — verify or reject them first; a pending hash may still turn into money.
                        </p>
                      ) : !woEditing ? (
                        <div className="flex items-center gap-2">
                          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={saving}
                            onClick={() => { setWoEditing(true); setWoAmt(Number(o.writeoff_usd) > 0 ? String(Number(o.writeoff_usd)) : String(Number(o.diff_usd))); setWoReason(''); setWoMsg(''); }}>
                            {Number(o.writeoff_usd) > 0 ? 'Edit write-off' : `Write off ${fmtUSD(o.diff_usd)} short`}
                          </Button>
                          <span className="text-[10px]">forgiven value stays tracked in finances</span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2 items-end">
                          <Field label="Write off $">
                            <Input inputMode="decimal" value={woAmt} onChange={e => setWoAmt(e.target.value)} className="h-7 w-24 text-xs" />
                          </Field>
                          <Field label="Why write off? · audited" className="flex-1 min-w-40">
                            <Input value={woReason} onChange={e => setWoReason(e.target.value)} className="h-7 text-xs" />
                          </Field>
                          <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => saveWriteoff(woAmt, woReason)}>Save</Button>
                          {Number(o.writeoff_usd) > 0 && (
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400" disabled={saving} onClick={() => saveWriteoff('0', '')}>Remove</Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setWoEditing(false); setWoMsg(''); }}>Cancel</Button>
                        </div>
                      )}
                      {woMsg && <p className="text-xs text-rose-400 mt-0.5">{woMsg}</p>}
                    </div>
                  )}
                  {o.override_usd != null && <div className="flex justify-between text-violet-300"><span>Manual override active</span><span>{fmtUSD(o.override_usd)}</span></div>}
                </div>
              </div>

              <div>
                <h3 id="ods-shipments" className="font-semibold mb-1 scroll-mt-14">Shipments</h3>
                {shipRows.length === 0 && <p className="text-muted-foreground text-xs">No shipments yet — boxes ship from the Fulfillment page.</p>}
                {shipRows.map(s => (
                  <div key={s.id} className={`py-1 border-b last:border-0 text-xs space-y-0.5 ${s.refund_status === 'SUCCESS' || s.cancelled_at ? 'opacity-50' : ''}`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill value={s.cancelled_at ? 'cancelled' : s.refund_status === 'SUCCESS' ? 'refunded' : (s.finalized_at ? s.status : 'pending')} />
                      {s.cancelled_at && !s.upstream_reset_at && (
                        <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase"
                          title="The ordering app may still show this box as shipped — open Ship on the Fulfillment page and use Reset ordering app">ordering app not reset</span>
                      )}
                      {!s.finalized_at && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="Unfinished draft — continue or delete it from the Fulfillment page's Ship dialog">draft</span>}
                      {s.tracking_number && <span className="font-mono">{(s.carrier || '').toUpperCase()} <TrackingLink carrier={s.carrier} tracking={s.tracking_number} /></span>}
                      {s.cancelled_at
                        ? <span className="text-muted-foreground line-through" title={`Cancelled — ${s.cancel_reason || 'recorded shipped by mistake'}; nothing went out`}>{(s.cancelled_items || []).map(i => `${i.sku_code}×${Number(i.qty)}`).join(', ')}</span>
                        : <span className="text-muted-foreground">{(s.items || []).map(i => `${(s.box_orders?.length ?? 0) > 1 && i.order_number ? `${i.order_number} ` : ''}${i.sku_code}×${Number(i.qty)}`).join(', ')}</span>}
                      {Number(s.label_cost_usd) > 0 && <span className="text-muted-foreground">{fmtUSD(s.label_cost_usd)}{(s.box_orders?.length ?? 0) > 1 ? ' (one label for the box)' : ''}</span>}
                      {(s.box_orders?.length ?? 0) > 1 && (
                        <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase"
                          title={`One box, one label: ${(s.box_orders || []).map(b => b.order_number).join(', ')}. The label carries ${(s.box_orders || [])[0]?.order_number}'s name and address.`}>
                          shared box · {(s.box_orders || []).filter(b => Number(b.id) !== Number(o.id)).map(b => b.order_number).join(', ')}
                        </span>
                      )}
                      {s.shipped_at && <span className="text-muted-foreground">{fmtDateTime(s.shipped_at)}</span>}
                      {s.refund_status && s.refund_status !== 'SUCCESS' && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">refund {s.refund_status}</span>}
                      {s.finalized_at && !s.b44_pushed_at && s.refund_status !== 'SUCCESS' && !s.cancelled_at && o.external_id && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="The ordering app has not been told about this shipment yet"><Led className="w-1.5 h-1.5" />not pushed</span>
                      )}
                    </div>
                    {shipPhotos.filter(ph => Number(ph.shipment_id) === s.id).length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {shipPhotos.filter(ph => Number(ph.shipment_id) === s.id).map(ph => (
                          <img key={ph.id} src={ph.thumb_data} alt="package photo" className="h-10 w-10 object-cover rounded border cursor-pointer"
                            onClick={() => enlargeShipPhoto(ph.id, Number(ph.shipment_id))} />
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {s.label_url && <a className="underline text-muted-foreground" href={s.label_url} target="_blank" rel="noreferrer">label</a>}
                      {s.finalized_at && !s.b44_pushed_at && s.refund_status !== 'SUCCESS' && !s.cancelled_at && o.external_id && (
                        <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={saving} onClick={() => pushShipRow(s)}>Push upstream</Button>
                      )}
                    </div>
                  </div>
                ))}
                {shipPushMsg && <p className={`text-xs mt-1 ${shipPushMsg.startsWith('Pushed') ? 'text-emerald-300' : 'text-amber-300'}`}>{shipPushMsg}</p>}
                {stranded.length > 0 && (
                  <div className="mt-2 rounded border border-amber-400/40 bg-amber-400/5 dark:bg-amber-950/30 p-2 space-y-1.5">
                    <p className="text-xs font-medium text-amber-200 dark:text-amber-200">
                      {stranded.length} package photo(s) saved on this device never finished uploading.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {stranded.map(s => {
                        return (
                          <span key={s.key} className="relative flex flex-col items-center gap-1">
                            <img src={s.thumb} alt="stranded package photo" className="h-12 w-12 object-cover rounded border cursor-pointer"
                              title={s.shipment_id != null ? `Failed upload for shipment #${s.shipment_id}`
                                : s.recovered ? 'Recovered photo — attachable to the newest live shipment'
                                : 'Pending capture from the Ship dialog — press "recover" to make it attachable here'}
                              onClick={() => setViewShipPhoto(s.full)} />
                            {s.shipment_id == null && !s.recovered ? (
                              <Button size="sm" variant="outline" className="h-5 px-1.5 text-[10px]" disabled={saving}
                                title="Convert this pending capture into a recoverable photo that can be attached from here"
                                onClick={async () => {
                                  const res = await stashMutateIf(s.key, { shipment_id: null, recovered: false }, { ...s, recovered: true });
                                  await refreshStranded();
                                  if (!res.ok) setStrandedMsg('This photo could not be converted (it changed in another tab, or this device’s storage is unavailable) — try again, or reload the page.');
                                  else if (!res.durable) setStrandedMsg('Recovered, but this device’s storage is unavailable — the change survives only while this page stays open.');
                                }}>
                                recover
                              </Button>
                            ) : (
                              <>
                                {s.shipment_id == null && shipRows.filter(r => r.refund_status !== 'SUCCESS' && !r.cancelled_at).length > 1 && (
                                  <select className="h-5 max-w-[110px] rounded border bg-background text-[10px]"
                                    title="Choose the exact box this photo belongs to"
                                    value={attachTarget[s.key] ?? ''}
                                    onChange={e => setAttachTarget(m => ({ ...m, [s.key]: e.target.value }))}>
                                    <option value="">newest box</option>
                                    {shipRows.filter(r => r.refund_status !== 'SUCCESS' && !r.cancelled_at).map(r => (
                                      <option key={r.id} value={String(r.id)}>
                                        #{r.id}{r.finalized_at ? '' : ' draft'}{r.tracking_number ? ` ${dbText(r.tracking_number)}` : ''}
                                      </option>
                                    ))}
                                  </select>
                                )}
                                <Button size="sm" variant="outline" className="h-5 px-1.5 text-[10px]" disabled={saving}
                                  onClick={() => retryStranded(s)}>
                                  {s.shipment_id != null ? 'Retry' : 'Attach'}
                                </Button>
                              </>
                            )}
                            <button className="absolute -top-2.5 -right-2.5 rounded-full bg-background border w-6 h-6 text-xs leading-none" title="Discard this saved photo"
                              onClick={async () => {
                                if (!window.confirm('Discard this saved photo? It has not been uploaded anywhere.')) return;
                                const durable = await stashRemove(s.key);
                                await refreshStranded();
                                if (!durable) setStrandedMsg('Discarded from view, but this device’s storage is unavailable — the photo may reappear after a reload; discard it again then.');
                              }}>×</button>
                          </span>
                        );
                      })}
                    </div>
                    {strandedMsg && <p className="text-[11px] text-amber-200 dark:text-amber-300">{strandedMsg}</p>}
                  </div>
                )}
              </div>

              <div>
                <h3 id="ods-payments" className="font-semibold mb-1 scroll-mt-14">Payments</h3>
                {memberWallets && (
                  // saved by the member on p2collective.app: evidence for matching a payment, never a gate
                  <div className="mb-1.5 text-xs text-muted-foreground">
                    {memberWallets.wallets.length === 0 ? (
                      <p>The member hasn't saved a pay-from wallet on their account.</p>
                    ) : (
                      <div className="space-y-0.5">
                        <p>Wallets the member pays from (saved on their account):</p>
                        {memberWallets.wallets.map(w => (
                          <div key={w.chain} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="text-foreground/80">{FAMILY_LABEL[w.chain]}</span>
                            <span className="font-mono text-foreground break-all" title={w.address}>{w.address}</span>
                            {(w.chain === 'sol' ? ['sol'] : ['eth', 'base']).map(net => {
                              const href = addressExplorerUrl(net, w.address);
                              return href ? (
                                <a key={net} href={href} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">
                                  {net === 'sol' ? 'Solscan' : net === 'eth' ? 'Etherscan' : 'Basescan'}
                                </a>
                              ) : null;
                            })}
                            {w.nowOurs && <span className="text-amber-300">now one of our receiving wallets: not evidence of who paid</span>}
                            {w.alsoSavedBy > 0 && <span className="text-amber-300">also saved by {w.alsoSavedBy} other member{w.alsoSavedBy === 1 ? '' : 's'}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {paySenders && paySenders.memberAddresses != null && paySenders.memberAddresses > 1 && (
                  <p className="mb-1.5 text-xs text-muted-foreground">
                    The member has paid from {paySenders.memberAddresses} different addresses on p2collective.app; their record in P2 Collective Orders (Members) lists them all.
                  </p>
                )}
                {payments.length === 0 && <p className="text-muted-foreground">No payment records.</p>}
                {payments.map(p => (
                  <div key={p.id} className={`py-1 border-b last:border-0 ${p.status === 'rejected' ? 'opacity-50' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <StatusPill value={p.status} />
                          <span className="text-xs uppercase text-muted-foreground">{p.method}</span>
                          {p.native_symbol && (
                            <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">
                              native {Number(p.native_amount)} {p.native_symbol}
                            </span>
                          )}
                        </div>
                        {p.native_symbol && p.value_at_pay_usd == null && p.status !== 'rejected' && o.override_usd == null && (
                          <div className="text-xs text-amber-300">This payment includes native {p.native_symbol} with no USD value yet. To count it, swap it to a stablecoin and record the swap here. Or set an override below for the order's TOTAL received USD: all payments combined (it replaces the sum of payments, it does not add to it).</div>
                        )}
                        {p.tx_hash && <div><TxHash method={p.method} hash={p.tx_hash} /></div>}
                        {(() => {
                          // our swap of this payment's native coin (1790109400), and what it counts as here (1790110300)
                          const sw = swaps.get(String(p.id));
                          const canRecord = !!p.native_symbol && (p.status === 'verified' || p.status === 'mismatch') && ['eth', 'base', 'sol'].includes(p.method);
                          const check = canRecord && swapCheck && swapCheck.id === p.id ? swapCheck : null;
                          const msg = swapMsg && swapMsg.id === p.id ? swapMsg.text : '';
                          if (!sw && !canRecord && !msg) return null;
                          const walletHref = sw ? addressExplorerUrl(sw.network, sw.wallet) : null;
                          const short = sw ? swapShortfall(sw) : null;
                          return (
                            <div className="mt-1 space-y-1 text-xs">
                              {sw && (
                                <div className="rounded border border-emerald-400/30 bg-emerald-400/5 px-2 py-1 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="font-medium text-emerald-300">{swapSentence(sw)}</span>
                                    <TxHash method={sw.network} hash={sw.txHash} />
                                  </div>
                                  {sw.sentTxHash && (
                                    <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                                      <span>made through 1inch: our {p.native_symbol ?? 'ETH'} left in</span>
                                      <TxHash method={sw.network} hash={sw.sentTxHash} />
                                    </div>
                                  )}
                                  <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                                    <span>into our wallet</span>
                                    <span className="font-mono text-foreground" title={sw.wallet}>{shortHash(sw.wallet, 6, 4)}</span>
                                    {walletHref && <a href={walletHref} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">see the wallet</a>}
                                    <span>· recorded by {sw.recordedBy}{sw.recordedAt ? ` ${fmtDateTime(sw.recordedAt)}` : ''}</span>
                                  </div>
                                  {sw.alsoOrders.length > 0 && (
                                    <div className="text-amber-300">The same swap also converted payments on {sw.alsoOrders.join(', ')}: the stablecoins shown are the whole swap.</div>
                                  )}
                                  {short && <div className="text-amber-300">{short}</div>}
                                  {sw.standingPayment && (
                                    <div className="text-amber-300">This swap's hash also stands as a payment on {sw.standingPayment}. It is our swap, not a customer's money: reject that payment (reason required).</div>
                                  )}
                                  {sw.countedUsd != null ? (
                                    <div className="text-emerald-300">
                                      Counts {fmtUSD(sw.countedUsd)} as this payment's value.
                                      {o.override_usd != null && <span className="text-amber-300"> The override of {fmtUSD(o.override_usd)} below still decides what the order received.</span>}
                                    </div>
                                  ) : (
                                    <div className="text-muted-foreground">Shown only: it does not count toward the order.</div>
                                  )}
                                  {swapForId !== p.id && !check && (
                                    <div className="flex gap-2">
                                      {canRecord && sw.countedUsd == null && (
                                        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={saving} onClick={() => checkSwap(p, sw.txHash)}>
                                          Count this swap
                                        </Button>
                                      )}
                                      {canRecord && (
                                        <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={saving}
                                          onClick={() => { setSwapForId(p.id); setSwapHash(''); setSwapMsg(null); setSwapCheck(null); }}>
                                          Replace
                                        </Button>
                                      )}
                                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-rose-400" disabled={saving} onClick={() => removeSwap(p, sw)}>
                                        Remove
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              )}
                              {!sw && canRecord && swapForId !== p.id && (
                                <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={saving}
                                  onClick={() => { setSwapForId(p.id); setSwapHash(''); setSwapMsg(null); setSwapCheck(null); }}>
                                  Record our swap of this {p.native_symbol}
                                </Button>
                              )}
                              {canRecord && swapForId === p.id && (
                                <div className="flex gap-2">
                                  <Input placeholder={`Swap transaction (${p.method.toUpperCase()}) that turned this ${p.native_symbol} into USDC / USDT`} value={swapHash}
                                    onChange={e => { setSwapHash(e.target.value); setSwapCheck(null); }} className="h-7 flex-1 font-mono text-xs" />
                                  <Button size="sm" variant={check ? 'outline' : 'default'} className="h-7 text-xs" disabled={saving} onClick={() => checkSwap(p, swapHash)}>Check</Button>
                                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setSwapForId(null); setSwapCheck(null); }}>Cancel</Button>
                                </div>
                              )}
                              {check && (
                                <div className="rounded border border-cyan-400/40 bg-cyan-400/5 px-2 py-1.5 space-y-1">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="font-medium">{swapSentence(check.swap)}</span>
                                    <TxHash method={check.swap.network} hash={check.swap.txHash} />
                                  </div>
                                  <div className={check.preview.countUsd == null ? 'text-amber-300' : 'text-foreground'}>{swapPreviewSentence(check.preview)}</div>
                                  <div className="flex gap-2">
                                    {/* a swap that counts nothing never replaces one that counts: remove that one first */}
                                    {(check.preview.countUsd != null || sw?.countedUsd == null) && (
                                      <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => recordSwap(p)}>
                                        {check.preview.countUsd != null ? `Count ${fmtUSD(check.preview.countUsd)}` : 'Record without counting'}
                                      </Button>
                                    )}
                                    <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={saving} onClick={() => setSwapCheck(null)}>Not now</Button>
                                  </div>
                                </div>
                              )}
                              {msg && <div className="text-muted-foreground">{msg}</div>}
                            </div>
                          );
                        })()}
                        {(paySenders?.byPayment.get(String(p.id)) ?? []).map(s => {
                          const href = addressExplorerUrl(s.network, s.address);
                          return (
                            // the storefront's record of who sent the money it found on-chain: evidence, never a gate
                            <div key={`${s.chain}:${s.address}`} className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              <span>paid from</span>
                              <span className="font-mono text-foreground break-all" title={s.address}>{shortHash(s.address, 6, 4)}</span>
                              {href && <a href={href} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">explorer</a>}
                              {s.saved && <span className="text-emerald-300">the member's saved wallet</span>}
                              {s.otherMembers > 0 && (
                                <span className="text-amber-300">
                                  {s.otherMembers} other member{s.otherMembers === 1 ? '' : 's'} paid from or saved it too: likely an exchange or a shared wallet
                                </span>
                              )}
                            </div>
                          );
                        })}
                        {p.receipt_ref &&<div className="text-xs text-muted-foreground">receipt: {p.receipt_ref}</div>}
                        {p.status === 'rejected' && p.notes && <div className="text-xs text-muted-foreground">rejected: {p.notes}</div>}
                        {p.status === 'rejected' && p.tx_hash && (
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            {reopenTargets(p).map(m => (
                              <Button key={m} size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={saving} onClick={() => reopenOnNetwork(p, m)}>
                                Re-open as {m.toUpperCase()}
                              </Button>
                            ))}
                            {reopenTargets(p).length > 0 && (
                              <span className="text-[10px] text-muted-foreground">wrong-network fix</span>
                            )}
                            {undoingId !== p.id && (
                              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-muted-foreground" disabled={saving}
                                onClick={() => { setUndoingId(p.id); setUndoReason(''); setPayMsg(''); }}>
                                Undo rejection
                              </Button>
                            )}
                          </div>
                        )}
                        {p.status === 'rejected' && undoingId === p.id && (
                          <div className="flex gap-2 mt-1">
                            <Input placeholder="Why was the rejection wrong? (audited)" value={undoReason} onChange={e => setUndoReason(e.target.value)} className="h-7 flex-1 text-xs" />
                            <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => undoRejection(p)}>Confirm undo</Button>
                            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setUndoingId(null)}>Cancel</Button>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-right whitespace-nowrap">{Number(p.amount_usd) > 0 ? fmtUSD(p.amount_usd) : '—'}</span>
                        {p.status === 'pending' && p.tx_hash && ['eth', 'sol', 'base'].includes(p.method) && (
                          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={saving} onClick={() => verifyNow(p)}>
                            Verify
                          </Button>
                        )}
                        {p.status !== 'rejected' && rejectingId !== p.id && (
                          <Button size="sm" variant="ghost" className="h-6 text-xs text-rose-400" onClick={() => { setRejectingId(p.id); setRejectReason(''); setPayMsg(''); }}>
                            Reject
                          </Button>
                        )}
                      </div>
                    </div>
                    {rejectingId === p.id && (
                      <div className="flex gap-2 mt-1">
                        <Input placeholder="Why is this payment wrong? (audited)" value={rejectReason} onChange={e => setRejectReason(e.target.value)} className="h-8 flex-1 text-xs" />
                        <Button size="sm" variant="destructive" className="h-8 text-xs" disabled={saving} onClick={() => rejectPayment(p)}>Confirm</Button>
                        <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setRejectingId(null)}>Cancel</Button>
                      </div>
                    )}
                    {rejectingId === p.id && swaps.get(String(p.id))?.countedUsd != null && (
                      <div className="text-xs text-amber-300 mt-1">Rejecting it also removes the swap recorded here and the {fmtUSD(swaps.get(String(p.id))?.countedUsd)} it counts.</div>
                    )}
                  </div>
                ))}

                {railMismatch && (
                  <div className="mt-2 rounded border border-amber-400/40 bg-amber-400/5 p-2 text-amber-200">
                    <p className="text-xs">
                      This order's rail is <span className="font-semibold uppercase">{o.payment_rail}</span> but its verified payment is on{' '}
                      <span className="font-semibold uppercase">{railMismatch}</span>
                      {o.raw_import?.source === 'manual'
                        ? ' — a manual order has no upstream, so this correction is local and final.'
                        : o.raw_import?.source === 'storefront'
                        ? '. The rail follows the payment pasted on p2collective.app, which names another network. Check which of the two is the real payment.'
                        : ' — the ordering app still attributes it to the wrong network (the hash-list push can\'t fix this; it only syncs hashes).'}
                    </p>
                    {o.raw_import?.source === 'storefront' ? null
                      : (o.external_id || o.raw_import?.source === 'manual') && UPSTREAM_METHOD[railMismatch] ? (
                      <Button size="sm" variant="outline" className="h-7 text-xs mt-1.5" disabled={saving} onClick={() => correctRail(railMismatch)}>
                        Correct rail to {railMismatch.toUpperCase()}{o.external_id ? ' + push to ordering app' : ''}
                      </Button>
                    ) : (

                      <p className="text-xs mt-1 font-medium">
                        No known ordering-app value for {railMismatch.toUpperCase()} — can't correct safely (a local-only change would be reverted by the next import).
                      </p>
                    )}
                  </div>
                )}
                {railMsg && <p className="text-xs mt-1 text-muted-foreground">{railMsg}</p>}

                <div className={`mt-2 rounded p-2 ${o.payment_rail === 'cash' ? 'border border-emerald-400/30 bg-emerald-400/5' : ''}`}>
                  {o.payment_rail === 'cash' && (
                    <p className="text-xs font-medium text-emerald-300 mb-1.5">Cash order — record the payment here:</p>
                  )}
                  <div className="flex flex-wrap gap-2 items-end">
                    <Field label="Amount $">
                      <Input inputMode="decimal" value={cashAmt} onChange={e => setCashAmt(e.target.value)} className="h-8 w-28 text-xs" />
                    </Field>
                    <Field label="Method">
                      <Select value={cashMethod} onValueChange={setCashMethod}>
                        <SelectTrigger className="h-8 w-24 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {['zelle', 'venmo', 'paypal', 'cash', 'other'].map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Receipt # · optional" className="flex-1 min-w-32">
                      <Input value={cashRef} onChange={e => setCashRef(e.target.value)} className="h-8 text-xs" />
                    </Field>
                    <Button size="sm" className="h-8 text-xs" disabled={saving} onClick={recordCashPayment}>Record payment</Button>
                  </div>
                  {cashMsg && <p className="text-xs mt-1 text-muted-foreground">{cashMsg}</p>}
                </div>

                <div className="flex flex-wrap gap-2 mt-2">
                  <Input placeholder="Add correct tx hash…" value={newHash} onChange={e => setNewHash(e.target.value)} className="h-8 flex-1 min-w-40 font-mono text-xs" />
                  <Select value={newHashMethod} onValueChange={setNewHashMethod}>
                    <SelectTrigger className="h-8 w-20"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {['eth', 'sol', 'base'].map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button size="sm" className="h-8 text-xs" disabled={saving} onClick={addHash}>Add</Button>
                </div>
                {payMsg && <p className="text-xs mt-1 text-muted-foreground">{payMsg}</p>}

                {o.external_id && (settings.base44_token || '') !== '' && (
                  <div className="mt-2 pt-2 border-t">
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="outline" className="h-8 text-xs" disabled={pushing} onClick={pushTxRefs}>
                        {pushing ? 'Pushing…' : 'Push tx refs to ordering app'}
                      </Button>
                      {/* read-merge-write (see pushTxRefs): an upstream ref with no
                          payment row here — e.g. one held by another order — is kept */}
                      <span className="text-xs text-muted-foreground">adds this order's hashes upstream and removes the ones rejected here — any other upstream ref is kept</span>
                    </div>
                    {pushMsg && <p className="text-xs mt-1 text-muted-foreground">{pushMsg}</p>}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <h3 id="ods-admin" className="font-semibold scroll-mt-14">Admin</h3>
                <div className="flex items-center gap-3">
                  <Select value={status} onValueChange={setStatus}>
                    <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {['imported', 'verified', 'flagged', 'refunded', 'cancelled'].map(s => (
                        <SelectItem key={s} value={s}>{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-2">
                    <Switch checked={hold} onCheckedChange={setHold} id="hold" />
                    <Label htmlFor="hold" className="text-sm">Hold shipping</Label>
                  </div>
                </div>
                <Field label="Admin note · optional">
                  <Textarea value={adminNote} onChange={e => setAdminNote(e.target.value)} rows={2} />
                </Field>
                <Button size="sm" onClick={save} disabled={saving}>Save</Button>
              </div>

              <div className="space-y-2 rounded border p-3">
                <h3 className="font-semibold text-sm">Reconciliation override</h3>
                <p className="text-xs text-muted-foreground">
                  Forces the effective received amount for this order. Reason is required and the change is logged.
                </p>
                <div className="flex gap-2 items-end">
                  <Field label="Amount USD">
                    <Input inputMode="decimal" value={overrideAmt} onChange={e => setOverrideAmt(e.target.value)} className="h-8 w-32" />
                  </Field>
                  <Field label="Reason · audited" className="flex-1">
                    <Input value={overrideReason} onChange={e => setOverrideReason(e.target.value)} className="h-8" />
                  </Field>
                  <Button size="sm" variant="outline" onClick={saveOverride} disabled={saving}>Apply</Button>
                </div>
              </div>

              {error && <p className="text-sm text-rose-400">{error}</p>}
            </div>
          </>
        )}
        <MemberOrderDialog
          open={addKitsPrefill != null}
          prefill={addKitsPrefill}
          onClose={() => { setAddKitsPrefill(null); reloadItems(); reloadOrder(); }}
        />
      </SheetContent>
      {viewShipPhoto && (
        <Dialog open onOpenChange={v => { if (!v) setViewShipPhoto(null); }}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>Package photo</DialogTitle></DialogHeader>
            <img src={viewShipPhoto} alt="package photo (full size)" className="max-w-full max-h-[70vh] object-contain rounded" />
          </DialogContent>
        </Dialog>
      )}
    </Sheet>
  );
}
