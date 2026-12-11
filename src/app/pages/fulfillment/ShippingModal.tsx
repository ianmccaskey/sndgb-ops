import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import getPackableItems from '@/actions/fulfillment/getPackableItems';
import listOrderShipments from '@/actions/fulfillment/listOrderShipments';
import listShipBoxOrders from '@/actions/fulfillment/listShipBoxOrders';
import createShipmentDraft from '@/actions/fulfillment/createShipmentDraft';
import recordManualShipment from '@/actions/fulfillment/recordManualShipment';
import markShipmentPurchaseStarted from '@/actions/fulfillment/markShipmentPurchaseStarted';
import clearShipmentPurchaseLease from '@/actions/fulfillment/clearShipmentPurchaseLease';
import clearShipmentAttemptVerified from '@/actions/fulfillment/clearShipmentAttemptVerified';
import finalizeShipment from '@/actions/fulfillment/finalizeShipment';
import deleteShipmentDraft from '@/actions/fulfillment/deleteShipmentDraft';
import setShipmentRefund from '@/actions/fulfillment/setShipmentRefund';
import markShipmentPushed from '@/actions/fulfillment/markShipmentPushed';
import claimOrderUpstream from '@/actions/fulfillment/claimOrderUpstream';
import releaseOrderUpstream from '@/actions/fulfillment/releaseOrderUpstream';
import addShipmentPhoto from '@/actions/fulfillment/addShipmentPhoto';
import listShipmentPhotos from '@/actions/fulfillment/listShipmentPhotos';
import getShipmentPhoto from '@/actions/fulfillment/getShipmentPhoto';
import deleteShipmentPhoto from '@/actions/fulfillment/deleteShipmentPhoto';
import appendOrderAdminNote from '@/actions/orders/appendOrderAdminNote';
import { compressImageToDataUrl } from '@/lib/imageCapture';
import type { CapturedPhoto } from '@/lib/imageCapture';
import { newStashKey, readStash, stashGet, stashUpsert, stashRemove, stashMutateIf, markLandingBlind, readLandingBlindTs, clearLandingBlind } from '@/lib/photoStash';
import type { StashedPhoto } from '@/lib/photoStash';
import { announceHold, coordAvailable, remoteCaptureActive, remoteLandingActive, subscribeCoord } from '@/lib/photoCoord';
import { getRates, purchaseLabel, createShippoOrder, getTransaction, findTransactionByRate, requestRefund, findRefundByTransaction, ShippoPurchaseRefusedError, usPhoneOrUndefined } from '@/lib/shippo';
import setShipmentShippoOrder from '@/actions/fulfillment/setShipmentShippoOrder';
import adjustShipmentItemRecorded from '@/actions/fulfillment/adjustShipmentItemRecorded';
import cancelShipment from '@/actions/fulfillment/cancelShipment';
import markShipmentUpstreamReset from '@/actions/fulfillment/markShipmentUpstreamReset';
import type { ShippoAddress, ShippoRate, PurchaseResult } from '@/lib/shippo';
import type { ShippoHttp } from '@/lib/useShippoHttp';
import { pushShipmentUpstream, resetVoidedShipmentUpstream } from '@/lib/pushShipment';
import type { PushOutcome, PushPackableLine } from '@/lib/pushShipment';
import type { B44Config } from '@/lib/base44';
import { fmtUSD, fmtNum, fmtDateTime, fmtDate } from '@/lib/fmt';

// Shippo substatuses that mean "the customer is about to message you" —
// keep in lockstep with listFulfillmentQueue's attention filters (the SQL
// side of the same classification)
const ATTENTION_SUBSTATUSES = ['delivery_attempted', 'address_issue', 'package_damaged',
  'return_to_sender', 'package_lost', 'package_undeliverable', 'package_held'];

// an unlinked label is a box Shippo will silently never email about —
// the note names the recovery, not just the fact
const UNLINKED_LABEL_NOTE = 'NOTE: the label could not be linked to a Shippo order, so Shippo will NOT email tracking for this box — email the customer the tracking number yourself.';
import { rows, dbText } from '@/lib/rows';
import { Button } from '@/components/ui/button';
import { AskAssistant } from '@/components/AskAssistant';
import { firstName, shipmentFacts } from '@/lib/assistant';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { StatusPill } from '@/components/StatusPill';
import { Led } from '@/components/Led';
import type { RxAddress } from '@/app/pages/receiving/shared';
import { Field } from '@/components/Field';
import { fastestShipSpeed, isExpedited, rateMeetsSpeed, shipSpeedLabel } from '@/lib/shipSpeed';
import { Zap } from 'lucide-react';
import { TrackingLink } from '@/components/TrackingLink';
import { myShipFromId } from '@/lib/userDefaults';

/*
 * The shipping modal: quote + buy a Shippo label (or record a manual one)
 * for ONE box of an order, with per-line quantity attribution (FULL when
 * every input keeps its default remaining; PARTIAL otherwise). The
 * money-safe purchase spine is the transfers one: draft-first (rate id
 * stored BEFORE the POST), heartbeat lease CAS, single purchaseLabel,
 * retryable finalize, pendingFinalize + proof-walk recovery. After a
 * shipment lands, the Base44 push runs automatically and its outcome is
 * shown with a Retry — a failed push never blocks or rolls back the
 * local shipment.
 */

type PackableLine = {
  order_item_id: number; order_id: number; order_number: string; product_id: number; sku_code: string; product_name: string;
  product_external_id: string | null; unit_weight_oz: string | null; digital: boolean;
  unit_price_usd: string | null;
  effective_qty: string; attributed_qty: string; shipped_qty: string; remaining_qty: string;
  direct_ship: boolean; direct_fulfilled_at: string | null;
};
type ShipmentRow = {
  id: number; order_id: number; status: string; carrier: string | null; servicelevel: string | null;
  tracking_number: string | null; label_cost_usd: string; rate_amount: string | null; box: string | null;
  note: string | null; from_label: string | null; parcel: Record<string, string> | null; label_url: string | null;
  shippo_rate_id: string | null; shippo_transaction_id: string | null;
  refund_status: string | null; refund_requested_at: string | null;
  tracking_status: string | null; tracking_substatus: string | null;
  tracking_status_date: string | null; tracking_checked_at: string | null;
  tracking_error: string | null; eta: string | null;
  dest_email: string;
  shippo_order_id: string | null;
  purchase_started_at: string | null; purchase_attempted_at: string | null;
  attempt_verified_no_label_at: string | null;
  finalized_at: string | null; shipped_at: string | null; b44_pushed_at: string | null;
  push_epoch: number; created_at: string;
  items: { order_item_id: number; qty: string; sku_code: string; product_id: number; product_external_id: string | null; order_id?: number; order_number?: string }[];
  /** every order the box carries, the lead first (1790109100) */
  box_orders: { id: number; order_number: string }[] | null;
  // recorded shipped by mistake (1790103200): items is empty, cancelled_items is what it held
  cancelled_at: string | null; cancelled_by: string | null; cancel_reason: string | null;
  cancelled_items: { order_item_id: number; qty: string; sku_code: string; product_id: number; product_external_id: string | null }[];
  upstream_reset_at: string | null; pushed_prior_status: string | null;
  /** manual orders: the label's street/city when it differs from the order's current ship-to */
  dest_differs: string | null;
};

// statuses a reset may put an order back to — never a shipped or terminal one
const RESTORABLE = (s: string | null | undefined) => !!s && !/ship|deliver|cancel|refund|reject|void|denied/i.test(s);
// the carrier has had the box: it went out, so it is a return, not a cancel
const CARRIER_HAD_IT = ['TRANSIT', 'DELIVERED', 'RETURNED', 'FAILURE'];

export type QueueOrder = {
  id: number; order_number: string; external_id: string | null; customer_name: string;
  contact_name: string | null; contact_email: string | null; contact_phone: string | null;
  address_line1: string | null; address_line2: string | null; city: string | null;
  state_code: string | null; postal_code: string | null; customer_note: string | null;
  shipping_insurance_usd: string | null; shipping_insurance_override_usd: string | null;
  hold_shipping?: boolean | null;
  /** the label the member paid for (1790107100, src/lib/shipSpeed.ts); 'standard' when they did not upgrade */
  ship_speed?: string | null; expedite_fee_usd?: string | number | null;
  /** equal for paid storefront orders that may share one box (1790109100) */
  box_key?: string | null;
  /** the member chose at checkout to ship this order on its own and paid its own shipping (1790109900): it shares no box */
  ships_alone?: boolean | null;
};

/** a box's lines as text; with the order each came from when it carries several (1790109100) */
const boxLinesText = (items: { sku_code: string; qty: string; order_number?: string }[], multi: boolean): string => {
  if (!multi) return items.map(i => `${i.sku_code}×${fmtNum(i.qty)}`).join(', ');
  const by = new Map<string, string[]>();
  for (const i of items) {
    const k = i.order_number || '';
    by.set(k, [...(by.get(k) ?? []), `${i.sku_code}×${fmtNum(i.qty)}`]);
  }
  return [...by.entries()].map(([n, l]) => (n ? `${n}: ` : '') + l.join(', ')).join(' · ');
};

const QTY_RE = /^\d+(?:\.\d{1,2})?$/;

// The durable photo stash lives in @/lib/photoStash — the SINGLE backing
// store for every unattached capture; pendingPhotos here is only a VIEW
// over it. See that module for the full durability/locking contract.

export function ShippingModal({ order, addresses, shippoKey, shippoHttp, testMode, settings, cfg, userName, groupBuyId, onClose, onShipped, reload }: {
  order: QueueOrder; addresses: RxAddress[]; shippoKey: string; shippoHttp: ShippoHttp; testMode: boolean;
  settings: Record<string, string>; cfg: B44Config; userName: string; groupBuyId: number | null;
  onClose: () => void; onShipped: (items: { product_id: number; qty: number }[]) => void; reload: () => void;
}) {
  // the member's OTHER paid orders to the same name and address (1790109100):
  // ticked by default, their lines go in this box too, under one label. The
  // database re-proves every one when the box is made and again right before
  // the label is bought.
  const [rawPeers, peersLoading, , reloadPeers] = useLoadAction(listShipBoxOrders, [], { order_id: order.id, group_buy_id: groupBuyId ?? '' }, { enabled: groupBuyId != null });
  const peers = useMemo(() => rows<QueueOrder & { remaining_summary: string | null; remaining_qty: string | number }>(rawPeers)
    .map(p => ({ ...p, id: Number(p.id) })), [rawPeers]);
  const [unpicked, setUnpicked] = useState<Record<number, boolean>>({});
  const boxPeers = peers.filter(p => !unpicked[p.id]);
  const boxIds = boxPeers.map(p => p.id);
  const boxOrders: QueueOrder[] = [order, ...boxPeers];
  // the member paid for a faster label (1790107100): the dialog says so first,
  // picks and lists that UPS service first, and asks before any other is bought.
  // One label serves every order in the box: the fastest any of them paid for.
  const boxSpeed = fastestShipSpeed(boxOrders.map(o => o.ship_speed));
  const fast = isExpedited(boxSpeed);
  const fastLabel = shipSpeedLabel(boxSpeed);
  const expediteFee = boxOrders.reduce((t, o) => t + Math.round(Number(o.expedite_fee_usd || 0) * 100), 0) / 100;
  const paidFor = (token: string | null | undefined) => rateMeetsSpeed(token, boxSpeed);
  const [rawPackable, , , reloadPackable] = useLoadAction(getPackableItems, [], { order_id: order.id, order_ids: [order.id, ...boxIds].join(',') });
  const [rawShipments, , , reloadShipments] = useLoadAction(listOrderShipments, [], { order_id: order.id });
  // row boundary: the transport re-types digit-only text — re-string
  const packable = useMemo(() => rows<PackableLine>(rawPackable).map(l => ({
    ...l, order_id: Number(l.order_id), order_number: String(l.order_number ?? ''),
    effective_qty: String(l.effective_qty ?? '0'), attributed_qty: String(l.attributed_qty ?? '0'),
    shipped_qty: String(l.shipped_qty ?? '0'), remaining_qty: String(l.remaining_qty ?? '0'),
    product_external_id: l.product_external_id == null ? null : String(l.product_external_id),
  })), [rawPackable]);
  const shipments = useMemo(() => rows<ShipmentRow>(rawShipments).map(s => ({
    ...s, tracking_number: s.tracking_number == null ? null : dbText(s.tracking_number),
  })), [rawShipments]);
  // digital products (COA certificates) never go in the box — read-only
  const packLines = packable.filter(l => !l.direct_ship && !l.digital);
  const directLines = packable.filter(l => l.direct_ship && !l.digital);
  const digitalLines = packable.filter(l => l.digital);

  const [doCreateDraft] = useMutateAction(createShipmentDraft);
  const [doRecordManual] = useMutateAction(recordManualShipment);
  const [doClaim] = useMutateAction(markShipmentPurchaseStarted);
  const [doClearLease] = useMutateAction(clearShipmentPurchaseLease);
  const [doClearAttempt] = useMutateAction(clearShipmentAttemptVerified);
  const [doFinalize] = useMutateAction(finalizeShipment);
  const [doDeleteDraft] = useMutateAction(deleteShipmentDraft);
  const [doSetRefund] = useMutateAction(setShipmentRefund);
  const [doMarkPushed] = useMutateAction(markShipmentPushed);
  const [doClaimLease] = useMutateAction(claimOrderUpstream);
  const [doReleaseLease] = useMutateAction(releaseOrderUpstream);
  const [doAddPhoto] = useMutateAction(addShipmentPhoto);
  const [doDeletePhoto] = useMutateAction(deleteShipmentPhoto);
  const [doGetPhoto] = useMutateAction(getShipmentPhoto);
  const [doAppendNote] = useMutateAction(appendOrderAdminNote);
  const [doSetShippoOrder] = useMutateAction(setShipmentShippoOrder);
  const [doAdjustItem] = useMutateAction(adjustShipmentItemRecorded);
  const [doCancelShipment] = useMutateAction(cancelShipment);
  const [doMarkReset] = useMutateAction(markShipmentUpstreamReset);
  // "Cancel shipment" panel for ONE finalized box at a time, and the
  // ordering-app reset (also offered alone, as a retry) — server-gated
  const [cancelId, setCancelId] = useState<number | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelAlsoRefund, setCancelAlsoRefund] = useState(true);
  const [cancelMsg, setCancelMsg] = useState('');
  const [restorePick, setRestorePick] = useState<Record<number, string>>({});
  const [cancelBusy, setCancelBusy] = useState(false);
  const cancelInFlight = useRef(false);
  // "Fix items" editor for ONE finalized shipment at a time: which row is
  // open, the shared audited reason, per-line qty edits, and the add-line
  // pickers. All server-gated — these fields are conveniences, not truth.
  const [fixItemsId, setFixItemsId] = useState<number | null>(null);
  const [fixReason, setFixReason] = useState('');
  const [fixQtys, setFixQtys] = useState<Record<number, string>>({});
  const [fixAddItem, setFixAddItem] = useState('');
  const [fixAddQty, setFixAddQty] = useState('');
  const [fixBusy, setFixBusy] = useState(false);
  // panel-scoped outcome with a tone: success (emerald) must not read
  // like the refusals (rose), and fix feedback must not blur into the
  // row's other amber messages
  const [fixMsg, setFixMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rawPhotos, , , reloadPhotos] = useLoadAction(listShipmentPhotos, [], { order_id: order.id });
  const photos = rows<{ id: number; shipment_id: number; thumb_data: string; created_by: string | null; created_at: string }>(rawPhotos);
  // read action invoked imperatively (getOrderTxRefs precedent): the push's
  // fully-shipped decision needs a JUST-IN-TIME authoritative read, never
  // the modal's hook state
  const [fetchPackable] = useMutateAction(getPackableItems);

  // per-line box quantities, keyed by order_item_id; each line seeded to its
  // remaining the first time it shows (an order ticked into the box later
  // brings its lines in at their remaining), never re-seeded after that
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const packLineIds = packLines.map(l => l.order_item_id).join(',');
  useEffect(() => {
    if (packLines.length === 0) return;
    setQtys(q => {
      let next = q;
      for (const l of packLines) {
        const k = Number(l.order_item_id);
        if (k in q) continue;
        if (next === q) next = { ...q };
        next[k] = String(Number(l.remaining_qty));
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packLineIds]);

  const [dims, setDims] = useState({ length: '', width: '', height: '' });
  const [weight, setWeight] = useState('');
  const [weightTouched, setWeightTouched] = useState(false);
  const [shipFrom, setShipFrom] = useState('');
  // the label's RETURN address (1790105100): 'same' = Shippo returns to the
  // ship-from; an address id = that saved address; '' = the operator must
  // pick (the ship-from's saved return address is archived). returnFor is
  // the ship-from the current value was derived for — a new ship-from
  // re-derives it from that address's saved pairing.
  const [returnTo, setReturnTo] = useState('same');
  const [returnFor, setReturnFor] = useState('');
  // (the free-text "box name" field was removed 2026-09-11 per Ian: it was
  // saved but never displayed anywhere, and Dimensions already captures the
  // carton in structured form. The shipments.box column stays; '' is sent.)
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesResult, setRatesResult] = useState<{ rates: ShippoRate[]; allRateCount: number; messages: string[]; sig: string } | null>(null);
  const [pickedRate, setPickedRate] = useState('');
  const [purchaseMsg, setPurchaseMsg] = useState('');
  const [purchasing, setPurchasing] = useState(false);
  const [success, setSuccess] = useState<PurchaseResult | null>(null);
  const [pushMsg, setPushMsg] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [mCarrier, setMCarrier] = useState('usps');
  const [mCarrierOther, setMCarrierOther] = useState('');
  const [mTracking, setMTracking] = useState('');
  const [mCost, setMCost] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualSuccess, setManualSuccess] = useState('');
  // "Draft tracking email": the read-only assistant drafts the email the
  // operator sends from their own mail client (manual and unlinked labels
  // get no Shippo email). Carrier comes from the saved shipment row.
  const [draftEmail, setDraftEmail] = useState<{ tracking: string; kind: 'shippo' | 'manual' } | null>(null);
  const [pendingFinalize, setPendingFinalize] = useState<Record<number, PurchaseResult>>({});
  const [recoverTxn, setRecoverTxn] = useState<Record<number, string>>({});
  const [rowMsg, setRowMsg] = useState<Record<number, string>>({});
  // ---- package photos: captured on the phone BEFORE shipping. Every
  // capture goes STRAIGHT into the durable stash (see StashedPhoto above);
  // pendingPhotos is only the visible VIEW of this order's unbound
  // (shipment_id null) entries — closing/unmounting the dialog loses
  // nothing. Entries leave the stash only on a verified attach or an
  // explicit operator removal. ----
  const [pendingPhotos, setPendingPhotos] = useState<StashedPhoto[]>([]);
  const refreshPendingView = async () => {
    const { photos, readOk } = await readStash(order.id);
    setPendingPhotos(photos.filter(s => s.order_id === order.id && s.shipment_id === null));
    if (!readOk) setPhotoMsg('Warning: saved photos on this device could not be read — the pending list may be incomplete. Reload the page to retry.');
  };
  const [photoMsg, setPhotoMsg] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const photoTarget = useRef<'pending' | number>('pending');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // capture/landing mutual exclusion: a capture in flight (compression
  // precedes the stash write) delays the landing snapshot; a landing in
  // flight refuses new captures — a photo can neither miss the box it
  // was taken for nor drift to a later one
  const capturingRef = useRef(false);
  const landingRef = useRef(false);
  // set when a landing's bounded wait expired while a capture was still
  // compressing: that capture missed the snapshot, so its entries must
  // not become ordinary auto-attach pending photos
  const landedDuringCapture = useRef(false);
  // cross-tab: another tab landing this order's shipment while THIS tab
  // is mid-compression sets the same flag (see photoCoord)
  useEffect(() => subscribeCoord(m => {
    if (m.order_id === order.id && m.kind === 'landing' && m.active && capturingRef.current) landedDuringCapture.current = true;
  }), [order.id]);
  // convert entries that predate a BLIND landing (the stash was
  // unreadable when a shipment landed, so its snapshot could not see or
  // consume them) into recovered photos requiring explicit placement
  const reclassifyBlind = async (photosIn: StashedPhoto[]): Promise<StashedPhoto[]> => {
    const blindTs = readLandingBlindTs(order.id);
    if (blindTs == null) return photosIn;
    const okKeys = new Set<string>();
    // the mark clears only when EVERY targeted row is durably resolved —
    // a CAS miss or memory-only write keeps it, so the next read retries
    let allDurablyResolved = true;
    for (const s of photosIn) {
      if (s.shipment_id === null && !s.recovered && s.ts <= blindTs) {
        const res = await stashMutateIf(s.key, { shipment_id: null, recovered: false }, { ...s, recovered: true });
        if (res.ok) {
          okKeys.add(s.key);
          if (!res.durable) allDurablyResolved = false;
        } else {
          // the row changed since the read: converted, attached, or
          // discarded elsewhere counts as resolved; still unbound-
          // unrecovered (or unverifiable) does not
          const cur = await stashGet(s.key);
          if (cur && cur.shipment_id === null && !cur.recovered) allDurablyResolved = false;
        }
      }
    }
    if (allDurablyResolved) clearLandingBlind(order.id, blindTs);
    if (okKeys.size > 0) setPhotoMsg(`${okKeys.size} saved photo(s) predate a shipment created while this device's photo storage was unreadable — they are marked "recovered" for explicit placement.`);
    // only rows whose CAS actually succeeded render as recovered
    return photosIn.map(s => (okKeys.has(s.key) ? { ...s, recovered: true } : s));
  };

  // 'refused' = the server said no (quota full, shipment voided or gone) —
  // retrying the same payload cannot succeed. 'error' = ambiguous transport
  // failure — the insert MAY have committed; the server's same-content
  // replay (add_shipment_photo SHA-256 short-circuit) makes retrying safe.
  type UploadResult = 'ok' | 'refused' | 'error';
  const tryUpload = async (shipmentId: number, ph: CapturedPhoto, actor: string = userName, replay = false): Promise<UploadResult> => {
    try {
      const res = await doAddPhoto({ shipment_id: shipmentId, image_data: ph.full, thumb_data: ph.thumb, actor, replay }) as unknown[] | null;
      return (Array.isArray(res) ? res.length > 0 : !!res) ? 'ok' : 'refused';
    } catch {
      return 'error';
    }
  };

  // on open: show this order's pending entries, then auto-replay any
  // shipment-bound failures. Each stash mutation is a synchronous
  // per-entry op keyed by s.key — no stale-snapshot bulk write.
  const stashRetried = useRef(false);
  useEffect(() => {
    if (stashRetried.current) return;
    stashRetried.current = true;
    (async () => {
      const { photos: rawAll, readOk } = await readStash(order.id);
      const all = readOk ? await reclassifyBlind(rawAll) : rawAll;
      setPendingPhotos(all.filter(s => s.shipment_id === null));
      if (!readOk) setPhotoMsg('Warning: saved photos on this device could not be read — pending photos and failed-upload retries may be missing. Reload the page to retry.');
      const bound = all.filter(s => s.shipment_id !== null);
      if (bound.length === 0) return;
      let recovered = 0, moved = 0, kept = 0, allDurable = true;
      for (const s of bound) {
        // re-read the entry first: another tab may have discarded or
        // reclassified it since the snapshot — never override that
        const cur = await stashGet(s.key);
        if (!cur || cur.shipment_id !== s.shipment_id) continue;
        const preState = { shipment_id: s.shipment_id, recovered: !!s.recovered };
        // replay=true: the server refuses to resurrect an image the
        // operator explicitly deleted from that shipment
        const r = await tryUpload(s.shipment_id as number, s, s.actor || userName, true);
        // every post-upload write is a CAS against the pre-upload state:
        // a tab that changed the entry mid-upload wins, never us
        if (r === 'ok') {
          recovered += 1;
          const res = await stashMutateIf(s.key, preState, null);
          if (res.ok && !res.durable) allDurable = false;
        } else if (r === 'refused') {
          // shipment gone (draft recreated?), quota full, or deliberately
          // deleted — the entry STAYS DURABLE, unbound and marked
          // recovered: visible, but it will not ride another box unless
          // the operator explicitly says so
          moved += 1;
          const res = await stashMutateIf(s.key, preState, { ...s, shipment_id: null, recovered: true });
          if (res.ok && !res.durable) allDurable = false;
        } else kept += 1; // stays bound in the stash; retried on next open
      }
      await refreshPendingView();
      const parts: string[] = [];
      if (recovered > 0) parts.push(`${recovered} previously failed photo(s) attached.`);
      if (moved > 0) parts.push(`${moved} saved photo(s) could not attach to their original shipment (deleted, quota full, or previously removed) — now in the pending list below marked "recovered". They will NOT attach automatically: press "use" on each to allow it onto the next shipment, or remove it.`);
      if (kept > 0) parts.push(`${kept} saved photo(s) still could not attach — they stay saved on this device and retry when this dialog reopens.`);
      if (!allDurable) parts.push(`Warning: this device's storage is unavailable — unattached photos survive only while this page stays open.`);
      if (parts.length > 0) setPhotoMsg(parts.join(' '));
      if (recovered > 0) reloadPhotos();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  const capturePhotos = (target: 'pending' | number) => {
    photoTarget.current = target;
    fileInputRef.current?.click();
  };

  const onFilesPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    // while a shipment is landing — creation OR any draft-recovery path
    // (landingRef spans uploadPendingPhotos, which every landing route
    // reaches via shipmentLanded) — a new capture would materialize
    // AFTER the snapshot: never riding the box being packed, free to
    // drift to a later one. Refuse the capture window instead of racing.
    if (purchaseInFlight.current || manualBusy || landingRef.current || remoteLandingActive(order.id)) {
      setPhotoMsg('A shipment is being created right now — wait a moment, then add the photo (you can also attach it to the shipment row once it appears).');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    capturingRef.current = true; // landings wait for this before snapshotting
    // heartbeat-held so a slow multi-file compression never ages out of
    // other tabs' view; released in the finally
    const releaseCaptureHold = announceHold('capture', order.id);
    landedDuringCapture.current = false;
    setPhotoBusy(true); setPhotoMsg('');
    const errors: string[] = [];
    try {
      for (const f of Array.from(files)) {
        try {
          const ph = await compressImageToDataUrl(f);
          // the capture is the only copy — it enters the DURABLE stash
          // before anything else is attempted
          const entry: StashedPhoto = { ...ph, shipment_id: null, order_id: order.id, ts: Date.now(), actor: userName, key: newStashKey() };
          if (photoTarget.current === 'pending') {
            // a shipment that landed while this capture was compressing
            // already snapshotted its pending set — such photos become
            // RECOVERED (explicit placement) so they cannot silently ride
            // the NEXT box. The same conservative classification applies
            // when NO cross-tab transport works (no BroadcastChannel and
            // no usable localStorage): another tab's landing would be
            // invisible, so ordinary auto-attach cannot be assumed safe.
            // Applies ONLY to pending captures: a direct row-attach below
            // is explicitly bound to its chosen shipment and has no drift
            // risk (and its CAS states assume recovered: false).
            const missedLanding = landedDuringCapture.current;
            const noCoord = !coordAvailable();
            const pendingEntry = missedLanding || noCoord ? { ...entry, recovered: true } : entry;
            if (!(await stashUpsert(pendingEntry))) errors.push(`${f.name}: kept for this shipment, but this device's storage is unavailable — it survives only while this page stays open.`);
            else if (missedLanding) errors.push(`${f.name}: a shipment was created while this photo was processing — it is kept as a "recovered" photo: press "use" to allow it onto the next shipment, or attach it to a shipment row directly.`);
            else if (noCoord) errors.push(`${f.name}: this browser cannot coordinate between tabs, so the photo is kept as a "recovered" photo — press "use" to allow it onto the next shipment, or attach it to a shipment row directly.`);
            await refreshPendingView();
          } else {
            const shipmentId = photoTarget.current;
            // durability FIRST: the entry is stashed, bound to its target
            // shipment, before any network work — a crash or reload
            // mid-upload leaves a bound entry that auto-replays on reopen
            // (the server's same-content replay dedupes a committed one)
            const bindDurable = await stashUpsert({ ...entry, shipment_id: shipmentId });
            if (!bindDurable) {
              errors.push(`${f.name}: this device's storage is unavailable — the photo survives only while this page stays open.`);
            }
            const boundState = { shipment_id: shipmentId, recovered: false };
            const r = await tryUpload(shipmentId, ph);
            if (r === 'ok') {
              // attached and verified — release the stashed copy (CAS: a
              // tab that already reclassified it wins)
              await stashMutateIf(entry.key, boundState, null);
            } else if (r === 'refused') {
              // stays durable, unbound and RECOVERED: visible, never
              // auto-attached to a different box
              const res = await stashMutateIf(entry.key, boundState, { ...entry, shipment_id: null, recovered: true });
              await refreshPendingView();
              errors.push(`${f.name}: refused — the quota (5 photos / 5MB) is full, the shipment was voided, or this exact photo already rides another box of this order. Kept in the pending list marked "recovered"${res.ok && res.durable ? '' : ' (storage unavailable — it survives only while this page stays open)'}: press "use" to allow it onto the next shipment, or remove it.`);
            } else {
              errors.push(bindDurable
                ? `${f.name}: did not attach (transport error) — saved on this device and auto-retried next time this dialog opens.`
                : `${f.name}: did not attach AND could not be saved to this device (storage unavailable) — it survives only while this page stays open. Retry now or re-take the photo.`);
            }
          }
        } catch (e: unknown) {
          errors.push(e instanceof Error ? e.message : `${f.name}: failed`);
        }
      }
      if (photoTarget.current !== 'pending') reloadPhotos();
      if (errors.length > 0) setPhotoMsg(errors.join(' '));
    } finally {
      capturingRef.current = false;
      releaseCaptureHold();
      setPhotoBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // attach the pre-ship captures to the shipment that just came into
  // existence. The stash stays the backing store throughout: a verified
  // attach removes its entry, a refusal leaves it unbound and visible, an
  // ambiguous error re-binds it to this shipment for auto-retry — never
  // silently dropped, never blocking the shipment
  const uploadPendingPhotos = async (shipmentId: number) => {
    landingRef.current = true; // new captures refuse while we consume
    // heartbeat-held so a long-running landing (many uploads, slow IDB)
    // never ages out of other tabs' view; released in the finally
    const releaseLandingHold = announceHold('landing', order.id);
    try {
    // an in-flight capture (compression runs before the stash write) —
    // in THIS tab or another — must become visible before the snapshot,
    // or it would miss this shipment and drift to a later one; bounded
    // wait so a wedged encoder cannot deadlock shipping — after the
    // cap, a straggler is flagged and becomes RECOVERED, never an
    // ordinary pending photo
    for (let i = 0; i < 100 && (capturingRef.current || remoteCaptureActive(order.id)); i++) await new Promise(r => setTimeout(r, 100));
    if (capturingRef.current) landedDuringCapture.current = true;
    // recovered entries are excluded: evidence never migrates to a
    // different box without the operator's explicit per-photo "use"
    const { photos: rawStash, readOk: pendReadOk } = await readStash(order.id);
    let blindDurable = true;
    if (!pendReadOk) {
      // a BLIND landing: real pending photos may exist unreadable; mark
      // it durably (localStorage — a separate channel that often
      // survives an IndexedDB failure) AND in page memory, so the next
      // successful read converts them to recovered instead of letting
      // them ride the NEXT box
      blindDurable = markLandingBlind(order.id);
    }
    const stashPhotos = pendReadOk ? await reclassifyBlind(rawStash) : rawStash;
    const mine = stashPhotos.filter(s => s.shipment_id === null && !s.recovered);
    const readWarning = pendReadOk ? ''
      : blindDurable
        ? 'Warning: saved photos on this device could not be read — some pending photos may not have attached; they will resurface as "recovered" photos once storage is readable again.'
        : 'Warning: saved photos on this device could not be read AND the recovery marker could not be persisted — keep this page open until storage recovers, or review this order’s saved photos manually before shipping another box.';
    if (mine.length === 0) { if (readWarning) setPhotoMsg(readWarning); return; }
    let refused = 0, errored = 0, attached = 0, allDurable = true;
    for (const s of mine) {
      // bind FIRST via CAS: applies only if the entry is still an
      // ordinary unbound pending photo — a tab that discarded, attached,
      // or reclassified it since the snapshot wins, and we skip. A
      // successful bind means a crash mid-upload replays against THIS
      // shipment on reopen (deduped server-side): cross-shipment
      // migration is impossible
      const bindRes = await stashMutateIf(s.key, { shipment_id: null, recovered: false }, { ...s, shipment_id: shipmentId });
      if (!bindRes.ok) continue;
      if (!bindRes.durable) allDurable = false;
      const boundState = { shipment_id: shipmentId, recovered: false };
      const r = await tryUpload(shipmentId, s, s.actor || userName);
      if (r === 'ok') {
        attached += 1;
        const res = await stashMutateIf(s.key, boundState, null);
        if (res.ok && !res.durable) allDurable = false;
      } else if (r === 'refused') {
        // refused by the very shipment it was meant for — it becomes a
        // recovered entry, visible and never auto-consumed again
        refused += 1;
        const res = await stashMutateIf(s.key, boundState, { ...s, shipment_id: null, recovered: true });
        if (res.ok && !res.durable) allDurable = false;
      } else {
        errored += 1; // stays bound to this shipment for safe replay
      }
    }
    await refreshPendingView();
    const parts: string[] = [];
    if (readWarning) parts.push(readWarning);
    if (refused > 0) parts.push(`${refused} photo(s) refused (quota full, shipment voided, or already on another box of this order) — kept pending, marked "recovered"; press "use" to allow one onto the next shipment.`);
    if (errored > 0) parts.push(`${errored} photo(s) did not attach — saved on this device and auto-retried next time this dialog opens.`);
    if (!allDurable) parts.push(`Warning: this device's storage is unavailable — unattached photos survive only while this page stays open.`);
    if (parts.length > 0) setPhotoMsg(parts.join(' '));
    if (attached > 0 || refused > 0 || errored > 0) reloadPhotos();
    } finally {
      landingRef.current = false;
      releaseLandingHold();
    }
  };

  const removePhoto = async (photoId: number, shipmentId: number) => {
    if (!window.confirm('Remove this package photo? The removal is audited — its thumbnail and fingerprint stay in the audit history.')) return;
    await doDeletePhoto({ photo_id: photoId, shipment_id: shipmentId, actor: userName }).catch(() => null);
    reloadPhotos();
  };

  // the full image loads on demand — list rows carry only thumbnails
  const enlargePhoto = async (photoId: number, shipmentId: number) => {
    try {
      const res = await doGetPhoto({ photo_id: photoId, shipment_id: shipmentId }) as { image_data?: string }[] | null;
      const row = Array.isArray(res) && res.length > 0 ? res[0] : null;
      if (row?.image_data) setViewPhoto(String(row.image_data));
      else setPhotoMsg('Could not load the full photo — it may have been removed.');
    } catch {
      setPhotoMsg('Could not load the full photo — retry.');
    }
  };

  // refs, not state: React re-renders lag double-clicks, and these
  // buttons spend REAL money
  const purchaseInFlight = useRef(false);
  const refundInFlight = useRef(false);
  const manualInFlight = useRef(false);
  const pushInFlight = useRef(false);

  const chosen = packLines
    .map(l => ({ line: l, qty: (qtys[Number(l.order_item_id)] ?? '').trim() }))
    .filter(c => c.qty !== '' && Number(c.qty) > 0);
  // the other orders this box carries: those with a line in it (1790109100).
  // The database refuses a box naming an order it holds nothing of.
  const chosenOtherIds = [...new Set(chosen.map(c => Number(c.line.order_id)))].filter(id => id !== Number(order.id));
  const leadInBox = chosen.some(c => Number(c.line.order_id) === Number(order.id));
  const isPartial = packLines.some(l => {
    const q = (qtys[Number(l.order_item_id)] ?? '').trim();
    return Number(q || 0) !== Number(l.remaining_qty);
  }) || packLines.some(l => Number(l.shipped_qty) > 0 || Number(l.attributed_qty) > 0);

  const validateChosen = (): string | null => {
    if (peersLoading) return 'Still checking for other paid orders to this address — try again in a moment.';
    if (chosen.length === 0) return 'Enter a quantity on at least one line — a box must contain something.';
    if (!leadInBox) return `Put at least one line of ${order.order_number} in this box — the label goes out under that order. To ship only the other orders, open the Ship dialog from one of them.`;
    for (const c of chosen) {
      if (!QTY_RE.test(c.qty)) return `${c.line.sku_code}: quantity must be a positive number (max 2 decimals).`;
      if (Number(c.qty) > Number(c.line.remaining_qty)) return `${c.line.sku_code}: only ${fmtNum(c.line.remaining_qty)} remaining to pack (the rest is already in another shipment or draft).`;
    }
    return null;
  };

  // weight prefill: sum of chosen qty x unit weight (+ box tare setting),
  // oz -> lb, 1 decimal. Frozen once the operator edits it by hand.
  const missingWeightSkus = chosen.filter(c => c.line.unit_weight_oz == null).map(c => c.line.sku_code);
  const calcWeightLb = () => {
    const oz = chosen.reduce((s, c) => s + Number(c.qty || 0) * Number(c.line.unit_weight_oz || 0), 0)
      + Number(settings.default_box_tare_oz || 0);
    return oz > 0 ? String(Math.max(0.1, Math.round((oz / 16) * 10) / 10)) : '';
  };
  useEffect(() => {
    if (!weightTouched) setWeight(calcWeightLb());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(qtys), packable.length, weightTouched]);

  // ---- packaging: box (L/W/H) or polymailer (L/W only — Shippo parcels
  // require a height, so soft packs send a nominal 1 inch) ----
  const [packaging, setPackaging] = useState<'box' | 'polymailer'>('box');
  const POLYMAILER_HEIGHT = '1';
  const heightVal = packaging === 'polymailer' ? POLYMAILER_HEIGHT : dims.height;

  // ---- insurance: the customer's upstream insurance fee (override wins)
  // decides the DEFAULT; the insured value is this box's contents at
  // order prices, editable like the weight (freeze on manual edit) ----
  // a box carrying several orders (1790109100) is insured for what they all paid
  const insuranceFee = boxOrders.reduce((t, o) => t + Math.round(Number(o.shipping_insurance_override_usd ?? o.shipping_insurance_usd ?? 0) * 100), 0) / 100;
  const customerInsured = insuranceFee > 0;
  const [insureBox, setInsureBox] = useState(customerInsured);
  // the box's other orders load after the dialog opens and the operator may
  // tick or untick them (1790109100): until the operator sets Insure by hand,
  // it follows whether any order in the box paid for insurance
  const [insureTouched, setInsureTouched] = useState(false);
  useEffect(() => {
    if (!insureTouched) setInsureBox(customerInsured);
  }, [customerInsured, insureTouched]);
  const [insuredValue, setInsuredValue] = useState('');
  const [insuredTouched, setInsuredTouched] = useState(false);
  // Shippo's insurance premium rate: $1.27 per $100 of declared value
  const SHIPPO_INS_RATE_PER_100 = 1.27;
  const calcInsuredValue = () => {
    // house rule (Ian): the customer's insurance fee BUYS coverage at
    // Shippo's rate — insured value = fee / $1.27 x $100, floored to
    // cents so the premium never exceeds what the customer paid
    // ($7 fee -> $551.18 insured). Orders with no fee (manual tick)
    // fall back to this box's contents value at order prices.
    if (insuranceFee > 0) return (Math.floor((insuranceFee / SHIPPO_INS_RATE_PER_100) * 100 * 100) / 100).toFixed(2);
    const v = chosen.reduce((s, c) => s + Number(c.qty || 0) * Number(c.line.unit_price_usd || 0), 0);
    return v > 0 ? (Math.round(v * 100) / 100).toFixed(2) : '';
  };
  useEffect(() => {
    if (!insuredTouched) setInsuredValue(calcInsuredValue());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(qtys), packable.length, insuredTouched, insuranceFee]);

  // (part-out provenance picker removed 2026-08-31 per Ian — box
  // provenance matters on Receiving transfers, not order shipments)

  // preselect the app-wide default ship-from, and SELF-HEAL a selection
  // that no longer resolves to an active address (the other admin archived
  // it or moved the default mid-session) — falling back to the current
  // default or to unselected. A changed selection changes quoteSig, so
  // stale rates invalidate with it.
  // ship-from preselection: the signed-in admin's OWN default first (per
  // Ian — a label he packs must not silently carry Paige's return address
  // because the global default was hers), then the global default flag
  const myDefault = myShipFromId(settings, userName);
  useEffect(() => {
    if (addresses.length === 0) return;
    const cur = addresses.find(a => String(a.id) === shipFrom);
    if (cur?.active) return;
    const mine = addresses.find(a => a.active && String(a.id) === myDefault);
    const d = mine || addresses.find(a => a.active && a.is_default_ship_from);
    setShipFrom(d ? String(d.id) : '');
  }, [addresses, shipFrom, myDefault]);
  const fromRow = addresses.find(a => String(a.id) === shipFrom) || null;
  // return-address preselection: the ship-from's saved pairing (Receiving >
  // Addresses), applied only when a ship-from is chosen (or changed). While
  // the ship-from stays, the value is the operator's: a picked address that
  // gets archived becomes '' (pick again), never the pairing or the
  // ship-from. A pairing to an archived address also yields '' — never a
  // silent fall back to the ship-from, which may be the address the
  // operator set a return address to keep OFF the label.
  const pairedReturn = fromRow?.return_address_id == null ? null
    : addresses.find(a => Number(a.id) === Number(fromRow.return_address_id)) || null;
  useEffect(() => {
    // an empty list is a load in flight (useLoadAction's while-loading
    // value), not every address archived — the ship-from effect's guard
    if (!shipFrom || addresses.length === 0) return;
    if (returnFor === shipFrom) {
      const cur = /^\d+$/.test(returnTo) ? addresses.find(a => String(a.id) === returnTo) : null;
      if (/^\d+$/.test(returnTo) && !cur?.active) setReturnTo('');
      return;
    }
    const from = addresses.find(a => String(a.id) === shipFrom);
    if (!from) return;
    const pairedId = from.return_address_id == null ? null : Number(from.return_address_id);
    const paired = pairedId == null ? null : addresses.find(a => Number(a.id) === pairedId);
    setReturnTo(pairedId == null ? 'same' : paired?.active ? String(paired.id) : '');
    setReturnFor(shipFrom);
  }, [addresses, shipFrom, returnTo, returnFor]);
  const returnRow = /^\d+$/.test(returnTo)
    ? addresses.find(a => String(a.id) === returnTo && a.active) || null
    : null;
  // what stops a quote or purchase on the return address, said up front
  const returnBlocker = !fromRow || returnTo === 'same' || returnRow ? ''
    : returnTo === '' && pairedReturn && !pairedReturn.active
      ? `"${fromRow.label}" returns to "${pairedReturn.label}", which is archived — pick this label's return address (or restore "${pairedReturn.label}" on Receiving > Addresses).`
      : 'The return address picked for this label is no longer active — pick the return address again.';
  // row boundary: the transport re-types digit-only text (ZIPs, phones)
  // as JS numbers — Shippo 400s a numeric zip ("Invalid input type for
  // field: zip") and the draft CAS compares jsonb content where 92122
  // and "92122" differ — so every address field is re-strung here and
  // only strung values enter payloads and CAS snapshots
  const s = (v: unknown): string => (v == null ? '' : String(v));
  // for the ship-FROM CAS: the server compares its jsonb_build_object of
  // the live receive_addresses row EXACTLY (IS DISTINCT FROM, no
  // normalization) — a NULL street2/phone/email is jsonb null there, so
  // the snapshot must keep null as null while still re-stringing numbers.
  // (The ship-TO side COALESCEs to '' server-side, so s() is right there.)
  const sn = (v: unknown): string | null => (v == null ? null : String(v));
  // the label's address_return (null = Shippo returns to the ship-from).
  // withPhone false on the UPS re-quote: UPS prints a phone from the
  // return block, so neither address carries one there.
  const shippoReturn = (withPhone: boolean): ShippoAddress | null => returnRow ? {
    name: s(returnRow.name), street1: s(returnRow.street1), street2: s(returnRow.street2) || undefined as unknown as string,
    city: s(returnRow.city), state: s(returnRow.state), zip: s(returnRow.zip), country: s(returnRow.country) || 'US',
    ...(withPhone ? { phone: s(returnRow.phone) || undefined as unknown as string } : {}),
    email: s(returnRow.email) || undefined as unknown as string,
  } : null;
  // the return row's content exactly as create_shipment_draft compares it
  // (null stays null, numbers re-strung — the ship-from CAS's rule)
  const returnSig = returnRow ? {
    name: sn(returnRow.name), street1: sn(returnRow.street1), street2: sn(returnRow.street2),
    city: sn(returnRow.city), state: sn(returnRow.state), zip: sn(returnRow.zip),
    country: sn(returnRow.country), phone: sn(returnRow.phone), email: sn(returnRow.email),
  } : null;
  const shipTo: ShippoAddress | null = order.address_line1 ? {
    name: s(order.contact_name) || s(order.customer_name), street1: s(order.address_line1),
    street2: s(order.address_line2) || undefined as unknown as string,
    city: s(order.city), state: s(order.state_code), zip: s(order.postal_code), country: 'US',
    // customers type anything into the upstream phone box (street
    // addresses, partial numbers) — only a plausible US phone is sent
    phone: usPhoneOrUndefined(order.contact_phone) as unknown as string,
    email: s(order.contact_email) || undefined as unknown as string,
  } : null;
  const expectedTo = {
    street1: s(order.address_line1), street2: s(order.address_line2),
    city: s(order.city), state: s(order.state_code), zip: s(order.postal_code),
  };
  // the draft compares the recipient's name too (1790110500): the label carries the name the rate was quoted
  // with, and a member can now change a paid order's name on p2collective.app until a box exists. A manual
  // record prints no label, so it keeps the address-only form.
  const expectedDraftTo = { ...expectedTo, name: s(order.contact_name) };
  // what every ship path (draft, label purchase, manual record) refuses,
  // said BEFORE the operator types a label in — the refusal after the
  // fact can only list possible causes. A manual order's address is set
  // in its order sheet; an imported one's comes from the ordering app.
  const shipBlockers = [
    order.hold_shipping ? 'On hold — turn off "Hold shipping" in the order sheet\'s Admin section, then ship it.' : '',
    !order.address_line1 ? (order.external_id
      ? 'No ship-to address — it comes from the ordering app: fix it there, then pull.'
      : 'No ship-to address — add it in the order sheet (Orders → this order → Add ship-to address).') : '',
  ].filter(Boolean);

  // rate signature: ship-from CONTENTS + ship-to + dims/weight + the CHOSEN
  // QUANTITIES (an attribution edit changes the draft, so it re-quotes).
  // Only shipment-relevant address fields enter the signature —
  // presentation flags (is_default_ship_from) flip from the OTHER admin's
  // session and must never invalidate a still-valid quote.
  const fromSig = fromRow ? {
    label: fromRow.label, name: sn(fromRow.name), street1: sn(fromRow.street1), street2: sn(fromRow.street2),
    city: sn(fromRow.city), state: sn(fromRow.state), zip: sn(fromRow.zip),
    country: sn(fromRow.country), phone: sn(fromRow.phone), email: sn(fromRow.email),
  } : null;
  const quoteSig = JSON.stringify({ shipFrom, from: fromSig, returnTo, ret: returnSig, to: expectedDraftTo, dims, packaging, weight, ins: insureBox ? insuredValue.trim() : '', chosen: chosen.map(c => [c.line.order_item_id, c.qty]) });
  useEffect(() => {
    if (ratesResult && ratesResult.sig !== quoteSig) { setRatesResult(null); setPickedRate(''); setPurchaseMsg(''); }
  }, [quoteSig, ratesResult]);

  const fetchRates = async () => {
    setMsg(''); setRatesResult(null); setPickedRate('');
    if (!shippoKey) { setMsg('Add your Shippo API token in Settings first.'); return; }
    if (!fromRow) { setMsg('Pick the ship-from address.'); return; }
    if (returnBlocker) { setMsg(returnBlocker); return; }
    if (shipBlockers.length > 0 || !shipTo) { setMsg(shipBlockers.join(' ') || 'This order has no street address.'); return; }
    const lineError = validateChosen();
    if (lineError) { setMsg(lineError); return; }
    for (const k of (packaging === 'polymailer' ? ['length', 'width'] as const : ['length', 'width', 'height'] as const)) {
      if (!QTY_RE.test(dims[k].trim()) || !(Number(dims[k]) > 0)) { setMsg(`${packaging === 'polymailer' ? 'Polymailer' : 'Box'} dimensions must be positive numbers (inches).`); return; }
    }
    if (!QTY_RE.test(weight.trim()) || !(Number(weight) > 0)) { setMsg('Weight must be a positive number (lb).'); return; }
    if (insureBox && (!QTY_RE.test(insuredValue.trim()) || !(Number(insuredValue) > 0))) {
      setMsg('Insured value must be a positive dollar amount (or untick Insure).'); return;
    }
    setRatesLoading(true);
    try {
      const res = await getRates(shippoHttp, shippoKey, {
        name: s(fromRow.name), street1: s(fromRow.street1), street2: s(fromRow.street2) || undefined as unknown as string,
        city: s(fromRow.city), state: s(fromRow.state), zip: s(fromRow.zip), country: s(fromRow.country) || 'US',
        phone: s(fromRow.phone) || undefined as unknown as string, email: s(fromRow.email) || undefined as unknown as string,
      }, shipTo, {
        length: dims.length.trim(), width: dims.width.trim(), height: heightVal.trim(),
        distance_unit: 'in', weight: weight.trim(), mass_unit: 'lb',
      }, insureBox ? { amount: insuredValue.trim(), currency: 'USD' } : null, shippoReturn(true));
      setRatesResult({ ...res, sig: quoteSig });
      if (fast) {
        const cheapest = res.rates.filter(r => paidFor(r.servicelevel?.token))
          .sort((a, b) => Number(a.amount) - Number(b.amount))[0];
        if (cheapest) setPickedRate(cheapest.object_id);
      }
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Failed to fetch rates');
    } finally {
      setRatesLoading(false);
    }
  };

  // EVERY post-purchase finalize goes through here: a THROWN action failure
  // is treated exactly like a zero-row refusal so the recovery branch
  // (pendingFinalize + label URL + transaction id) always runs
  const persistFinalize = async (shipmentId: number, result: PurchaseResult, rateFallback: string): Promise<{ ok: boolean; addressDrift: boolean; trackingCollision: boolean }> => {
    try {
      const fin = await doFinalize({
        shipment_id: shipmentId, transaction_id: result.transactionId,
        tracking_number: result.trackingNumber, label_url: result.labelUrl,
        rate_id: result.rateId || rateFallback, actor: userName,
      }) as unknown[] | null;
      const row = Array.isArray(fin) && fin.length > 0 ? fin[0] as { address_drift?: string | boolean; tracking_collision?: string | boolean } : null;
      if (!row) return { ok: false, addressDrift: false, trackingCollision: false };
      return {
        ok: true,
        addressDrift: row.address_drift === true || row.address_drift === 'true',
        trackingCollision: row.tracking_collision === true || row.tracking_collision === 'true',
      };
    } catch {
      return { ok: false, addressDrift: false, trackingCollision: false };
    }
  };
  const finWarnings = (fin: { addressDrift: boolean; trackingCollision: boolean }) => [
    fin.addressDrift ? 'WARNING: the order\'s address (or that of another order this box carries) changed since this label was quoted — the label may carry a STALE destination. Verify before shipping the box (refund/re-buy if wrong).' : '',
    fin.trackingCollision ? 'WARNING: this tracking number already appears on another recent shipment or transfer — verify at Shippo; one of the two may be a double-record.' : '',
  ].filter(Boolean).join(' ');

  // JUST-IN-TIME authoritative read of the order's packing state — the
  // upstream writers call it only once they hold the order's upstream
  // lease, so what they plan from is what the DB says then, never this
  // modal's stale hook rows
  const loadPushPackable = async (): Promise<PushPackableLine[]> => {
    const res = await fetchPackable({ order_id: order.id }) as unknown[] | null;
    return (Array.isArray(res) ? res : []).map(r => {
      const l = r as PackableLine;
      return {
        order_item_id: Number(l.order_item_id),
        product_external_id: l.product_external_id == null ? null : String(l.product_external_id),
        sku_code: l.sku_code, effective_qty: String(l.effective_qty), shipped_qty: String(l.shipped_qty),
        direct_ship: l.direct_ship, direct_fulfilled_at: l.direct_fulfilled_at, digital: l.digital,
      };
    });
  };

  const runPush = async (shipmentId: number, pushEpoch: number, carrier: string, tracking: string, items: { order_item_id: number; qty: string; sku: string }[]) => {
    // nothing upstream to tell: a storefront order (p2collective.app reads
    // its tracking straight from this app) or a manual one has no
    // ordering-app record, so there is no push and no "push skipped" warning
    if (!order.external_id) return;
    if (pushInFlight.current) return;
    pushInFlight.current = true;
    setPushMsg('Pushing to the ordering app…');
    try {
      const out = await pushShipmentUpstream({
        cfg, externalId: order.external_id || '', orderId: order.id, orderNumber: order.order_number,
        shipmentId, pushEpoch, carrier, tracking,
        shippedItems: items.map(i => ({ sku: i.sku, qty: i.qty })),
        loadPackable: loadPushPackable, userName,
        appendNote: doAppendNote, markPushed: doMarkPushed, claimLease: doClaimLease, releaseLease: doReleaseLease,
      });
      setPushMsg(out.message);
      reloadShipments();
    } finally {
      pushInFlight.current = false;
    }
  };

  const purchase = async () => {
    if (purchaseInFlight.current) return;   // synchronous double-click guard
    purchaseInFlight.current = true;
    setPurchasing(true); setPurchaseMsg('');
    try {
      const rate = ratesResult?.rates.find(r => r.object_id === pickedRate);
      if (!rate || !shipTo || !fromRow) { setPurchaseMsg('Pick a rate first.'); return; }
      if (fast && !paidFor(rate.servicelevel?.token)
        && !window.confirm(`This member paid for ${fastLabel}. You picked ${rate.provider} ${rate.servicelevel?.name || rate.servicelevel?.token || 'another service'}, which is not that. Buy it anyway?`)) {
        return;
      }
      // Shippo refuses purchases whose address_from has no phone or no
      // email ("address_from.phone/email must not be empty") — refuse
      // HERE, before a draft is created, so the fix is one field instead
      // of a draft-recovery loop
      {
        const missing = [!s(fromRow.phone).trim() && 'phone', !s(fromRow.email).trim() && 'email'].filter(Boolean) as string[];
        if (missing.length > 0) {
          const list = missing.join(' or ');
          const pron = missing.length > 1 ? 'them' : 'it';
          setPurchaseMsg(`"${fromRow.label}" has no ${list} — Shippo refuses label purchases without a ship-from ${list}. Add ${pron} on Receiving > Addresses${missing.includes('phone') ? ' (UPS purchases are re-quoted without the phone so it never prints on the label)' : ''}, then re-fetch rates.`);
          return;
        }
      }
      // belt for races the invalidation effect can't win
      if (ratesResult!.sig !== quoteSig) {
        setPurchaseMsg('The shipment details changed after these rates were fetched — re-fetch rates.');
        setRatesResult(null); setPickedRate('');
        return;
      }
      const lineError = validateChosen();
      if (lineError) { setPurchaseMsg(lineError + ' Nothing was purchased.'); return; }
      if (returnBlocker) { setPurchaseMsg(returnBlocker + ' Nothing was purchased.'); return; }
      // UPS prints the sender phone on the label's return address, and
      // UPS is the one major carrier that doesn't require one (USPS does
      // at purchase). Re-quote the identical shipment — same parcel AND
      // same insurance — WITHOUT the phone and carry the matching rate
      // (same service, same price) through the draft -> purchase ->
      // finalize spine so nothing prints. Any hiccup, or a price/service
      // mismatch, falls back to the original rate — a printed phone
      // beats a failed or repriced label. (Ported from the PRT app.)
      let buyRate = rate;
      if (/\bups\b/i.test(String(rate.provider))) {
        try {
          const res2 = await getRates(shippoHttp, shippoKey, {
            name: s(fromRow.name), street1: s(fromRow.street1), street2: s(fromRow.street2) || undefined as unknown as string,
            city: s(fromRow.city), state: s(fromRow.state), zip: s(fromRow.zip), country: s(fromRow.country) || 'US',
            email: s(fromRow.email) || undefined as unknown as string,
          }, shipTo, {
            length: dims.length.trim(), width: dims.width.trim(), height: heightVal.trim(),
            distance_unit: 'in', weight: weight.trim(), mass_unit: 'lb',
          }, insureBox ? { amount: insuredValue.trim(), currency: 'USD' } : null, shippoReturn(false));
          const match = res2.rates.find(r2 => r2.provider === rate.provider
            && (r2.servicelevel?.token || r2.servicelevel?.name) === (rate.servicelevel?.token || rate.servicelevel?.name)
            && r2.amount === rate.amount && r2.currency === rate.currency);
          if (match) buyRate = match;
        } catch { /* re-quote failed — buy the original rate */ }
      }
      const expectedFrom = {
        name: sn(fromRow.name), street1: sn(fromRow.street1), street2: sn(fromRow.street2),
        city: sn(fromRow.city), state: sn(fromRow.state), zip: sn(fromRow.zip),
        country: sn(fromRow.country), phone: sn(fromRow.phone), email: sn(fromRow.email),
      };
      // 1. DRAFT FIRST, atomic with its attribution — the server re-proves
      //    every gate row-locked (remaining, money, ship-to, ship-from)
      let draftId: number | null = null;
      let claimedAt = '';
      try {
        const res = await doCreateDraft({
          order_id: order.id, group_buy_id: groupBuyId ?? '',
          ship_from_address_id: Number(shipFrom),
          expected_from: JSON.stringify(expectedFrom), expected_to: JSON.stringify(expectedDraftTo),
          parcel: JSON.stringify({
            length: dims.length.trim(), width: dims.width.trim(), height: heightVal.trim(),
            distance_unit: 'in', weight: weight.trim(), mass_unit: 'lb', packaging,
            ...(insureBox ? { insurance_amount_usd: insuredValue.trim() } : {}),
          }),
          carrier: buyRate.provider, servicelevel: buyRate.servicelevel?.name || buyRate.servicelevel?.token || '',
          rate_amount: buyRate.amount, rate_currency: buyRate.currency, shippo_rate_id: buyRate.object_id,
          items: JSON.stringify(chosen.map(c => ({ order_item_id: String(c.line.order_item_id), qty: c.qty }))),
          box: '', note: note.trim(), actor: userName,
          // the address_return the rate was quoted with ('' = the ship-from)
          return_address_id: returnRow ? String(returnRow.id) : '',
          expected_return: returnSig ? JSON.stringify(returnSig) : '',
          // the other orders this box carries (1790109100)
          with_order_ids: chosenOtherIds.join(','),
        }) as unknown[] | null;
        const row = Array.isArray(res) && res.length > 0 ? res[0] as { id: string; claimed_at?: string } : null;
        draftId = row ? Number(row.id) : null;
        claimedAt = row?.claimed_at || '';
      } catch (e: unknown) {
        const m = e instanceof Error ? e.message : '';
        setPurchaseMsg(m.includes('shipments_rate_unique')
          ? 'This exact rate was already purchased (double-click?) — check the shipments below before buying again.'
          : (m || 'Failed to save the shipment draft.') + ' Nothing was saved or purchased.');
        return;
      }
      if (!draftId) {
        setPurchaseMsg(`Draft not saved — nothing was purchased. Possible causes: a quantity exceeds what remains to pack (another box may have just taken it), the order went on hold / its payment state changed, its ship-to name or address changed since the quote (the member can change a paid order's until it is boxed), or the ship-from or return address was edited or archived${boxIds.length > 0 ? ', or one of the other orders in this box changed (hold, payment, name or address)' : ''} — reload and re-quote.`);
        reloadPackable(); reloadShipments(); reloadPeers();
        return;
      }
      // the pre-ship package photos attach to the draft NOW — before any
      // money moves, so even a failed purchase leaves the evidence with
      // its draft (failures stay pending and visible, never blocking)
      await uploadPendingPhotos(draftId);
      // 1.5 Shippo ORDER for the notification emails: created (free)
      // BEFORE the heartbeat, so its network latency can never widen
      // the window between lease refresh and the money POST (Codex
      // review: an /orders/ stall past the lease age lets another
      // session re-claim and double-buy). Stored on the draft so
      // retries reuse it. FAIL-SOFT — an unlinked label still ships;
      // the outcome line says so. Test mode never links: a test order
      // would earn a permanent "shippo emails" chip for a label that
      // will never email anyone.
      let shippoOrderId: string | null = null;
      let orderLinkError: string | null = null;
      if (shipTo.email && !testMode) {
        const orderRes = await createShippoOrder(shippoHttp, shippoKey, {
          to: shipTo, orderNumber: order.order_number, weightLb: weight.trim(),
          lineItems: chosen.map(c => ({
            title: c.line.product_name || c.line.sku_code, sku: c.line.sku_code,
            quantity: Math.max(1, Math.round(Number(c.qty)) || 1),
          })),
        });
        shippoOrderId = orderRes.id; orderLinkError = orderRes.error;
        if (shippoOrderId) await doSetShippoOrder({ shipment_id: draftId, shippo_order_id: shippoOrderId }).catch(() => null);
      }
      // 2. HEARTBEAT immediately before money moves
      if (claimedAt) {
        const hb = await doClaim({ shipment_id: draftId, prior_claimed_at: claimedAt, actor: userName }) as unknown[] | null;
        const hbRow = Array.isArray(hb) && hb.length > 0 ? hb[0] as { claimed_at?: string } : null;
        if (!hbRow) {
          setPurchaseMsg(`Not purchased — this draft was deleted or claimed by another session while this page was idle, or the order's address/hold/payment state changed${boxIds.length > 0 ? ' (or that of another order in this box)' : ''}, or the ship-from or return address was edited or archived. Nothing was charged; reload and re-quote.`);
          reloadShipments();
          return;
        }
        claimedAt = hbRow.claimed_at || claimedAt;
      }
      // 3. buy the label (single attempt inside)
      let result: PurchaseResult;
      try {
        result = await purchaseLabel(shippoHttp, shippoKey, buyRate.object_id, shippoOrderId);
      } catch (e: unknown) {
        if (e instanceof ShippoPurchaseRefusedError && claimedAt) {
          await doClearLease({ shipment_id: draftId, claimed_at: claimedAt, actor: userName }).catch(() => null);
        }
        // an address_from refusal is baked into the RATE (Shippo froze the
        // ship-from at quote time) — retrying the same rate can never
        // succeed, so say so instead of inviting a retry loop
        setPurchaseMsg((e instanceof Error ? e.message : 'Purchase failed')
          + (e instanceof ShippoPurchaseRefusedError && /address_(from|return)/i.test(e.message)
            ? ' — this rate was quoted with the ship-from and return address as they were then; fixing an address does NOT fix the rate. Add the missing field on Receiving > Addresses first, then delete the draft below (it verifies no label first) and re-fetch rates.'
            : ' — the draft is saved below; retry or delete it there.'));
        reloadShipments();
        return;
      }
      // 4. persist — retryable from memory if this write fails or THROWS
      const fin = await persistFinalize(draftId, result, buyRate.object_id);
      if (!fin.ok) {
        setPendingFinalize(m => ({ ...m, [draftId!]: result }));
        setPurchaseMsg(`LABEL PURCHASED (transaction ${result.transactionId}) but saving failed — label: ${result.labelUrl} — use "Retry save" on the shipment below; do NOT purchase again.`);
        reloadShipments();
        return;
      }
      setSuccess(result);
      const shippedItems = chosen.map(c => ({ order_item_id: Number(c.line.order_item_id), qty: c.qty, sku: c.line.sku_code }));
      onShipped(chosen.map(c => ({ product_id: Number(c.line.product_id), qty: Number(c.qty) })));
      setRatesResult(null); setPickedRate('');
      reloadPackable(); reloadShipments(); reloadPeers(); reload();
      const warn = finWarnings(fin);
      if (warn) setPurchaseMsg(warn);
      // an unlinked label is a box Shippo will silently never email
      // about — say it while the operator can still act, and name the
      // action (the bare fact alone leaves them guessing)
      if (!shippoOrderId && shipTo.email && !testMode) {
        setPurchaseMsg(prev => [prev, UNLINKED_LABEL_NOTE,
          orderLinkError ? `Shippo's response to the order create: ${orderLinkError}` : ''].filter(Boolean).join(' '));
      }
      // a just-created draft is born at push_epoch 0; a flip that raced
      // this purchase bumps it and the stamp CAS refuses
      await runPush(draftId, 0, rate.provider, result.trackingNumber || '', shippedItems);
    } finally {
      purchaseInFlight.current = false;
      setPurchasing(false);
    }
  };

  const recordManual = async () => {
    if (manualInFlight.current) return;
    manualInFlight.current = true;
    setManualBusy(true); setMsg('');
    try {
      if (shipBlockers.length > 0) { setMsg(shipBlockers.join(' ')); return; }
      const carrier = mCarrier === 'other' ? mCarrierOther.trim() : mCarrier;
      if (!carrier) { setMsg('Pick or type the carrier.'); return; }
      if (fast && !window.confirm(`This member paid for ${fastLabel}. Record this box only if its label is ${fastLabel}. Record it?`)) return;
      // tracking stays a string end-to-end; a re-typed JS number past safe
      // range would be silently rounded — fail closed (platform precedent)
      if (typeof (mTracking as unknown) === 'number' && !Number.isSafeInteger(mTracking as unknown as number)) { setMsg('Tracking number unreadable — re-enter it.'); return; }
      if (!mTracking.trim()) { setMsg('Enter the tracking number from the label.'); return; }
      if (mCost.trim() !== '' && (!QTY_RE.test(mCost.trim()) || !(Number(mCost) > 0))) { setMsg('Cost must be a positive number, or blank.'); return; }
      const lineError = validateChosen();
      if (lineError) { setMsg(lineError); return; }
      const expectedFrom = fromRow ? {
        name: sn(fromRow.name), street1: sn(fromRow.street1), street2: sn(fromRow.street2),
        city: sn(fromRow.city), state: sn(fromRow.state), zip: sn(fromRow.zip),
        country: sn(fromRow.country), phone: sn(fromRow.phone), email: sn(fromRow.email),
      } : null;
      let recordedId: number | null = null;
      try {
        const res = await doRecordManual({
          order_id: order.id, group_buy_id: groupBuyId ?? '',
          ship_from_address_id: fromRow ? String(fromRow.id) : '',
          expected_from: expectedFrom ? JSON.stringify(expectedFrom) : '{}',
          expected_to: JSON.stringify(expectedTo),
          carrier, tracking_number: mTracking.trim(), cost: mCost.trim(),
          items: JSON.stringify(chosen.map(c => ({ order_item_id: String(c.line.order_item_id), qty: c.qty }))),
          box: '', note: note.trim(), actor: userName,
          // the other orders this box carries (1790109100)
          with_order_ids: chosenOtherIds.join(','),
        }) as unknown[] | null;
        const row = Array.isArray(res) && res.length > 0 ? res[0] as { id: string } : null;
        recordedId = row ? Number(row.id) : null;
      } catch (e: unknown) {
        // a born-finalized insert may have committed before an error
        // surfaced — say so honestly instead of "nothing was recorded"
        setMsg((e instanceof Error ? e.message : 'Recording failed') + ' — the record may or may not have saved; check the shipments list below before re-entering.');
        reloadShipments();
        return;
      }
      if (!recordedId) {
        setMsg(`Not recorded — possible causes: a quantity exceeds remaining, this tracking number is already on a shipment or transfer from the last 120 days (retyped a label that's already recorded?), the order's hold/payment/address state changed${boxIds.length > 0 ? ' (or that of another order in this box)' : ''}, or the ship-from address was edited. Nothing was saved.`);
        reloadPackable(); reloadShipments(); reloadPeers();
        return;
      }
      await uploadPendingPhotos(recordedId);
      setManualSuccess(mTracking.trim());
      const shippedItems = chosen.map(c => ({ order_item_id: Number(c.line.order_item_id), qty: c.qty, sku: c.line.sku_code }));
      onShipped(chosen.map(c => ({ product_id: Number(c.line.product_id), qty: Number(c.qty) })));
      reloadPackable(); reloadShipments(); reloadPeers(); reload();
      await runPush(recordedId, 0, carrier, mTracking.trim().toUpperCase().replace(/\s/g, ''), shippedItems);
    } finally {
      manualInFlight.current = false;
      setManualBusy(false);
    }
  };

  // EVERY successful finalize — primary, retry, recovery — converges here:
  // session pool decrement, reloads, and the automatic Base44 push. A
  // recovered shipment must reach the same postconditions as a happy-path
  // one, or Base44 silently lacks its tracking until someone notices.
  const shipmentLanded = async (s: ShipmentRow, carrier: string, tracking: string) => {
    // consume pending captures on EVERY landing path — including draft
    // recovery (retryFinalize / recoverByTxn / retryPurchase), which
    // never ran the new-shipment attach. A photo taken for the open box
    // must not stay unbound and drift to a later shipment. Idempotent:
    // the new-shipment paths already attached theirs, so this no-ops.
    await uploadPendingPhotos(s.id);
    const items = (s.items || []).map(i => ({ order_item_id: Number(i.order_item_id), qty: String(i.qty), sku: i.sku_code }));
    onShipped((s.items || []).map(i => ({ product_id: Number(i.product_id), qty: Number(i.qty) })));
    reloadPackable(); reloadShipments(); reloadPeers(); reload();
    await runPush(s.id, Number(s.push_epoch || 0), carrier, tracking, items);
  };

  // ---- draft recovery + refund controls (ports of the transfers panel) ----
  const retryFinalize = async (s: ShipmentRow) => {
    const pending = pendingFinalize[s.id];
    if (!pending) return;
    const fin = await persistFinalize(s.id, pending, s.shippo_rate_id || '');
    if (fin.ok) {
      setPendingFinalize(m => { const n = { ...m }; delete n[s.id]; return n; });
      setRowMsg(m => ({ ...m, [s.id]: finWarnings(fin) || 'Saved.' }));
      await shipmentLanded(s, s.carrier || '', pending.trackingNumber || '');
    } else setRowMsg(m => ({ ...m, [s.id]: 'Save failed again — the label URL is preserved here; keep retrying.' }));
  };

  const recoverByTxn = async (s: ShipmentRow) => {
    const txn = (recoverTxn[s.id] || '').trim();
    if (!txn) { setRowMsg(m => ({ ...m, [s.id]: 'Paste the transaction id from the error message or the Shippo dashboard.' })); return; }
    try {
      const result = await getTransaction(shippoHttp, shippoKey, txn);
      // RATE-BOUND: the draft's stored rate is the proof of ownership
      if (!s.shippo_rate_id || result.rateId !== s.shippo_rate_id) {
        setRowMsg(m => ({ ...m, [s.id]: `That transaction was purchased against a different rate than this draft (transaction rate ${result.rateId || 'unknown'}, draft rate ${s.shippo_rate_id || 'missing'}) — refusing to attach it.` }));
        return;
      }
      const fin = await persistFinalize(s.id, result, result.rateId || '');
      if (fin.ok) { setRowMsg(m => ({ ...m, [s.id]: finWarnings(fin) || 'Recovered and saved.' })); await shipmentLanded(s, s.carrier || '', result.trackingNumber || ''); }
      else setRowMsg(m => ({ ...m, [s.id]: 'Transaction found but saving failed — retry.' }));
    } catch (e: unknown) {
      setRowMsg(m => ({ ...m, [s.id]: e instanceof Error ? e.message : 'Recovery failed' }));
    }
  };

  const retryPurchase = async (s: ShipmentRow) => {
    if (purchaseInFlight.current || !s.shippo_rate_id) return;
    purchaseInFlight.current = true;
    try {
      let existing: Awaited<ReturnType<typeof findTransactionByRate>>;
      try {
        existing = await findTransactionByRate(shippoHttp, shippoKey, s.shippo_rate_id, s.created_at);
      } catch (e: unknown) {
        setRowMsg(m => ({ ...m, [s.id]: e instanceof Error ? e.message : 'Could not verify with Shippo — not purchasing.' }));
        return;
      }
      if (existing) {
        const fin0 = await persistFinalize(s.id, existing, s.shippo_rate_id);
        if (fin0.ok) { setRowMsg(m => ({ ...m, [s.id]: finWarnings(fin0) || 'An existing label was found and recovered.' })); await shipmentLanded(s, s.carrier || '', existing.trackingNumber || ''); }
        else setRowMsg(m => ({ ...m, [s.id]: `An existing label was found (${existing.transactionId}) but saving failed — retry.` }));
        return;
      }
      if (s.purchase_attempted_at) {
        await doClearAttempt({ shipment_id: s.id, observed_attempted_at: s.purchase_attempted_at, actor: userName }).catch(() => null);
      }
      if (!window.confirm('No existing label found at Shippo for this rate. Buy it now? Note: rates expire after ~7 days.')) return;
      // reuse the draft's Shippo order (created before the first
      // attempt); an old draft without one gets a fresh order now so
      // the retried label still emails the customer. BEFORE the claim,
      // so order-create latency never widens the lease-to-purchase
      // window (a stray order for a claim that then refuses is free
      // clutter, and the stored id gets reused next attempt). Test
      // mode never links (same rationale as the primary path).
      let shippoOrderId: string | null = s.shippo_order_id || null;
      let orderLinkError: string | null = null;
      if (!shippoOrderId && shipTo?.email && !testMode) {
        const orderRes = await createShippoOrder(shippoHttp, shippoKey, {
          to: shipTo, orderNumber: order.order_number,
          // the draft's own parcel snapshot carries the quoted weight
          weightLb: String(s.parcel?.weight ?? ''),
          lineItems: (s.items || []).map(i => ({
            title: i.sku_code, sku: i.sku_code,
            quantity: Math.max(1, Math.round(Number(i.qty)) || 1),
          })),
        });
        shippoOrderId = orderRes.id; orderLinkError = orderRes.error;
        if (shippoOrderId) await doSetShippoOrder({ shipment_id: s.id, shippo_order_id: shippoOrderId }).catch(() => null);
      }
      const claim = await doClaim({ shipment_id: s.id, prior_claimed_at: '', actor: userName }) as unknown[] | null;
      const claimRow = Array.isArray(claim) && claim.length > 0 ? claim[0] as { claimed_at?: string } : null;
      if (!claimRow) {
        setRowMsg(m => ({ ...m, [s.id]: 'Not purchased — the draft no longer exists, another purchase attempt is fresh (<10 min), or the order\'s address/hold/payment state changed since the draft. Nothing was charged.' }));
        reloadShipments();
        return;
      }
      let result: PurchaseResult;
      try {
        result = await purchaseLabel(shippoHttp, shippoKey, s.shippo_rate_id, shippoOrderId);
      } catch (e: unknown) {
        if (e instanceof ShippoPurchaseRefusedError && claimRow.claimed_at) {
          await doClearLease({ shipment_id: s.id, claimed_at: claimRow.claimed_at, actor: userName }).catch(() => null);
        }
        throw e;
      }
      const fin = await persistFinalize(s.id, result, s.shippo_rate_id);
      if (fin.ok) {
        // the retry path is where link failures are LIKELIEST (flaky
        // networks) — it must not go quiet about an unlinked label
        const linkNote = !shippoOrderId && shipTo?.email && !testMode
          ? [UNLINKED_LABEL_NOTE, orderLinkError ? `Shippo's response to the order create: ${orderLinkError}` : ''].filter(Boolean).join(' ')
          : '';
        setRowMsg(m => ({ ...m, [s.id]: [finWarnings(fin) || 'Purchased and saved.', linkNote].filter(Boolean).join(' ') }));
        await shipmentLanded(s, s.carrier || '', result.trackingNumber || '');
      }
      else {
        setPendingFinalize(m => ({ ...m, [s.id]: result }));
        setRowMsg(m => ({ ...m, [s.id]: `Label purchased (${result.transactionId}) but saving failed — ${result.labelUrl} — use Retry save.` }));
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Purchase failed';
      // same rate-is-frozen truth on the retry path: a draft quoted while
      // the ship-from lacked a phone (or had any address_from problem)
      // refuses FOREVER on its stored rate — deleting and re-quoting is
      // the only fix, so the message must not suggest another retry
      setRowMsg(m => ({
        ...m,
        [s.id]: msg + (e instanceof ShippoPurchaseRefusedError && /address_(from|return)/i.test(msg)
          ? ' This draft\'s rate is frozen with the ship-from and return address as they were quoted — fixing an address does NOT fix the rate. Delete this draft (Delete verifies no label first) and re-fetch rates.'
          : ''),
      }));
    } finally {
      purchaseInFlight.current = false;
    }
  };

  const deleteDraft = async (s: ShipmentRow) => {
    // a draft may only be deleted after Shippo PROVES no label exists —
    // the rate id is the only recovery handle for a label paid in a lost
    // session. No key = no verification = no delete.
    if (!shippoKey) { setRowMsg(m => ({ ...m, [s.id]: 'Not deleted — no Shippo API token, so it cannot be verified that no label was purchased. Add the token in Settings first.' })); return; }
    if (!s.shippo_rate_id) { setRowMsg(m => ({ ...m, [s.id]: 'Not deleted — this draft has no rate id to verify against Shippo.' })); return; }
    try {
      const existing = await findTransactionByRate(shippoHttp, shippoKey, s.shippo_rate_id, s.created_at);
      if (existing) {
        const fin = await persistFinalize(s.id, existing, s.shippo_rate_id);
        setRowMsg(m => ({ ...m, [s.id]: fin.ok
          ? (finWarnings(fin) || 'A PURCHASED label exists for this draft — recovered instead of deleting.')
          : `A PURCHASED label exists (${existing.transactionId}) — recovery save failed, retry.` }));
        if (fin.ok) await shipmentLanded(s, s.carrier || '', existing.trackingNumber || '');
        else { reloadPackable(); reloadShipments(); reloadPeers(); reload(); }
        return;
      }
    } catch (e: unknown) {
      setRowMsg(m => ({ ...m, [s.id]: e instanceof Error ? e.message : 'Could not verify with Shippo — not deleting.' }));
      return;
    }
    if (s.purchase_attempted_at) {
      await doClearAttempt({ shipment_id: s.id, observed_attempted_at: s.purchase_attempted_at, actor: userName }).catch(() => null);
    }
    if (!window.confirm('Delete this shipment draft? Shippo confirmed no label was purchased for it; its quantities return to remaining.')) return;
    const del = await doDeleteDraft({ shipment_id: s.id, actor: userName }) as unknown[] | null;
    if (!(Array.isArray(del) ? del.length > 0 : !!del)) {
      setRowMsg(m => ({ ...m, [s.id]: 'Not deleted — a purchase attempt started within the last 10 minutes (possibly the other admin), or it was just finalized. Wait, then retry.' }));
    }
    reloadPackable(); reloadShipments(); reloadPeers(); reload();
  };

  // ask=false when the Cancel shipment panel already confirmed it; returns
  // whether Shippo accepted the request (the row then shows its status)
  const refund = async (s: ShipmentRow, ask = true): Promise<boolean> => {
    if (!s.shippo_transaction_id || refundInFlight.current) return false;
    if (!shippoKey) { setRowMsg(m => ({ ...m, [s.id]: 'No Shippo API token is set (Settings) — the refund request cannot be sent.' })); return false; }
    if (ask && !window.confirm(s.cancelled_at
      ? `Request a refund for this cancelled box's label (${fmtUSD(s.rate_amount || s.label_cost_usd)})? Carrier refunds settle over days and only succeed for UNUSED labels; the order is already back on the pack list.`
      : `Request a refund for this label (${fmtUSD(s.rate_amount || s.label_cost_usd)})? Carrier refunds settle over days and only succeed for UNUSED labels. When "Re-check" records SUCCESS, this shipment is VOIDED: its quantities return to remaining and the order re-enters the pack queue. If nothing went out, use "Cancel shipment" instead — it puts the order back right away.`)) return false;
    refundInFlight.current = true;
    try {
      // the marker write must NOT fail silently: before 2026-09-08 a
      // thrown doSetRefund here escaped past the finally with no catch —
      // no message, no marker, and the operator (Ian, order 087) was left
      // believing the refund was requested when NOTHING had happened
      let markRow: { requested_at?: string } | null = null;
      try {
        const mark = await doSetRefund({ shipment_id: s.id, refund_status: 'REQUESTING', prior_requested_at: '', actor: userName }) as unknown[] | null;
        markRow = Array.isArray(mark) && mark.length > 0 ? mark[0] as { requested_at?: string } : null;
      } catch (e: unknown) {
        setRowMsg(m => ({ ...m, [s.id]: `Refund NOT requested — the request marker could not be saved (${e instanceof Error ? e.message : 'network error'}). Nothing was sent to Shippo; click Request refund again.` }));
        return false;
      }
      if (!markRow) {
        setRowMsg(m => ({ ...m, [s.id]: 'Not sent — a refund for this label was already requested (possibly by the other admin). Use "Re-check".' }));
        reloadShipments();
        return false;
      }
      if (markRow.requested_at) {
        let hb: unknown[] | null = null;
        try {
          hb = await doSetRefund({ shipment_id: s.id, refund_status: 'REQUESTING', prior_requested_at: markRow.requested_at, actor: userName }) as unknown[] | null;
        } catch (e: unknown) {
          setRowMsg(m => ({ ...m, [s.id]: `Refund NOT sent to Shippo — the marker heartbeat failed (${e instanceof Error ? e.message : 'network error'}). Use "Re-check" to reconcile before requesting again.` }));
          reloadShipments();
          return false;
        }
        if (!(Array.isArray(hb) && hb.length > 0)) {
          setRowMsg(m => ({ ...m, [s.id]: 'Not sent — this request marker was cleared or superseded while the page was idle. Use "Re-check" before requesting again.' }));
          reloadShipments();
          return false;
        }
      }
      let accepted = false;
      try {
        const status = await requestRefund(shippoHttp, shippoKey, s.shippo_transaction_id);
        await doSetRefund({ shipment_id: s.id, refund_status: status, prior_requested_at: '', actor: userName });
        accepted = true;
      } catch (e: unknown) {
        setRowMsg(m => ({ ...m, [s.id]: (e instanceof Error ? e.message : 'Refund request failed') + ' The row stays REQUESTING — use "Re-check" to reconcile; do not assume it failed.' }));
      }
      reloadShipments();
      return accepted;
    } finally {
      refundInFlight.current = false;
    }
  };

  const recheckRefund = async (s: ShipmentRow) => {
    if (!s.shippo_transaction_id || refundInFlight.current) return;
    if (!shippoKey) { setRowMsg(m => ({ ...m, [s.id]: 'No Shippo API token is set (Settings) — cannot check.' })); return; }
    refundInFlight.current = true;
    try {
      const status = await findRefundByTransaction(shippoHttp, shippoKey, s.shippo_transaction_id, s.created_at);
      if (status) {
        await doSetRefund({ shipment_id: s.id, refund_status: status, prior_requested_at: '', actor: userName });
        setRowMsg(m => ({ ...m, [s.id]: status === 'SUCCESS'
          ? (s.cancelled_at ? 'Refund SUCCESS — the label money is back (the box was already cancelled).' : 'Refund SUCCESS — this shipment is voided; its quantities returned to remaining.')
          : `Refund status: ${status}.` }));
      } else {
        if (!window.confirm('Shippo\'s FULL refund listing shows no refund for this label. Clear the marker so a refund can be requested again? Only confirm if the original request never reached Shippo.')) {
          setRowMsg(m => ({ ...m, [s.id]: 'Marker kept — Re-check again later.' }));
          return;
        }
        const cleared = await doSetRefund({ shipment_id: s.id, refund_status: '', prior_requested_at: '', actor: userName }) as unknown[] | null;
        setRowMsg(m => ({ ...m, [s.id]: (Array.isArray(cleared) && cleared.length > 0)
          ? 'Marker cleared — you can request again.'
          : 'Not cleared — the marker is under 10 minutes old; a request may be in flight.' }));
      }
      reloadPackable(); reloadShipments(); reloadPeers(); reload();
    } catch (e: unknown) {
      setRowMsg(m => ({ ...m, [s.id]: e instanceof Error ? e.message : 'Refund check failed' }));
    } finally {
      refundInFlight.current = false;
    }
  };

  const retryPushRow = async (s: ShipmentRow) => {
    // runPush does its own just-in-time packable read
    await runPush(s.id, Number(s.push_epoch || 0), s.carrier || '', s.tracking_number || '',
      s.items.map(i => ({ order_item_id: i.order_item_id, qty: String(i.qty), sku: i.sku_code })));
  };

  // "Fix items" (MB5-303 class): correct a finalized shipment whose
  // recorded contents don't match what the box physically held. Server
  // (adjust_shipment_item_recorded) re-proves every gate row-locked.
  const openFixItems = (s: ShipmentRow) => {
    if (fixItemsId === s.id) { setFixItemsId(null); setFixMsg(null); return; }
    setFixItemsId(s.id); setFixReason(''); setFixMsg(null);
    setFixQtys(Object.fromEntries((s.items || []).map(i => [i.order_item_id, String(Number(i.qty))])));
    setFixAddItem(''); setFixAddQty('');
    // a leftover push/refund message under the new panel would read as
    // feedback about the fix — clear it
    setRowMsg(m => { const n = { ...m }; delete n[s.id]; return n; });
  };

  const applyItemFix = async (s: ShipmentRow, orderItemId: number, newQty: string, label: string, currentQty: string) => {
    if (fixBusy) return;
    const q = newQty.trim();
    if (!QTY_RE.test(q)) { setFixMsg({ ok: false, text: 'Quantity must be a number with at most 2 decimals.' }); return; }
    if (Number(q) === Number(currentQty)) { setFixMsg({ ok: false, text: `Already records ${fmtNum(q)} — nothing to change.` }); return; }
    if (!fixReason.trim()) { setFixMsg({ ok: false, text: 'Enter the correction reason first — it goes in the audit trail.' }); return; }
    // the increase cap is client-computable — name it specifically here
    // instead of hiding it in the multi-cause refusal (server re-proves)
    const pl = packLines.find(l => Number(l.order_item_id) === orderItemId);
    if (Number(q) > Number(currentQty) && pl && Number(q) - Number(currentQty) > Number(pl.remaining_qty)) {
      setFixMsg({ ok: false, text: `Only +${fmtNum(pl.remaining_qty)} remaining-to-pack for ${pl.sku_code} — the recorded total can't exceed the order line.` });
      return;
    }
    if (Number(q) === 0 && !window.confirm(`Remove ${label} from this shipment's record? The quantity returns to remaining-to-pack.`)) return;
    setFixBusy(true);
    try {
      const res = await doAdjustItem({ shipment_id: s.id, order_item_id: orderItemId, new_qty: q, reason: fixReason.trim(), actor: userName }) as unknown[] | null;
      const row = Array.isArray(res) && res.length > 0 ? res[0] as { old_qty: string; new_qty: string; sku_code: string; items_left: string | number } : null;
      if (!row) {
        setFixMsg({ ok: false, text: 'Not changed — the new quantity may exceed remaining-to-pack, equal the current value, target a removed or digital line, or the shipment was voided meanwhile. The numbers above have refreshed — check them and retry.' });
      } else {
        setFixMsg({ ok: true, text: `Recorded ${row.sku_code}: ${fmtNum(row.old_qty)} → ${fmtNum(row.new_qty)}.${Number(row.items_left) === 0 ? ' Every recorded line is gone — this box now counts as empty.' : ''} Push the correction upstream (the contents note updates). Upstream statuses are NEVER downgraded — if the ordering app already marked these shipped, fix it there by hand.` });
        setFixAddItem(''); setFixAddQty('');
      }
    } catch {
      // a thrown action is AMBIGUOUS — it may or may not have saved
      setFixMsg({ ok: false, text: 'The correction did not confirm — it may or may not have saved. The numbers refresh now; check them before retrying.' });
    } finally {
      reloadPackable(); reloadShipments(); reloadPeers(); reload();
      setFixBusy(false);
    }
  };

  // "Cancel shipment": a box recorded shipped that never went out. The
  // cancel itself is immediate and local (cancel_finalized_shipment): the
  // units return to remaining-to-pack now. The ordering app is then reset
  // for this box, and the label refund — if asked for — is only requested;
  // it settles at Shippo on its own and nothing here waits for it.
  const defaultRestore = (s: ShipmentRow) => (RESTORABLE(s.pushed_prior_status) ? s.pushed_prior_status! : 'verified');
  const restoreOptions = (s: ShipmentRow) => Array.from(new Set([defaultRestore(s), 'verified', 'pending']));
  const openCancel = (s: ShipmentRow) => {
    if (cancelId === s.id) { setCancelId(null); return; }
    setCancelId(s.id); setCancelReason(''); setCancelMsg('');
    setCancelAlsoRefund(!!s.shippo_transaction_id && !s.refund_status);
    setRestorePick(p => ({ ...p, [s.id]: p[s.id] ?? defaultRestore(s) }));
    if (fixItemsId === s.id) setFixItemsId(null);
    setRowMsg(m => { const n = { ...m }; delete n[s.id]; return n; });
  };

  const runReset = (s: ShipmentRow, lines: ShipmentRow['items'], why: string): Promise<PushOutcome> =>
    resetVoidedShipmentUpstream({
      cfg, externalId: order.external_id || '', orderId: order.id, shipmentId: s.id,
      carrier: s.carrier || '', tracking: s.tracking_number || '',
      boxLines: lines.map(i => ({ sku: i.sku_code, qty: String(i.qty), productExternalId: i.product_external_id == null ? null : String(i.product_external_id) })),
      why, restoreStatus: restorePick[s.id] ?? defaultRestore(s),
      loadPackable: loadPushPackable, userName, appendNote: doAppendNote, markReset: doMarkReset,
      claimLease: doClaimLease, releaseLease: doReleaseLease,
    });

  const confirmCancel = async (s: ShipmentRow) => {
    if (cancelInFlight.current) return;
    const reason = cancelReason.trim();
    if (!reason) { setCancelMsg('Enter the reason first — it goes in the audit trail and on the ordering-app note.'); return; }
    cancelInFlight.current = true;
    setCancelBusy(true); setCancelMsg('');
    try {
      let res: unknown[] | null;
      try {
        res = await doCancelShipment({ shipment_id: s.id, reason, actor: userName }) as unknown[] | null;
      } catch (e: unknown) {
        // a thrown action is AMBIGUOUS — it may or may not have saved
        setCancelMsg(`The cancel did not confirm (${e instanceof Error ? e.message : 'network error'}) — it may or may not have saved. The list refreshes now; check the box before retrying.`);
        return;
      }
      const row = Array.isArray(res) && res.length > 0 ? res[0] as { items: unknown } : null;
      if (!row) {
        setCancelMsg('Not cancelled — a push of this box to the ordering app is in progress or not yet confirmed (try again in a few minutes, or push it until it verifies), or the box was refunded, cancelled, picked up by the carrier or marked delivered meanwhile, or it is a record adopted from the ordering app (correct that there first). The list has refreshed.');
        return;
      }
      const raw = typeof row.items === 'string' ? JSON.parse(row.items) as unknown : row.items;
      const held = (Array.isArray(raw) ? raw : []) as ShipmentRow['items'];
      const heldText = held.map(i => `${i.sku_code} × ${fmtNum(i.qty)}`).join(', ') || 'nothing (the box was already empty)';
      const label = `#${s.id} ${(s.carrier || '').toUpperCase()} ${s.tracking_number || ''}`.trim();
      setCancelId(null);
      const parts = [`Cancelled ${label} — ${heldText} back to remaining-to-pack; the order is back on Ready to pack.`];
      try {
        await doAppendNote({
          order_id: order.id,
          note: `[${new Date().toLocaleDateString('en-CA')}] ${userName} cancelled shipment ${label} — recorded shipped, nothing went out (${reason}); ${heldText} returned to remaining-to-pack.`,
          detail: JSON.stringify({ shipment_id: s.id, items: held }),
          actor: userName,
        });
      } catch { /* the shipment_cancelled audit row is the record */ }
      setRowMsg(m => ({ ...m, [s.id]: `${parts.join(' ')} Resetting the ordering app…` }));
      const out = await runReset(s, held, reason);
      parts.push(out.message);
      if (cancelAlsoRefund && s.shippo_transaction_id && !s.refund_status) {
        const accepted = await refund(s, false);
        parts.push(accepted ? 'Label refund requested — it settles at Shippo on its own; use Re-check refund later.' : 'Label refund NOT requested — see above, then use Request refund.');
      }
      setRowMsg(m => ({ ...m, [s.id]: parts.join(' ') }));
    } finally {
      reloadPackable(); reloadShipments(); reloadPeers(); reload();
      cancelInFlight.current = false;
      setCancelBusy(false);
    }
  };

  // retry for a cancelled box, or the reset alone for a refund-voided one
  const retryReset = async (s: ShipmentRow) => {
    if (cancelInFlight.current) return;
    cancelInFlight.current = true;
    setCancelBusy(true);
    setRowMsg(m => ({ ...m, [s.id]: 'Resetting the ordering app…' }));
    try {
      const out = s.cancelled_at
        ? await runReset(s, s.cancelled_items || [], s.cancel_reason || 'cancelled here')
        : await runReset(s, s.items || [], 'label refunded');
      setRowMsg(m => ({ ...m, [s.id]: out.message }));
    } finally {
      reloadShipments(); reload();
      cancelInFlight.current = false;
      setCancelBusy(false);
    }
  };

  const drafts = shipments.filter(s => !s.finalized_at);
  const finals = shipments.filter(s => !!s.finalized_at);
  // a box that no longer counts: refunded, or cancelled (recorded by mistake)
  const isVoid = (s: ShipmentRow) => s.refund_status === 'SUCCESS' || !!s.cancelled_at;

  return (
    <Dialog open onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ship — {order.order_number}{boxIds.length > 0 && ` + ${boxIds.length} more`} · {order.customer_name}{fast && <span className="ml-2 inline-flex items-center gap-1 rounded bg-rose-600 text-white text-[10px] font-bold px-1.5 py-0.5 uppercase align-middle"><Zap className="w-3 h-3" />{fastLabel}</span>}{testMode &&<span className="ml-2 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase align-middle">Shippo test mode</span>}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {fast && (
            <div role="alert" className="rounded-lg border-2 border-rose-500 bg-rose-500/15 p-3 flex items-start gap-2">
              <Zap className="w-5 h-5 mt-0.5 shrink-0 text-rose-300" />
              <div className="text-sm">
                <p className="font-bold uppercase tracking-wide text-rose-200">Ship by {fastLabel}</p>
                <p>
                  The member paid {fmtUSD(expediteFee)} for {fastLabel}. Buy that UPS service for every box of this order{boxIds.length > 0 ? ' (one label serves every order in the box)' : ''}, not Ground.
                  {!manualMode && ' Get rates picks the cheapest one for you and lists it first.'}
                </p>
              </div>
            </div>
          )}
          {/* ship-to, stated clearly — this is what goes on the label */}
          <div className="rounded border p-3 text-sm">
            <p className="text-xs font-semibold uppercase text-muted-foreground mb-1">Ship to</p>
            <p className="font-medium">{order.contact_name || order.customer_name}</p>
            {order.address_line1 && (
              <>
                <p>{order.address_line1}{order.address_line2 ? `, ${order.address_line2}` : ''}</p>
                <p>{order.city}, {order.state_code} {order.postal_code}</p>
              </>
            )}
            {shipBlockers.map(b => <p key={b} className="text-xs text-rose-400 mt-1">{b}</p>)}
            {/* the member's other paid orders to this name and address
                (1790109100): ticked ones go in this box under one label */}
            {order.ships_alone && (
              <p className="mt-2 rounded border border-violet-500/40 bg-violet-500/10 p-2 text-xs text-violet-200">
                <span className="font-semibold">Ships on its own.</span> The member chose this at checkout and paid its own shipping: pack it in a box of its own, even if other orders go to this address.
              </p>
            )}
            {peersLoading && <p className="text-xs text-muted-foreground mt-1">Checking for other paid orders to this address…</p>}
            {peers.length > 0 && (
              <div className="mt-2 rounded border border-sky-500/40 bg-sky-500/10 p-2">
                <p className="text-xs font-semibold text-sky-200">
                  {peers.length} more paid {peers.length === 1 ? 'order' : 'orders'} from this member to the same name and address
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Ticked orders go in this box, under one label. Untick one to ship it on its own.
                </p>
                <div className="mt-1 space-y-1">
                  {peers.map(p => (
                    <label key={p.id} className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" checked={!unpicked[p.id]}
                        onChange={e => setUnpicked(u => ({ ...u, [p.id]: !e.target.checked }))} />
                      <span className="font-medium whitespace-nowrap">{p.order_number}</span>
                      <span className="text-muted-foreground truncate">{p.remaining_summary}</span>
                      {isExpedited(p.ship_speed) && (
                        <span className="ml-auto inline-flex items-center gap-1 rounded bg-rose-600 text-white text-[10px] font-bold px-1.5 py-0.5 uppercase whitespace-nowrap">
                          <Zap className="w-3 h-3" />{shipSpeedLabel(p.ship_speed)}
                        </span>
                      )}
                    </label>
                  ))}
                  {/* each different note once, with the orders that left it */}
                  {[...peers.filter(p => p.customer_note?.trim() && !unpicked[p.id])
                    .reduce((m, p) => m.set(p.customer_note!.trim(), [...(m.get(p.customer_note!.trim()) ?? []), p.order_number]), new Map<string, string[]>())]
                    .map(([text, nums]) => (
                      <p key={`note-${nums[0]}`} className="text-xs text-amber-300">{nums.join(', ')}: “{text}”</p>
                    ))}
                </div>
              </div>
            )}
            {(order.contact_phone || order.contact_email) && (
              <p className="text-xs text-muted-foreground mt-1">{[order.contact_phone, order.contact_email].filter(Boolean).join(' · ')}</p>
            )}
            {/* whether a tracking email will go out for this box — stated
                up front, because silence here is what hid the Shippo
                email gap for 389 labels. Every state says something: the
                gap repeats the moment one combination stays quiet.
                Labels bought here get a Shippo Order + auto-SHIPPED,
                which is what arms Shippo's notification emails. */}
            {!order.contact_email?.trim() ? (
              <p className="text-xs text-amber-300 mt-1">No customer email on this order — Shippo can't send tracking emails for its labels.</p>
            ) : testMode ? (
              <p className="text-xs text-amber-300 mt-1">Shippo test mode — test labels never send tracking emails.</p>
            ) : !shippoKey ? (
              <p className="text-xs text-muted-foreground mt-1">
                Manual records only (no Shippo token in Settings) — no tracking email of any kind goes out.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground mt-1">
                Shippo emails tracking to {order.contact_email.trim()} when a label is bought here — manual labels don't trigger it, and nothing else emails them.
              </p>
            )}
            {order.customer_note && <p className="text-xs text-amber-300 mt-1">“{order.customer_note}”</p>}
          </div>

          {/* items in the box — phones get stacked rows: the qty input was
              the 5th column of a horizontally-scrolling table, i.e. the core
              packing action required sideways scrolling inside a vertically
              scrolling modal (UX audit P0, 2026-09-10) */}
          <div className="md:hidden border rounded-lg divide-y divide-border/60">
            {packLines.map(l => {
              const eff = Number(l.effective_qty), shp = Number(l.shipped_qty);
              const state = eff > 0 && shp >= eff ? 'full' : shp > 0 ? 'part' : 'none';
              return (
                <div key={l.order_item_id} className={`flex items-center gap-2 p-2.5 ${state === 'full' ? 'bg-emerald-400/10' : state === 'part' ? 'bg-amber-400/5' : ''}`}>
                  <div className="min-w-0">
                    {boxIds.length > 0 && <span className="block text-[10px] text-muted-foreground">{l.order_number}</span>}
                    <span className="text-xs font-medium">{l.sku_code}</span>
                    {state === 'full' && <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">shipped</span>}
                    {state === 'part' && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">{fmtNum(shp)}/{fmtNum(eff)}</span>}
                    <span className="block text-[11px] text-muted-foreground">remaining {fmtNum(l.remaining_qty)} of {fmtNum(l.effective_qty)}</span>
                  </div>
                  <Input value={qtys[Number(l.order_item_id)] ?? ''} inputMode="decimal"
                    className="ml-auto h-11 w-20 shrink-0 text-right"
                    onChange={e => setQtys(q => ({ ...q, [Number(l.order_item_id)]: e.target.value }))} />
                </div>
              );
            })}
            {directLines.map(l => (
              <div key={l.order_item_id} className="flex items-center gap-2 p-2.5 opacity-60 text-xs">
                <span className="font-medium">{l.sku_code}</span>
                <span className="rounded bg-violet-400/10 text-violet-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">direct</span>
                <span className="ml-auto text-muted-foreground">{l.direct_fulfilled_at ? 'vendor shipped' : 'vendor ships this line'}</span>
              </div>
            ))}
            {digitalLines.map(l => (
              <div key={l.order_item_id} className="flex items-center gap-2 p-2.5 opacity-60 text-xs">
                <span className="font-medium">{l.sku_code}</span>
                <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">digital</span>
                <span className="ml-auto text-muted-foreground">delivered digitally</span>
              </div>
            ))}
            {packLines.length === 0 && (
              <p className="text-center text-muted-foreground text-sm py-4">Nothing left to pack on this order.</p>
            )}
          </div>
          <div className="hidden md:block border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Ordered</TableHead>
                  <TableHead className="text-right">Shipped</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead className="w-28">This box</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {packLines.map(l => {
                  // color-code shipped progress per line: green = fully
                  // shipped, amber = partially shipped, plain = untouched
                  const eff = Number(l.effective_qty), shp = Number(l.shipped_qty);
                  const state = eff > 0 && shp >= eff ? 'full' : shp > 0 ? 'part' : 'none';
                  return (
                    <TableRow key={l.order_item_id} className={state === 'full' ? 'bg-emerald-400/10' : state === 'part' ? 'bg-amber-400/5' : undefined}>
                      <TableCell className="text-xs">
                        {boxIds.length > 0 && <span className="block text-[10px] text-muted-foreground">{l.order_number}</span>}
                        <span className="font-medium">{l.sku_code}</span> <span className="text-muted-foreground">{l.product_name}</span>
                        {state === 'full' && <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">shipped</span>}
                        {state === 'part' && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">{fmtNum(shp)}/{fmtNum(eff)} shipped</span>}
                      </TableCell>
                      <TableCell className="text-right">{fmtNum(l.effective_qty)}</TableCell>
                      <TableCell className="text-right">{fmtNum(l.shipped_qty)}{Number(l.attributed_qty) > Number(l.shipped_qty) && <span className="block text-[10px] text-muted-foreground">+{fmtNum(Number(l.attributed_qty) - Number(l.shipped_qty))} in draft</span>}</TableCell>
                      <TableCell className="text-right font-medium">{fmtNum(l.remaining_qty)}</TableCell>
                      <TableCell>
                        <Input value={qtys[Number(l.order_item_id)] ?? ''} className="h-7 w-20 text-xs"
                          onChange={e => setQtys(q => ({ ...q, [Number(l.order_item_id)]: e.target.value }))} />
                      </TableCell>
                    </TableRow>
                  );
                })}
                {directLines.map(l => (
                  <TableRow key={l.order_item_id} className="opacity-60">
                    <TableCell className="text-xs"><span className="font-medium">{l.sku_code}</span> <span className="rounded bg-violet-400/10 text-violet-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">direct</span></TableCell>
                    <TableCell className="text-right">{fmtNum(l.effective_qty)}</TableCell>
                    <TableCell className="text-right text-xs" colSpan={3}>{l.direct_fulfilled_at ? 'vendor shipped' : 'vendor ships this line'}</TableCell>
                  </TableRow>
                ))}
                {digitalLines.map(l => (
                  <TableRow key={l.order_item_id} className="opacity-60">
                    <TableCell className="text-xs"><span className="font-medium">{l.sku_code}</span> <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase ml-1">digital</span></TableCell>
                    <TableCell className="text-right">{fmtNum(l.effective_qty)}</TableCell>
                    <TableCell className="text-right text-xs" colSpan={3}>delivered digitally — not packed</TableCell>
                  </TableRow>
                ))}
                {packLines.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-4">Nothing left to pack on this order.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground -mt-2">
            {isPartial ? <span className="rounded bg-blue-400/10 text-blue-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase mr-1">partial</span> : <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase mr-1">full</span>}
            Defaults ship everything remaining; lower a quantity to split the order across boxes — the rest stays in the ready queue.
          </p>

          {/* parcel: labeled groups in a card — this was a single flex-wrap
              pouring 11 controls into whatever ragged rows fit the width
              (Ian 2026-09-11: "stacked together randomly"). Same state and
              handlers; only the structure changed. */}
          <div className="rounded border p-3 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Parcel</p>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={manualMode} onChange={e => setManualMode(e.target.checked)} />
                label bought outside the app
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Ship from</p>
                <Select value={shipFrom} onValueChange={setShipFrom}>
                  <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Ship from…" /></SelectTrigger>
                  <SelectContent>
                    {addresses.filter(a => a.active).map(a => <SelectItem key={a.id} value={String(a.id)}>{a.label}{String(a.id) === myDefault ? ' (my default)' : a.is_default_ship_from ? ' (fallback)' : ''}</SelectItem>)}
                  </SelectContent>
                </Select>
                {!manualMode && fromRow && (
                  <>
                    <p className="pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Return address</p>
                    <Select value={returnTo} onValueChange={v => { setReturnTo(v); setReturnFor(shipFrom); }}>
                      <SelectTrigger className="h-9 w-full"><SelectValue placeholder="Pick the return address…" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="same">Same as ship-from</SelectItem>
                        {addresses.filter(a => a.active && String(a.id) !== shipFrom).map(a => (
                          <SelectItem key={a.id} value={String(a.id)}>
                            {a.label}{pairedReturn && Number(a.id) === Number(pairedReturn.id) ? ` (saved for ${fromRow.label})` : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {returnRow ? (
                      <p className="text-[10px] text-muted-foreground">
                        Shippo gets {returnRow.name} · {returnRow.street1}{returnRow.street2 ? `, ${returnRow.street2}` : ''}, {returnRow.city}, {returnRow.state} {s(returnRow.zip)} as the return address; the ship-from stays the origin.
                      </p>
                    ) : returnBlocker ? (
                      <p className="text-[11px] text-amber-300">{returnBlocker}</p>
                    ) : (
                      <p className="text-[10px] text-muted-foreground">Undelivered packages return to the ship-from. Set a standing return address for it on Receiving &gt; Addresses.</p>
                    )}
                  </>
                )}
              </div>
              {!manualMode && (
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Packaging</p>
                  <span className="inline-flex rounded-md border overflow-hidden text-xs h-9">
                    <button className={`px-3 ${packaging === 'box' ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'}`}
                      onClick={() => setPackaging('box')}>box</button>
                    <button className={`px-3 border-l ${packaging === 'polymailer' ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'}`}
                      onClick={() => setPackaging('polymailer')}>polymailer</button>
                  </span>
                  {/* was hover-only (title=) — invisible on touch (mobile audit #5) */}
                  {packaging === 'polymailer' && (
                    <p className="text-[10px] text-muted-foreground">polymailer: L × W only — a nominal 1 in height is sent to Shippo</p>
                  )}
                </div>
              )}
            </div>
            {!manualMode && fromRow && (() => {
              const missing = [!s(fromRow.phone).trim() && 'phone', !s(fromRow.email).trim() && 'email'].filter(Boolean) as string[];
              if (missing.length === 0) return null;
              const pron = missing.length > 1 ? 'them' : 'it';
              return (
                <p className="text-[11px] text-amber-300">
                  No {missing.join(' or ')} on "{fromRow.label}" — Shippo refuses purchases without {pron}; add {pron} on Receiving &gt; Addresses BEFORE fetching rates (rates quoted against the incomplete address can't be purchased — fix it, then fetch again).{missing.includes('phone') && ' UPS purchases are re-quoted without the phone so it never prints on the label.'}
                </p>
              );
            })()}

            {!manualMode && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Dimensions · inches</p>
                  <div className={`grid gap-2 ${packaging === 'box' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                    <Input placeholder="L" inputMode="decimal" value={dims.length} onChange={e => setDims(d => ({ ...d, length: e.target.value }))} className="h-9 w-full" />
                    <Input placeholder="W" inputMode="decimal" value={dims.width} onChange={e => setDims(d => ({ ...d, width: e.target.value }))} className="h-9 w-full" />
                    {packaging === 'box' && (
                      <Input placeholder="H" inputMode="decimal" value={dims.height} onChange={e => setDims(d => ({ ...d, height: e.target.value }))} className="h-9 w-full" />
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Weight · lb</p>
                  <div className="flex items-center gap-2">
                    <Input placeholder="Weight" inputMode="decimal" value={weight} onChange={e => { setWeight(e.target.value); setWeightTouched(true); }} className="h-9 w-28" />
                    {weightTouched && (
                      <button className="text-xs text-muted-foreground underline" onClick={() => { setWeightTouched(false); }}>recalc</button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {!manualMode && (
              <div className="space-y-1">
                <label className="flex items-center gap-1.5 text-xs cursor-pointer w-fit" title={customerInsured
                  ? `The customer paid ${fmtUSD(insuranceFee)} shipping insurance on this order — the label is insured by default`
                  : 'This order has no customer insurance fee — tick to insure anyway'}>
                  <input type="checkbox" checked={insureBox} onChange={e => { setInsureTouched(true); setInsureBox(e.target.checked); }} />
                  Insure{customerInsured && <span className="rounded bg-violet-400/10 text-violet-300 text-[10px] font-semibold px-1 py-0.5 uppercase">paid {fmtUSD(insuranceFee)}</span>}
                </label>
                {insureBox && (
                  <Field label="Declared value $" hint="Shippo bills $1.27 per $100 insured">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Input inputMode="decimal" value={insuredValue}
                        onChange={e => { setInsuredValue(e.target.value); setInsuredTouched(true); }} className="h-9 w-28" />
                      {insuredTouched && (
                        <button className="text-xs text-muted-foreground underline" onClick={() => { setInsuredTouched(false); }}>recalc</button>
                      )}
                    </div>
                  </Field>
                )}
              </div>
            )}
          </div>
          {!manualMode && missingWeightSkus.length > 0 && (
            <p className="text-[11px] text-amber-300">No catalog weight for {missingWeightSkus.join(', ')} — they count as 0 in the prefill; adjust the weight by hand (set weights on the Products page).</p>
          )}
          {/* package photos: capture BEFORE shipping; they attach to the
              shipment record the moment it exists */}
          <div className="rounded border p-2 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Package photos</p>
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={photoBusy} onClick={() => capturePhotos('pending')}>
                {photoBusy ? 'Processing…' : '📷 Take / add photo'}
              </Button>
              <span className="text-[11px] text-muted-foreground">photograph the open box contents — saved with the shipment as evidence</span>
            </div>
            {pendingPhotos.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {pendingPhotos.map((ph, i) => (
                  <span key={ph.key} className="relative">
                    <img src={ph.thumb} alt={`package photo ${i + 1}`}
                      className={`h-14 w-14 object-cover rounded border cursor-pointer ${ph.recovered ? 'ring-2 ring-amber-400' : ''}`}
                      title={ph.recovered ? 'Recovered from a failed or removed shipment — will NOT attach automatically' : undefined}
                      onClick={() => setViewPhoto(ph.full)} />
                    {ph.recovered && (
                      <button className="absolute -bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-amber-400/10 text-amber-300 border border-amber-400 px-1.5 text-[9px] leading-tight" title="Allow this photo to attach to the next shipment you create"
                        onClick={async () => {
                          // a landing already snapshotted its pending set —
                          // flipping a recovered photo back to ordinary
                          // pending NOW would miss that box and ride the
                          // next one instead
                          if (purchaseInFlight.current || manualBusy || landingRef.current || remoteLandingActive(order.id)) {
                            setPhotoMsg('A shipment is being created right now — wait for it to finish, then press "use" (or attach the photo to the new shipment row directly).');
                            return;
                          }
                          const res = await stashMutateIf(ph.key, { shipment_id: null, recovered: true }, { ...ph, recovered: false });
                          await refreshPendingView();
                          if (!res.ok) setPhotoMsg('This photo could not be updated (it changed in another tab, or this device’s storage is unavailable) — try again, or reload the page.');
                          else if (!res.durable) setPhotoMsg('Allowed onto the next shipment, but this device’s storage is unavailable — the change survives only while this page stays open.');
                        }}>use</button>
                    )}
                    <button className="absolute -top-2.5 -right-2.5 rounded-full bg-background border w-6 h-6 text-xs leading-none" title="Remove before shipping"
                      onClick={async () => {
                        const durable = await stashRemove(ph.key);
                        await refreshPendingView();
                        if (!durable) setPhotoMsg('Removed from this list, but this device’s storage is unavailable — the photo may reappear after a reload; remove it again then.');
                      }}>×</button>
                  </span>
                ))}
              </div>
            )}
            {photoMsg && <p className="text-[11px] text-amber-300">{photoMsg}</p>}
          </div>
          <input ref={fileInputRef} type="file" accept="image/*" capture="environment" multiple className="hidden"
            onChange={e => onFilesPicked(e.target.files)} />

          <Field label="Note · optional">
            <Input value={note} onChange={e => setNote(e.target.value)} className="h-9" />
          </Field>

          {manualMode ? (
            <div className="grid gap-2 grid-cols-2 sm:grid-cols-4 items-end">
              <Field label="Carrier" className="col-span-2 sm:col-span-1">
                <Select value={mCarrier} onValueChange={setMCarrier}>
                  <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {['usps', 'ups', 'fedex', 'dhl_express', 'dhl_ecommerce'].map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                    <SelectItem value="other">other…</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {mCarrier === 'other' && (
                <Field label="Carrier token" className="col-span-2 sm:col-span-1">
                  <Input value={mCarrierOther} onChange={e => setMCarrierOther(e.target.value)} className="h-9" />
                </Field>
              )}
              <Field label="Tracking number" className="col-span-2">
                <Input value={mTracking} onChange={e => setMTracking(e.target.value)} className="h-9 font-mono text-xs" />
              </Field>
              <Field label="Cost $ · optional">
                <Input inputMode="decimal" value={mCost} onChange={e => setMCost(e.target.value)} className="h-9" />
              </Field>
              <Button size="sm" className="h-9 self-end justify-self-start" disabled={manualBusy || shipBlockers.length > 0} onClick={recordManual}>{manualBusy ? 'Recording…' : 'Record shipment'}</Button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-2 items-center">
                <Button size="sm" variant="outline" disabled={ratesLoading || shipBlockers.length > 0} onClick={fetchRates}>{ratesLoading ? 'Quoting…' : 'Get rates'}</Button>
                {ratesResult && ratesResult.rates.length > 0 && pickedRate && (
                  <Button size="sm" disabled={purchasing} onClick={purchase}>
                    {purchasing ? 'Purchasing…' : `Buy label — ${fmtUSD(ratesResult.rates.find(r => r.object_id === pickedRate)?.amount || 0)}${testMode ? ' (TEST)' : ''}`}
                  </Button>
                )}
              </div>
              {ratesResult && ratesResult.messages.length > 0 && (
                <div className="text-[11px] text-amber-300 space-y-0.5">{ratesResult.messages.map((m, i) => <p key={i}>{m}</p>)}</div>
              )}
              {fast && ratesResult && ratesResult.rates.length > 0 && !ratesResult.rates.some(r => paidFor(r.servicelevel?.token)) && (
                <p className="text-xs text-rose-400">Shippo returned no {fastLabel} rate for this box. Check that UPS air services are on for the Shippo account, or buy the label at UPS and record it with the manual option.</p>
              )}
              {ratesResult && ratesResult.rates.length === 0 && (
                <p className="text-xs text-rose-400">No UPS/USPS rates returned{ratesResult.allRateCount > 0 ? ` (${ratesResult.allRateCount} other-carrier rates were filtered)` : ''} — check the addresses above{ratesResult.allRateCount === 0 ? ' and that UPS/USPS are enabled on your Shippo account' : ''}.</p>
              )}
              {ratesResult && ratesResult.rates.length > 0 && (
                <div className="border rounded-lg overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow><TableHead className="w-8"></TableHead><TableHead>Carrier</TableHead><TableHead>Service</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Days</TableHead></TableRow>
                    </TableHeader>
                    <TableBody>
                      {(fast
                        ? [...ratesResult.rates.filter(r => paidFor(r.servicelevel?.token)), ...ratesResult.rates.filter(r => !paidFor(r.servicelevel?.token))]
                        : ratesResult.rates
                      ).map(r => (
                        <TableRow key={r.object_id}
                          className={`cursor-pointer ${fast ? (paidFor(r.servicelevel?.token) ? 'bg-rose-500/10 hover:bg-rose-500/15' : 'opacity-60') : ''}`}
                          onClick={() => setPickedRate(r.object_id)}>
                          <TableCell><input type="radio" readOnly checked={pickedRate === r.object_id} /></TableCell>
                          <TableCell>{r.provider}</TableCell>
                          <TableCell className="text-xs">
                            {r.servicelevel?.name || r.servicelevel?.token || '—'}
                            {fast && paidFor(r.servicelevel?.token) && <span className="ml-1.5 rounded bg-rose-600 text-white text-[10px] font-bold px-1 py-0.5 uppercase">paid for</span>}
                          </TableCell>
                          <TableCell className="text-right font-medium">{fmtUSD(r.amount)}</TableCell>
                          <TableCell className="text-right text-xs">{r.estimated_days ?? '—'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}

          {msg && <p className="text-sm text-rose-400">{msg}</p>}
          {purchaseMsg && <p className="text-sm text-rose-400">{purchaseMsg}</p>}          {success && (
            <div className="rounded border border-emerald-400/30 bg-emerald-400/10 p-2 text-sm space-y-1">
              <p className="font-medium text-emerald-300">Label purchased — tracking <span className="font-mono">{success.trackingNumber}</span></p>
              {success.labelUrl && <p className="text-xs"><a className="underline" href={success.labelUrl} target="_blank" rel="noreferrer">Open label (PDF)</a> <span className="text-muted-foreground">— public unauthenticated link, don't share</span></p>}
              {success.trackingNumber && (
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDraftEmail({ tracking: success.trackingNumber, kind: 'shippo' })}>Draft tracking email</Button>
              )}
            </div>
          )}
          {manualSuccess && (
            <div className="rounded border border-emerald-400/30 bg-emerald-400/10 p-2 text-sm space-y-1">
              <p className="font-medium text-emerald-300">Shipment recorded — tracking <span className="font-mono">{manualSuccess}</span> <span className="text-xs font-normal text-muted-foreground">(manual label — no in-app refund)</span></p>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDraftEmail({ tracking: manualSuccess, kind: 'manual' })}>Draft tracking email</Button>
            </div>
          )}
          {draftEmail && (
            <AskAssistant
              open
              onClose={() => setDraftEmail(null)}
              title={`Tracking email — ${order.order_number}`}
              context={{
                kind: 'shipment',
                label: `tracking email for ${order.order_number}, tracking ${draftEmail.tracking}`,
                facts: shipmentFacts({
                  orderNumber: order.order_number,
                  customerFirstName: firstName(order.contact_name || order.customer_name),
                  carrier: finals.find(s => s.tracking_number === draftEmail.tracking)?.carrier || '',
                  trackingNumber: draftEmail.tracking,
                  labelKind: draftEmail.kind,
                  shippoEmailsTracking: draftEmail.kind === 'shippo' && !testMode && !!order.contact_email?.trim() && !purchaseMsg.includes(UNLINKED_LABEL_NOTE),
                }),
              }}
              tools={{}}
              scope={{ table: 'orders', rowPk: order.id }}
              initialQuestion="Draft the tracking email for this shipment (subject and body)."
              suggestions={['Make it shorter', 'Add a line about what to do if tracking does not update for a few days']}
            />
          )}
          {pushMsg && <p className={`text-sm ${pushMsg.startsWith('Pushed') ? 'text-emerald-300' : 'text-amber-300'}`}>{pushMsg}</p>}

          {/* existing shipments incl. drafts needing recovery */}
          {(drafts.length > 0 || finals.length > 0) && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Shipments on this order</p>
              {drafts.map(s => (
                <div key={s.id} className="rounded border border-amber-400/40 bg-amber-400/5 p-2 text-xs space-y-1">
                  <p className="font-medium text-amber-200">
                    DRAFT — {s.carrier} {s.servicelevel} {fmtUSD(s.rate_amount || 0)} · {boxLinesText(s.items || [], (s.box_orders?.length ?? 0) > 1)}
                    {s.purchase_attempted_at && !s.attempt_verified_no_label_at && <span className="ml-1 rounded bg-rose-400/10 text-rose-300 px-1.5 py-0.5 text-[10px] font-semibold uppercase">may hold a paid label</span>}
                  </p>
                  <div className="flex flex-wrap gap-1 items-center">
                    {pendingFinalize[s.id]
                      ? <Button size="sm" className="h-7 text-xs" onClick={() => retryFinalize(s)}>Retry save (label already purchased)</Button>
                      : <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => retryPurchase(s)}>Check Shippo & retry</Button>}
                    <Input placeholder="transaction id" value={recoverTxn[s.id] || ''} onChange={e => setRecoverTxn(m => ({ ...m, [s.id]: e.target.value }))} className="h-7 w-44 text-xs font-mono" />
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => recoverByTxn(s)}>Recover</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={photoBusy} onClick={() => capturePhotos(s.id)}>+ photo</Button>
                    {!pendingFinalize[s.id] && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400" onClick={() => deleteDraft(s)}>Delete draft</Button>
                    )}
                  </div>
                  {photos.filter(ph => Number(ph.shipment_id) === s.id).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {photos.filter(ph => Number(ph.shipment_id) === s.id).map(ph => (
                        <span key={ph.id} className="relative">
                          <img src={ph.thumb_data} alt="package photo" className="h-12 w-12 object-cover rounded border cursor-pointer" onClick={() => enlargePhoto(ph.id, s.id)} />
                          <button className="absolute -top-2.5 -right-2.5 rounded-full bg-background border w-6 h-6 text-xs leading-none" title="Remove photo (audited)"
                            onClick={() => removePhoto(ph.id, s.id)}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                  {rowMsg[s.id] && <p className="text-rose-300">{rowMsg[s.id]}</p>}
                </div>
              ))}
              {finals.map(s => (
                <div key={s.id} className={`rounded border p-2 text-xs space-y-1 ${isVoid(s) ? 'opacity-60' : ''}`}>
                  <p className="flex flex-wrap items-center gap-1.5">
                    <StatusPill value={s.cancelled_at ? 'cancelled' : s.refund_status === 'SUCCESS' ? 'refunded' : s.status} />
                    {s.cancelled_at && !s.upstream_reset_at && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-400/10 text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                        title="The ordering app may still show this box as shipped — use Reset ordering app">
                        <Led className="w-1.5 h-1.5" />ordering app not reset
                      </span>
                    )}
                    {!isVoid(s) && s.tracking_status === 'DELIVERED' && (
                      <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                        title={s.tracking_checked_at ? `Carrier says delivered — last checked ${fmtDateTime(s.tracking_checked_at)}` : 'Carrier says delivered'}>
                        carrier: delivered {s.tracking_status_date ? fmtDateTime(s.tracking_status_date) : ''}
                      </span>
                    )}
                    {!isVoid(s) && s.tracking_status === 'RETURNED' && (
                      <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                        title="The carrier returned this box to sender — it needs re-shipping or follow-up">
                        carrier: returned
                      </span>
                    )}
                    {!isVoid(s)
                      && !['DELIVERED', 'RETURNED'].includes(s.tracking_status || '')
                      && (s.tracking_status === 'FAILURE' || ATTENTION_SUBSTATUSES.includes(s.tracking_substatus || '')) && (
                      <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                        title="The carrier flagged this box — the customer may be about to ask about it">
                        carrier: {(s.tracking_substatus || 'needs attention').replace(/_/g, ' ')}
                      </span>
                    )}
                    {!isVoid(s)
                      && ['PRE_TRANSIT', 'TRANSIT'].includes(s.tracking_status || '')
                      && !ATTENTION_SUBSTATUSES.includes(s.tracking_substatus || '') && (
                      s.tracking_substatus === 'out_for_delivery' ? (
                        <span className="rounded bg-cyan-400/15 text-cyan-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                          title={s.tracking_checked_at ? `On the truck as of the last check (${fmtDateTime(s.tracking_checked_at)})` : 'On the truck as of the last check'}>
                          carrier: out for delivery
                        </span>
                      ) : (
                        <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                          title={s.tracking_checked_at ? `Per the carrier — last checked ${fmtDateTime(s.tracking_checked_at)}` : 'Per the carrier'}>
                          carrier: in transit{s.eta ? ` · eta ${new Date(s.eta) < new Date(new Date().toDateString()) ? 'passed ' : ''}${fmtDate(s.eta)}` : ''}
                        </span>
                      )
                    )}
                    {!isVoid(s) && s.tracking_error && (
                      // the visible reason behind "N lookups failed" in the
                      // Shipped tab's Check-deliveries summary
                      <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
                        title={s.tracking_error}>
                        lookup failed
                      </span>
                    )}
                    <span className="font-mono">{(s.carrier || '').toUpperCase()} <TrackingLink carrier={s.carrier} tracking={s.tracking_number} /></span>
                    {s.cancelled_at
                      ? <span className="text-muted-foreground line-through" title="What this box was recorded with — returned to remaining-to-pack when it was cancelled">{(s.cancelled_items || []).map(i => `${i.sku_code}×${fmtNum(i.qty)}`).join(', ')}</span>
                      : <span className="text-muted-foreground">{boxLinesText(s.items || [], (s.box_orders?.length ?? 0) > 1)}</span>}
                    <span className="text-muted-foreground">{fmtUSD(s.label_cost_usd)}</span>
                    {s.shipped_at && <span className="text-muted-foreground">{fmtDateTime(s.shipped_at)}</span>}
                    {s.refund_status && s.refund_status !== 'SUCCESS' && <span className="rounded bg-amber-400/10 text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold uppercase">refund {s.refund_status}</span>}
                    {!s.b44_pushed_at && !isVoid(s) && order.external_id && <span className="inline-flex items-center gap-1 rounded bg-amber-400/10 text-amber-300 px-1.5 py-0.5 text-[10px] font-semibold uppercase" title="The ordering app has not been told about this shipment yet"><Led className="w-1.5 h-1.5" />not pushed</span>}
                    {/* positive-only: absence of the chip is the norm for
                        the 389 pre-feature labels — the ship-to notice
                        carries the general rule, so no amber noise here */}
                    {!isVoid(s) && s.shippo_order_id && (
                      <span className="rounded bg-emerald-400/10 text-emerald-300 px-1.5 py-0.5 text-[10px] font-semibold uppercase whitespace-nowrap"
                        title={`Label linked to Shippo order ${s.shippo_order_id} — Shippo emails this customer tracking updates${s.dest_email ? ` at ${s.dest_email}` : ''}.`}>
                        shippo emails
                      </span>
                    )}
                  </p>
                  {photos.filter(ph => Number(ph.shipment_id) === s.id).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {photos.filter(ph => Number(ph.shipment_id) === s.id).map(ph => (
                        <span key={ph.id} className="relative">
                          <img src={ph.thumb_data} alt="package photo" className="h-12 w-12 object-cover rounded border cursor-pointer" onClick={() => enlargePhoto(ph.id, s.id)} />
                          <button className="absolute -top-2.5 -right-2.5 rounded-full bg-background border w-6 h-6 text-xs leading-none" title="Remove photo (audited)"
                            onClick={() => removePhoto(ph.id, s.id)}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1">
                    {s.label_url && <a className="underline text-muted-foreground" href={s.label_url} target="_blank" rel="noreferrer">label</a>}
                    {!isVoid(s) && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" disabled={photoBusy} onClick={() => capturePhotos(s.id)}>+ photo</Button>
                    )}
                    {!s.b44_pushed_at && !isVoid(s) && order.external_id && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => retryPushRow(s)}>Push upstream</Button>
                    )}
                    {s.shippo_transaction_id && !s.refund_status && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-rose-400" onClick={() => refund(s)}>Request refund</Button>
                    )}
                    {s.shippo_transaction_id && s.refund_status && s.refund_status !== 'SUCCESS' && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => recheckRefund(s)}>Re-check refund</Button>
                    )}
                    {!isVoid(s) && s.carrier !== 'upstream' && !CARRIER_HAD_IT.includes(s.tracking_status || '')
                      && !['delivered', 'reshipped'].includes(s.status) && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-rose-400"
                        title="This box never went out — put its units back on the pack list now (the label refund is separate)"
                        onClick={() => openCancel(s)}>
                        {cancelId === s.id ? 'Keep shipment' : 'Cancel shipment'}
                      </Button>
                    )}
                    {((s.cancelled_at && !s.upstream_reset_at) || (s.refund_status === 'SUCCESS' && s.b44_pushed_at && !s.upstream_reset_at)) && order.external_id && (
                      <span className="inline-flex items-center gap-1">
                        <Select value={restorePick[s.id] ?? defaultRestore(s)} onValueChange={v => setRestorePick(p => ({ ...p, [s.id]: v }))}>
                          <SelectTrigger className="h-6 w-28 text-[11px]" aria-label="Ordering-app status to restore" title="The status the ordering app goes back to when nothing else on the order has shipped">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {restoreOptions(s).map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={cancelBusy}
                          title="Take this box back out of the ordering app: clear the ship dates it set, mark its tracking note cancelled, and put the status back"
                          onClick={() => retryReset(s)}>
                          Reset ordering app
                        </Button>
                      </span>
                    )}
                    {!isVoid(s) && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]"
                        title="Correct this shipment's recorded contents (audited) — for items marked shipped that weren't, or shipped items that were never recorded"
                        onClick={() => openFixItems(s)}>
                        {fixItemsId === s.id ? 'Close fix' : 'Fix items'}
                      </Button>
                    )}
                  </div>
                  {fixItemsId === s.id && (
                    <div className="rounded border border-border/60 p-2 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        Correct what this box actually contained. Freed quantities return to remaining-to-pack and the shipment re-offers "Push upstream" with the corrected contents. The ordering app is never downgraded — if it already shows these items or the order as shipped, correct it there by hand.
                      </p>
                      <Input placeholder="Correction reason (audited) — e.g. LOBSTER R30 never went in this box" value={fixReason} onChange={e => setFixReason(e.target.value)} className="h-8 text-xs" />
                      {(s.items || []).map(i => {
                        const pl = packLines.find(l => Number(l.order_item_id) === Number(i.order_item_id));
                        return (
                          <div key={i.order_item_id} className="flex items-center gap-2">
                            <span className="text-xs font-medium truncate">{(s.box_orders?.length ?? 0) > 1 && i.order_number ? `${i.order_number} · ` : ''}{i.sku_code}</span>
                            <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                              recorded {fmtNum(i.qty)}{pl && Number(pl.remaining_qty) > 0 ? ` · +${fmtNum(pl.remaining_qty)} available` : ''}
                            </span>
                            <Input value={fixQtys[i.order_item_id] ?? String(Number(i.qty))} inputMode="decimal"
                              aria-label={`New quantity for ${i.sku_code}`}
                              onChange={e => setFixQtys(q => ({ ...q, [i.order_item_id]: e.target.value }))}
                              className="h-7 w-16 text-xs ml-auto" />
                            <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={fixBusy || Number(fixQtys[i.order_item_id] ?? i.qty) === Number(i.qty)}
                              onClick={() => applyItemFix(s, Number(i.order_item_id), fixQtys[i.order_item_id] ?? String(Number(i.qty)), i.sku_code, String(i.qty))}>
                              Set
                            </Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] text-rose-400" disabled={fixBusy}
                              onClick={() => applyItemFix(s, Number(i.order_item_id), '0', `${i.sku_code} × ${fmtNum(i.qty)}`, String(i.qty))}>
                              Remove
                            </Button>
                          </div>
                        );
                      })}
                      {(s.items || []).length === 0 && (
                        <p className="text-[11px] text-amber-300">Every recorded line is gone — this box now counts as empty.</p>
                      )}
                      {(() => {
                        const onShipment = new Set((s.items || []).map(i => Number(i.order_item_id)));
                        // a box takes lines only of the orders it carries (1790109100)
                        const inBox = new Set(s.box_orders?.length ? s.box_orders.map(b => Number(b.id)) : [Number(s.order_id)]);
                        const addable = packLines.filter(l => !onShipment.has(Number(l.order_item_id)) && Number(l.remaining_qty) > 0 && inBox.has(Number(l.order_id)));
                        if (addable.length === 0) return null;
                        return (
                          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/40">
                            <Select value={fixAddItem} onValueChange={setFixAddItem}>
                              <SelectTrigger className="h-7 w-52 text-xs"><SelectValue placeholder="Add a line that DID ship…" /></SelectTrigger>
                              <SelectContent>
                                {addable.map(l => (
                                  <SelectItem key={l.order_item_id} value={String(l.order_item_id)}>
                                    {inBox.size > 1 ? `${l.order_number} · ` : ''}{l.sku_code} (remaining {fmtNum(l.remaining_qty)})
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Input placeholder="qty" value={fixAddQty} inputMode="decimal" aria-label="Quantity to add"
                              onChange={e => setFixAddQty(e.target.value)} className="h-7 w-14 text-xs" />
                            <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={fixBusy || !fixAddItem || !(Number(fixAddQty) > 0)}
                              onClick={() => applyItemFix(s, Number(fixAddItem), fixAddQty, packLines.find(l => String(l.order_item_id) === fixAddItem)?.sku_code || 'line', '0')}>
                              Add
                            </Button>
                          </div>
                        );
                      })()}
                      {fixMsg && <p className={`text-[11px] ${fixMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{fixMsg.text}</p>}
                    </div>
                  )}
                  {s.dest_differs && !isVoid(s) && (
                    <p className="text-[11px] text-amber-300">
                      This label was made for {s.dest_differs} — the order's ship-to has changed since. If the box hasn't gone out, cancel it or refund the label and ship again.
                    </p>
                  )}
                  {s.cancelled_at && (
                    <p className="text-[11px] text-muted-foreground">
                      Cancelled {fmtDateTime(s.cancelled_at)}{s.cancelled_by ? ` by ${s.cancelled_by}` : ''} — {s.cancel_reason}. Nothing went out; its units are back on the pack list.
                      {s.shippo_transaction_id && s.refund_status !== 'SUCCESS' && ' The label refund settles separately.'}
                      {s.upstream_reset_at && ` Ordering app reset ${fmtDateTime(s.upstream_reset_at)}.`}
                    </p>
                  )}
                  {cancelId === s.id && (
                    <div className="rounded border border-rose-400/40 p-2 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        Only for a box that did <span className="font-semibold">not</span> go out. Its {(s.items || []).map(i => `${i.sku_code} × ${fmtNum(i.qty)}`).join(', ') || 'recorded lines'} go
                        back on the pack list right away and the order returns to Ready to pack — no waiting for the label refund, which settles at Shippo on its own.
                        {order.external_id && ' The ordering app is reset for this box: its ship dates cleared, its tracking note marked cancelled, and the status put back.'}
                      </p>
                      <Input placeholder="Reason (audited, and on the ordering-app note) — e.g. marked shipped by mistake" value={cancelReason}
                        onChange={e => setCancelReason(e.target.value)} className="h-8 text-xs" />
                      {order.external_id && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] text-muted-foreground">Ordering-app status if nothing else on the order shipped:</span>
                          <Select value={restorePick[s.id] ?? defaultRestore(s)} onValueChange={v => setRestorePick(p => ({ ...p, [s.id]: v }))}>
                            <SelectTrigger className="h-7 w-32 text-xs" aria-label="Ordering-app status to restore"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {restoreOptions(s).map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          {!RESTORABLE(s.pushed_prior_status) && (
                            <span className="text-[11px] text-muted-foreground">(the status before the push was not recorded — verified is a paid order awaiting shipment)</span>
                          )}
                        </div>
                      )}
                      {s.shippo_transaction_id && !s.refund_status && (
                        <label className="flex items-center gap-2 text-[11px]">
                          <input type="checkbox" checked={cancelAlsoRefund} onChange={e => setCancelAlsoRefund(e.target.checked)} />
                          Also request the label refund ({fmtUSD(s.rate_amount || s.label_cost_usd)})
                        </label>
                      )}
                      {s.refund_status && <p className="text-[11px] text-muted-foreground">Label refund already {s.refund_status.toLowerCase()} — it keeps settling on its own.</p>}
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={cancelBusy} onClick={() => setCancelId(null)}>Keep shipment</Button>
                        <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={cancelBusy || !cancelReason.trim()} onClick={() => confirmCancel(s)}>
                          {cancelBusy ? 'Cancelling…' : 'Cancel shipment'}
                        </Button>
                      </div>
                      {cancelMsg && <p className="text-[11px] text-rose-300">{cancelMsg}</p>}
                    </div>
                  )}
                  {rowMsg[s.id] && <p className="text-amber-200">{rowMsg[s.id]}</p>}                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </DialogContent>
      {viewPhoto && (
        <Dialog open onOpenChange={v => { if (!v) setViewPhoto(null); }}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>Package photo</DialogTitle></DialogHeader>
            <img src={viewPhoto} alt="package photo (full size)" className="max-w-full max-h-[70vh] object-contain rounded" />
          </DialogContent>
        </Dialog>
      )}
    </Dialog>
  );
}
