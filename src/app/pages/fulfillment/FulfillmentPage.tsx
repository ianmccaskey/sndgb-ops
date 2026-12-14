import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listFulfillmentQueue from '@/actions/fulfillment/listFulfillmentQueue';
import markOrderDirectFulfilled from '@/actions/fulfillment/markOrderDirectFulfilled';
import markDirectLinesShipped from '@/actions/fulfillment/markDirectLinesShipped';
import getPackableItems from '@/actions/fulfillment/getPackableItems';
import listOrderShipments from '@/actions/fulfillment/listOrderShipments';
import markShipmentPushed from '@/actions/fulfillment/markShipmentPushed';
import claimOrderUpstream from '@/actions/fulfillment/claimOrderUpstream';
import releaseOrderUpstream from '@/actions/fulfillment/releaseOrderUpstream';
import appendOrderAdminNote from '@/actions/orders/appendOrderAdminNote';
import { pushShipmentUpstream } from '@/lib/pushShipment';
import type { PushPackableLine } from '@/lib/pushShipment';
import adoptUpstreamShipment from '@/actions/fulfillment/adoptUpstreamShipment';
import listReceiveAddresses from '@/actions/receiving/listReceiveAddresses';
import listUndeliveredShipmentTracks from '@/actions/fulfillment/listUndeliveredShipmentTracks';
import updateShipmentTracking from '@/actions/fulfillment/updateShipmentTracking';
import listCampaignCatalogProducts from '@/actions/receiving/listCampaignCatalogProducts';
import { useApp } from '@/app/AppContext';
import { useAutoAdopt } from '@/app/AutoAdopt';
import { AutoAdoptCard } from '@/components/AutoAdoptCard';
import { useShippoHttp } from '@/lib/useShippoHttp';
import { isTestKey, trackPackage } from '@/lib/shippo';
import { B44_DEFAULT_APP_ID, getB44Order, listB44Orders } from '@/lib/base44';
import { rows, dbText } from '@/lib/rows';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { fmtNum, fmtDate } from '@/lib/fmt';
import { StatusPill } from '@/components/StatusPill';
import { Led } from '@/components/Led';
import { Skeleton } from '@/components/ui/skeleton';
import { productChipClass } from '@/app/pages/receiving/shared';
import type { RxAddress } from '@/app/pages/receiving/shared';
import { ShippingModal } from './ShippingModal';
import type { QueueOrder } from './ShippingModal';
import { Truck, PauseCircle, Filter, Check, X, ChevronDown, Zap } from 'lucide-react';
import { Field } from '@/components/Field';
import { TrackingLink } from '@/components/TrackingLink';
import { isExpedited, shipSpeedLabel } from '@/lib/shipSpeed';
import { groupOrderPackages, packageItemsText, packageLinesText } from '@/lib/orderPackages';
import type { OrderPackage } from '@/lib/orderPackages';

type QueueRow = QueueOrder & {
  hold_shipping: boolean; admin_note: string | null;
  recon_status: string | null; pending_payment_count: string;
  items_summary: string; item_count: string;
  remaining_summary: string; remaining_packable_qty: string; shipped_packable_qty: string;
  packable_json: { product_id: number; sku: string; remaining: number | string }[] | null;
  shipped_json: { product_id: number; sku: string; shipped: number | string }[] | null;
  // the lines we pack, as ordered: a row of several orders sums them
  items_json: { sku: string; qty: number | string }[] | null;
  upstream_check_json: { ext: string; effective: number | string; shipped: number | string }[] | null;
  direct_items_summary: string; direct_outstanding_summary: string;
  direct_outstanding_ids: string; all_direct: boolean; direct_outstanding: boolean;
  // the same outstanding vendor-direct lines with their vendor (1790110800)
  direct_outstanding_json: { sku: string; qty: number | string; vendor: string }[] | null;
  shipment_state: string | null; shipment_count: string;
  has_draft: boolean; draft_needs_recovery: boolean; push_outstanding: boolean;
  // a cancelled box (recorded shipped by mistake) the ordering app may still show
  upstream_reset_outstanding: boolean;
  tracking_numbers: string; label_cost_total: string;
  finalized_count: string; delivered_count: string; returned_count: string; last_delivered_at: string | null;
  attention_count: string; attention_substatus: string | null;
  out_for_delivery_count: string; moving_count: string; next_eta: string | null;
};
type CatalogProduct = { id: number; sku_code: string; digital: boolean; active: boolean };
// one row of every tab: a member's orders to one name and address (equal
// box_key; Direct ship 1790110800, the other tabs Ian 2026-12-14), led by the
// earliest order, or one order alone (src/lib/orderPackages.ts)
type OrderGroup = OrderPackage<QueueRow>;
const NO_LABEL = { carrier: '', tracking: '' };

export function FulfillmentPage() {
  const { groupBuyId, groupBuy, userName, settings } = useApp();
  const shippoKey = settings.shippo_api_key || '';
  const testMode = shippoKey !== '' && isTestKey(shippoKey);
  const shippoHttp = useShippoHttp();
  const cfg = { appId: settings.base44_app_id || B44_DEFAULT_APP_ID, token: settings.base44_token || '' };
  const [stage, setStage] = useState('ready');
  // product filters: CONTAINS (order has remaining work on any selected
  // product) or ONLY (…and on nothing else). Both key on REMAINING work.
  const [filterIds, setFilterIds] = useState<Set<number>>(new Set());
  // the mode is STICKY per device (localStorage): it resetting to
  // 'contains' on every load made phone and desktop silently disagree —
  // the same selection filtered "wrong" on mobile because the tiny
  // toggle had defaulted back
  const [filterMode, setFilterModeState] = useState<'contains' | 'only'>(() => {
    try { return localStorage.getItem('sndgb.fulfillFilterMode') === 'only' ? 'only' : 'contains'; } catch { return 'contains'; }
  });
  const setFilterMode = (m: 'contains' | 'only') => {
    setFilterModeState(m);
    try { localStorage.setItem('sndgb.fulfillFilterMode', m); } catch { /* per-device convenience only */ }
  };
  const productIdsCsv = Array.from(filterIds).sort((a, b) => a - b).join(',');
  const enabled = groupBuyId != null;
  const [raw, queueLoading, , reload] = useLoadAction(listFulfillmentQueue,
    [],
    { group_buy_id: groupBuyId, stage, product_ids: productIdsCsv, filter_mode: filterMode },
    { enabled });
  const queue = rows<QueueRow>(raw);
  // BELT AND BRACES: filterMode sits in the load deps above, but the
  // platform runtime was observed (live, on mobile) NOT re-running the
  // load when only the mode string changed — the operator had to remove
  // and re-add a product chip to force a fetch. An explicit reload on
  // every mode change costs at most one duplicate idempotent read.
  const modeMounted = useRef(false);
  useEffect(() => {
    if (!modeMounted.current) { modeMounted.current = true; return; }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterMode]);
  const [rawAddresses, , , reloadAddresses] = useLoadAction(listReceiveAddresses, [], {});
  const addresses = rows<RxAddress>(rawAddresses);
  // ONLY the selected campaign's products — the whole catalog made the
  // filter and the session picker a wall of every buy's SKUs (Ian,
  // 2026-10-21). Digital products (COA certificates) are never packed —
  // they don't belong in the filter chips or the session pool either.
  const [rawProducts] = useLoadAction(listCampaignCatalogProducts, [], { group_buy_id: groupBuyId }, { enabled });
  const products = useMemo(() => rows<CatalogProduct>(rawProducts).filter(p => p.active && !p.digital), [rawProducts]);
  const [doMarkDirect] = useMutateAction(markOrderDirectFulfilled);
  const [doMarkDirectLines] = useMutateAction(markDirectLinesShipped);

  // ---- the ordering-app shipments pass (src/lib/autoAdopt.ts): once per
  // campaign when the page opens, and on the card's button. A no-op for a
  // campaign the ordering app does not run. The queue reloads when a run
  // ends so adopted quantities leave "remaining to pack" at once. ----
  const autoAdopt = useAutoAdopt();
  useEffect(() => {
    if (groupBuyId != null) void autoAdopt.run(groupBuyId, 'fulfillment page');
  }, [groupBuyId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!autoAdopt.state.running && autoAdopt.state.summary) reload();
  }, [autoAdopt.state.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const runAutoAdoptNow = () => { if (groupBuyId != null) void autoAdopt.run(groupBuyId, 'manual'); };

  // ---- Push All (Shipped tab): every order flagged "not pushed" gets its
  // finalized-but-unpushed boxes pushed to the ordering app, one at a
  // time. Each push is the SAME spine as the modal's "Push upstream"
  // (pushShipmentUpstream): local note first, read-merge-write, verified,
  // stamped — a failure on one order never blocks the rest. ----
  const [fetchShipmentsJit] = useMutateAction(listOrderShipments);
  const [fetchPackableJit] = useMutateAction(getPackableItems);
  const [doAppendNote] = useMutateAction(appendOrderAdminNote);
  const [doMarkPushed] = useMutateAction(markShipmentPushed);
  const [doClaimLease] = useMutateAction(claimOrderUpstream);
  const [doReleaseLease] = useMutateAction(releaseOrderUpstream);
  const pushAllInFlight = useRef(false);
  const [pushAllBusy, setPushAllBusy] = useState(false);
  const [pushAllMsg, setPushAllMsg] = useState('');
  const pushAllCandidates = queue.filter(r => r.push_outstanding);
  const pushAll = async () => {
    if (pushAllInFlight.current) return;
    if (!cfg.token) { setPushAllMsg('Add the ordering-app token in Settings first.'); return; }
    pushAllInFlight.current = true;
    setPushAllBusy(true);
    const targets = pushAllCandidates;
    let pushedBoxes = 0;
    const failures: string[] = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const r = targets[i];
        setPushAllMsg(`Pushing ${r.order_number} (${i + 1}/${targets.length})…`);
        // JIT authoritative reads per order — never this page's stale rows
        type JitShip = {
          id: number; finalized_at: string | null; b44_pushed_at: string | null;
          refund_status: string | null; cancelled_at: string | null; push_epoch: number; carrier: string | null;
          tracking_number: string | number | null;
          items: { order_item_id: number; qty: string; sku_code: string }[];
        };
        let ships: JitShip[];
        try {
          const shipRes = await fetchShipmentsJit({ order_id: r.id }) as unknown[] | null;
          ships = (Array.isArray(shipRes) ? shipRes as JitShip[] : [])
            .filter(s => s.finalized_at && !s.b44_pushed_at && s.refund_status !== 'SUCCESS' && !s.cancelled_at);
        } catch {
          failures.push(`${r.order_number}: could not read its shipments`);
          continue;
        }
        if (ships.length === 0) continue;   // pushed meanwhile in another session
        // the packing state, read by each push only once it holds the
        // order's upstream lease
        const loadPackable = async (): Promise<PushPackableLine[]> => {
          const pkRes = await fetchPackableJit({ order_id: r.id }) as unknown[] | null;
          return (Array.isArray(pkRes) ? pkRes : []).map(row => {
            const l = row as Record<string, unknown>;
            return {
              order_item_id: Number(l.order_item_id),
              product_external_id: l.product_external_id == null ? null : String(l.product_external_id),
              sku_code: String(l.sku_code ?? ''), effective_qty: String(l.effective_qty ?? '0'),
              shipped_qty: String(l.shipped_qty ?? '0'), direct_ship: !!l.direct_ship,
              direct_fulfilled_at: l.direct_fulfilled_at == null ? null : String(l.direct_fulfilled_at),
              digital: !!l.digital,
            };
          });
        };
        for (const s of ships) {
          const out = await pushShipmentUpstream({
            cfg, externalId: r.external_id || '', orderId: r.id, orderNumber: r.order_number,
            shipmentId: s.id, pushEpoch: Number(s.push_epoch || 0),
            carrier: s.carrier || '', tracking: s.tracking_number == null ? '' : dbText(s.tracking_number),
            shippedItems: (s.items || []).map(it => ({ sku: it.sku_code, qty: String(it.qty) })),
            loadPackable, userName, appendNote: doAppendNote, markPushed: doMarkPushed, claimLease: doClaimLease, releaseLease: doReleaseLease,
          });
          if (out.ok) pushedBoxes++;
          else failures.push(`${r.order_number}: ${out.message}`);
        }
      }
      setPushAllMsg(
        (pushedBoxes > 0 ? `Pushed ${pushedBoxes} box${pushedBoxes === 1 ? '' : 'es'} to the ordering app.` : 'Nothing was pushed.')
        + (failures.length > 0 ? ` ${failures.length} failed — ${failures.join(' · ')}` : ''));
      reload();
    } finally {
      pushAllInFlight.current = false;
      setPushAllBusy(false);
    }
  };

  // ---- Check deliveries (Shipped tab): poll Shippo tracking for every
  // finalized box the carrier hasn't yet called DELIVERED/RETURNED (the
  // delivered ones are never re-polled, so after the first full pass a
  // run only touches what's still moving). Sequential on purpose —
  // Shippo rate-limits bursts. Writes tracking snapshots only;
  // shipments.status (the operator state machine) is untouched. ----
  const [fetchUndelivered] = useMutateAction(listUndeliveredShipmentTracks);
  const [doUpdateShipTrack] = useMutateAction(updateShipmentTracking);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliveryMsg, setDeliveryMsg] = useState('');
  const [deliveryFailed, setDeliveryFailed] = useState(false);
  const deliveryInFlight = useRef(false);
  const deliveryCancel = useRef(false);
  const testCaveat = testMode ? ' (test mode — statuses simulated)' : '';
  const refreshDeliveries = async () => {
    if (deliveryInFlight.current) return;
    if (!shippoKey) { setDeliveryMsg('Add the Shippo API key in Settings first.'); setDeliveryFailed(true); return; }
    deliveryInFlight.current = true;
    deliveryCancel.current = false;
    setDeliveryBusy(true); setDeliveryMsg(''); setDeliveryFailed(false);
    let done = 0, total = 0, delivered = 0, failed = 0, skipped = 0;
    try {
      const res = await fetchUndelivered({ group_buy_id: groupBuyId }) as unknown[] | null;
      const boxes = (Array.isArray(res) ? res : []).map(r => {
        const x = r as Record<string, unknown>;
        return { id: Number(x.id), carrier: String(x.carrier ?? ''), tracking: dbText(x.tracking_number) };
      });
      total = boxes.length;
      if (total === 0) {
        setDeliveryMsg('No boxes need checking — everything finalized is already delivered or returned (or nothing has shipped yet).');
        return;
      }
      for (const b of boxes) {
        if (deliveryCancel.current) {
          setDeliveryMsg(`Stopped at box ${done} of ${total} — progress so far is saved; run it again to continue.${testCaveat}`);
          return;
        }
        setDeliveryMsg(`Checking box ${done + 1} of ${total}…`);
        const t = await trackPackage(shippoHttp, shippoKey, b.carrier, b.tracking);
        // the CAS refuses (zero rows) when the shipment's carrier/number
        // changed since the worklist — count it honestly, never as a
        // delivery the reload won't show
        const wr = await doUpdateShipTrack({
          shipment_id: b.id, carrier: b.carrier, tracking_number: b.tracking,
          status: t.status || '', substatus: t.substatus || '', status_date: t.statusDate || '', eta: t.eta || '', error: t.error || '',
        }).catch(() => null) as unknown[] | null;
        const stored = Array.isArray(wr) ? wr.length > 0 : !!wr;
        if (t.error) failed += 1;
        else if (!stored) skipped += 1;
        else if (t.status === 'DELIVERED') delivered += 1;
        done += 1;
        // gentle pacing on top of the fetch backoff — Shippo rate-limits
        // bursts, and a manufactured 429 would read as a failed lookup
        await new Promise(r => setTimeout(r, 250));
      }
      setDeliveryFailed(failed > 0);
      setDeliveryMsg(
        `Checked ${total} box${total === 1 ? '' : 'es'} — ${delivered} newly delivered`
        + (failed > 0 ? `, ${failed} lookup${failed === 1 ? '' : 's'} failed (open the order's Ship modal for the reason)` : '')
        + (skipped > 0 ? `, ${skipped} skipped (changed in another session)` : '')
        + (total >= 200 ? '. 200 boxes per run — run it again for the rest.' : '.')
        + testCaveat);
      reload();
    } catch (e: unknown) {
      setDeliveryFailed(true);
      setDeliveryMsg(`Delivery check stopped at box ${done} of ${total || '?'} — ${e instanceof Error ? e.message : 'unexpected error'}. Progress so far is saved; run it again to continue.`);
    } finally {
      deliveryInFlight.current = false;
      setDeliveryBusy(false);
    }
  };
  // carrier-said delivery badge for a queue row (both layouts). The
  // "carrier:" prefix IS the two-truths legibility on touch (the operator
  // StatusPill beside it can honestly still say shipped — tooltips don't
  // exist on phones). RETURNED outranks everything: it's the one carrier
  // outcome demanding operator action, and silence would hide it forever
  // since returned boxes leave the re-check worklist.
  const deliveredBadge = (r: QueueRow) => {
    const fin = Number(r.finalized_count || 0), del = Number(r.delivered_count || 0), ret = Number(r.returned_count || 0);
    const attn = Number(r.attention_count || 0), ofd = Number(r.out_for_delivery_count || 0);
    const refreshedNote = `Refreshed via "Check deliveries" on the Shipped tab.${testCaveat}`;
    // priority ladder — one badge, the most actionable state wins:
    // returned > needs-attention > out-for-delivery > delivered > moving
    if (ret > 0) {
      return (
        <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title="The carrier returned this box to sender — it needs re-shipping or follow-up">
          {fin > 1 ? `${ret} returned` : 'returned'}
        </span>
      );
    }
    if (attn > 0) {
      const label = (r.attention_substatus || 'needs attention').replace(/_/g, ' ');
      return (
        <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={`The carrier flagged ${attn === 1 ? 'a box' : `${attn} boxes`}: ${label} — the customer may be about to ask about this. ${refreshedNote}`}>
          carrier: {label}
        </span>
      );
    }
    if (ofd > 0) {
      return (
        <span className="rounded bg-cyan-400/15 text-cyan-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={`On the truck as of the last check${del > 0 ? ` (${del}/${fin} already delivered)` : ''}. ${refreshedNote}`}>
          carrier: out for delivery
        </span>
      );
    }
    if (del > 0 && del >= fin) {
      return (
        <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={`Carrier reports every box delivered — last on ${fmtDate(r.last_delivered_at)}. ${refreshedNote}`}>
          carrier: delivered {fmtDate(r.last_delivered_at)}
        </span>
      );
    }
    // an ETA is a PREDICTION: once the date passes it must say so, or old
    // data reads as wrong data ("eta Sep 20" shown on Sep 23)
    const etaPassed = r.next_eta != null && new Date(r.next_eta) < new Date(new Date().toDateString());
    const eta = r.next_eta ? ` · eta ${etaPassed ? 'passed ' : ''}${fmtDate(r.next_eta)}` : '';
    if (del > 0) {
      return (
        <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={`Some boxes are delivered, the rest still moving per the carrier. ${refreshedNote}`}>
          carrier: {del}/{fin} delivered{eta}
        </span>
      );
    }
    // nothing delivered yet — movement shows only when a poll has actually
    // seen the box (tracking_status is poll-written only, so never-checked
    // shipments stay honestly badge-less; a TRANSIT box with no carrier
    // ETA still counts as moving)
    if (Number(r.moving_count || 0) > 0 || r.next_eta) {
      return (
        <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={`In transit per the carrier. ${refreshedNote}`}>
          carrier: in transit{eta}
        </span>
      );
    }
    return null;
  };

  // tracking_numbers is the queue's pre-joined "carrier number, carrier
  // number" string (string_agg with ', '); carrier tokens carry no
  // spaces and numbers no commas, so the split is unambiguous — each
  // pair becomes a carrier-site link
  const trackingLinks = (joined: string) => joined.split(', ').map((pair, i) => {
    const sp = pair.indexOf(' ');
    const carrier = sp > 0 ? pair.slice(0, sp) : '';
    const num = sp > 0 ? pair.slice(sp + 1) : pair;
    return (
      <React.Fragment key={i}>
        {i > 0 && ', '}
        <TrackingLink carrier={carrier} tracking={num}>{pair}</TrackingLink>
      </React.Fragment>
    );
  });

  const [shipping, setShipping] = useState<QueueRow | null>(null);
  // refresh the address list every time the Ship modal opens: the
  // draft-create CAS compares the CLIENT's address snapshot against the
  // DB row at write time, so an address edited in another tab (Ian: add
  // the missing Shippo email, switch back, buy) would quote against the
  // stale copy and fail at purchase with the catch-all refusal message —
  // reload-on-open picks the edit up BEFORE the quote instead
  const shippingOpen = shipping != null;
  useEffect(() => {
    if (shippingOpen) reloadAddresses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shippingOpen]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [filterOpen, setFilterOpen] = useState(false);
  // free-text search over the loaded stage: order #, customer, tracking
  const [search, setSearch] = useState('');

  // ---- shipment session: on-hand quantities typed by the operator; the
  // queue splits into fully / partially packable and the pool counts DOWN
  // as boxes ship (onShipped) ----
  const [sessionOpen, setSessionOpen] = useState(false);
  // default OFF (per Ian): an active session shows ONLY orders the pool
  // fully covers; partials appear only when toggled on
  const [showPartials, setShowPartials] = useState(false);
  const [pool, setPool] = useState<Record<number, string>>({});
  // switching campaigns drops the product filter and the session pool:
  // both hold product ids of the buy they were picked in, and an id that
  // is no longer in `products` would keep narrowing the queue (or hold
  // units in the pool) with no chip or row left to show or remove it
  const campaignMounted = useRef(false);
  useEffect(() => {
    if (!campaignMounted.current) { campaignMounted.current = true; return; }
    setFilterIds(new Set());
    setPool({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupBuyId]);
  const [sAddProduct, setSAddProduct] = useState('');
  const [sAddQty, setSAddQty] = useState('');
  const poolEntries = Object.entries(pool);
  const poolUnitsLeft = poolEntries.reduce((s, [, v]) => s + Math.max(0, Number(v) || 0), 0);
  const addToPool = () => {
    if (!sAddProduct || !(Number(sAddQty) > 0)) return;
    // a NEW session (pool currently empty of stock) always starts
    // default-off for partials, even if a prior session toggled them on
    if (!Object.values(pool).some(v => Number(v) > 0)) setShowPartials(false);
    setPool(m => ({ ...m, [Number(sAddProduct)]: sAddQty.trim() }));
    setSAddProduct(''); setSAddQty('');
  };
  // active whenever the pool holds stock — hiding the card is a display
  // choice, not a session end (the toolbar button shows the loaded state;
  // Reset ends the session)
  const sessionActive = Object.values(pool).some(v => Number(v) > 0);
  // the order the greedy allocator walks the queue: biggest orders first,
  // or oldest first (order numbers are sequential) — sticky per device
  const [sessionSort, setSessionSort] = useState<'largest' | 'oldest'>(() => {
    try { return localStorage.getItem('sndgb.sessionSort') === 'oldest' ? 'oldest' : 'largest'; } catch { return 'largest'; }
  });
  const pickSessionSort = (v: 'largest' | 'oldest') => {
    setSessionSort(v);
    try { localStorage.setItem('sndgb.sessionSort', v); } catch { /* per-device nicety */ }
  };
  const rowNeed = (r: QueueRow) => (r.packable_json || []).reduce((s, l) => s + Math.max(0, Number(l.remaining) || 0), 0);
  // every tab lists a member's orders to one name and address as ONE row
  // under the earliest order (Ian 2026-12-14: "I only see one fulfillment
  // order per customer address and all the additional orders are listed in
  // that. Use the first order as the one shown in the list"); on Ready the
  // Ship dialog already packs them in one box (1790109100). A row's Ship
  // packs only orders that can go in a box now (the dialog's rule, as
  // listShipBoxOrders reads it: paid, not held, something of ours left), so on
  // a tab that also lists others (All, Shipped, Packed) those that can and
  // those that can't are two rows; on Ready every order can
  const packableNow = (r: QueueRow) => !r.hold_shipping && ['matched', 'over'].includes(r.recon_status || '')
    && Number(r.remaining_packable_qty) > 0;
  const queueGroups = useMemo(() => groupOrderPackages(queue, r =>
    stage === 'direct' ? (r.box_key ?? null) : `${r.box_key}:${packableNow(r) ? 'pack' : 'other'}`),
  [queue, stage]);
  const groupNeed = (g: OrderGroup) => g.members.reduce((s, m) => s + rowNeed(m), 0);
  // GREEDY PACKING PLAN (Ian: "only show orders I can fit into the session
  // until all on-hand stock is depleted"): walk the ready queue in the
  // chosen order and RESERVE each row's full remaining need from the
  // pool; a row lists only if everything still fits AFTER the rows
  // above it took their share — every listed order is packable TOGETHER,
  // not just individually. A row is a member's orders to one address, which
  // Ship packs in one box, so all of them fit or none do. A row too big for
  // what's left doesn't block smaller ones behind it. Integer hundredths
  // (split kits ship in 0.5s).
  const allocation = useMemo(() => {
    const allocated = new Set<number>();
    const left = new Map<number, number>();
    for (const [pid, v] of Object.entries(pool)) left.set(Number(pid), Math.round(Math.max(0, Number(v) || 0) * 100));
    if (!sessionActive || stage !== 'ready') return { allocated, left };
    const groups = queueGroups.filter(g => groupNeed(g) > 0);
    groups.sort((a, b) => sessionSort === 'largest'
      ? groupNeed(b) - groupNeed(a) || a.lead.order_number.localeCompare(b.lead.order_number)
      : a.lead.order_number.localeCompare(b.lead.order_number));
    for (const g of groups) {
      const need = new Map<number, number>();
      for (const m of g.members) {
        for (const l of m.packable_json || []) {
          const cents = Math.round(Math.max(0, Number(l.remaining) || 0) * 100);
          if (cents > 0) need.set(Number(l.product_id), (need.get(Number(l.product_id)) || 0) + cents);
        }
      }
      if (need.size === 0) continue;
      if ([...need].every(([pid, cents]) => (left.get(pid) || 0) >= cents)) {
        for (const [pid, cents] of need) left.set(pid, (left.get(pid) || 0) - cents);
        for (const m of g.members) allocated.add(Number(m.id));
      }
    }
    return { allocated, left };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueGroups, sessionActive, stage, sessionSort, JSON.stringify(pool)]);
  const sessionLeftoverUnits = [...allocation.left.values()].reduce((s, c) => s + c, 0) / 100;
  // ---- per-product totals strip (Ian): on 'ready', how much of each
  // product it takes to fill everything on the tab (sum of remaining —
  // drafts already hold their share, so this is what still needs pulling
  // off the shelf); on 'shipped', how much of each product has actually
  // gone out (finalized boxes only). Aggregated over the loaded stage —
  // product filters scope it, the search box (find-an-order) does not. ----
  const productTotals = useMemo(() => {
    if (stage !== 'ready' && stage !== 'shipped') return [];
    const acc = new Map<number, { sku: string; qty: number }>();
    for (const r of queue) {
      const lines = stage === 'ready'
        ? (r.packable_json || []).map(l => ({ pid: Number(l.product_id), sku: l.sku, qty: Number(l.remaining) }))
        : (r.shipped_json || []).map(l => ({ pid: Number(l.product_id), sku: l.sku, qty: Number(l.shipped) }));
      for (const l of lines) {
        if (!(l.qty > 0)) continue;
        const e = acc.get(l.pid);
        if (e) e.qty += l.qty; else acc.set(l.pid, { sku: l.sku, qty: l.qty });
      }
    }
    return Array.from(acc.entries())
      .map(([pid, v]) => ({ pid, sku: v.sku, qty: Math.round(v.qty * 100) / 100 }))
      .sort((a, b) => b.qty - a.qty || a.sku.localeCompare(b.sku));
  }, [queue, stage]);
  const productTotalUnits = Math.round(productTotals.reduce((s, t) => s + t.qty, 0) * 100) / 100;
  // the breakdown is opt-in (Ian: a dozen products wrapped freely on a
  // phone is a jumble you shouldn't be forced past) — collapsed by
  // default, sticky per device like the other fulfillment toggles
  const [totalsOpen, setTotalsOpenState] = useState<boolean>(() => {
    try { return localStorage.getItem('sndgb.fulfillTotalsOpen') === '1'; } catch { return false; }
  });
  const setTotalsOpen = (v: boolean) => {
    setTotalsOpenState(v);
    try { localStorage.setItem('sndgb.fulfillTotalsOpen', v ? '1' : '0'); } catch { /* per-device nicety */ }
  };

  const packability = (r: QueueRow): 'full' | 'partial' | 'none' => {
    if (allocation.allocated.has(Number(r.id))) return 'full';
    // partial = the pool LEFT OVER after every full fit could still start
    // a partial box for this order
    const lines = (r.packable_json || []).map(l => ({ pid: Number(l.product_id), remaining: Number(l.remaining) }));
    if (lines.length === 0) return 'none';
    return lines.some(l => l.remaining > 0 && (allocation.left.get(l.pid) || 0) > 0) ? 'partial' : 'none';
  };
  const onShipped = (items: { product_id: number; qty: number }[]) => {
    setPool(p => {
      const n = { ...p };
      for (const i of items) {
        if (n[i.product_id] !== undefined && n[i.product_id] !== '') {
          n[i.product_id] = String(Math.max(0, Number(n[i.product_id]) - i.qty));
        }
      }
      return n;
    });
  };

  // ---- upstream status check: pull every ordering-app order's status and
  // flag rows the ordering app marks shipped-like while no local shipment is
  // recorded (Paige marks shipped over there; this app is the record of
  // carrier + tracking). The snapshot stays bound to its full source
  // identity — campaign relink or settings edits make it inert, same
  // discipline as the Import pull. ----
  const [upstream, setUpstream] = useState<{
    forGroupBuyId: number; appId: string; gbExternalId: string; token: string;
    at: string; total: number;
    // per upstream order: status + which item product ids carry a
    // shipped_date there (the ordering app tracks shipment per ITEM);
    // qty preserved so adoption can clamp to what upstream actually shipped
    byId: Record<string, { status: string; shipped: { pid: string; date: string; qty: number }[] }>;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const canCheck = !!cfg.token && !!groupBuy?.external_id;
  // each check carries a request id; a completion older than the latest id
  // writes NOTHING — a check dispatched before a campaign/settings switch
  // can never repopulate results (or errors) after switching back
  const checkReq = useRef(0);
  const checkUpstream = async () => {
    if (!canCheck || !groupBuy?.external_id || groupBuyId == null) return;
    const source = { forGroupBuyId: groupBuyId, appId: cfg.appId, gbExternalId: groupBuy.external_id, token: cfg.token };
    const req = ++checkReq.current;
    setChecking(true); setCheckError('');
    try {
      // a stalled upstream must not wedge the button: the race loser is
      // simply dropped (nothing is attached to it), so a timeout leaves
      // the check retryable and a late resolution writes nothing
      const orders = await Promise.race([
        listB44Orders(cfg, source.gbExternalId),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Ordering app check timed out after 30 seconds — try again.')), 30000)),
      ]);
      if (req !== checkReq.current) return;
      const byId: Record<string, { status: string; shipped: { pid: string; date: string; qty: number }[] }> = {};
      for (const o of orders) {
        byId[String(o.id)] = {
          status: String(o.status ?? ''),
          shipped: (Array.isArray(o.items) ? o.items : [])
            .filter(it => it.shipped_date != null && String(it.shipped_date) !== '' && it.product_id != null)
            .map(it => ({ pid: String(it.product_id), date: String(it.shipped_date), qty: Number(it.quantity ?? 0) })),
        };
      }
      setUpstream({ ...source, at: new Date().toLocaleTimeString(), total: orders.length, byId });
    } catch (e: unknown) {
      if (req !== checkReq.current) return;
      setCheckError(e instanceof Error ? e.message : 'Failed to check the ordering app');
    } finally {
      if (req === checkReq.current) setChecking(false);
    }
  };
  // hard-DROP the snapshot on any source-identity change (not just hide
  // it): switching campaigns or editing settings and switching back must
  // never resurrect an old check as if it were current
  // show only the rows the check flagged (badge rows) — banner-toggled
  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false);
  useEffect(() => {
    checkReq.current++;
    setUpstream(null); setCheckError(''); setChecking(false); setShowFlaggedOnly(false);
  }, [groupBuyId, groupBuy?.external_id, cfg.appId, cfg.token]);
  const upstreamLive = upstream
    && upstream.forGroupBuyId === groupBuyId
    && upstream.gbExternalId === (groupBuy?.external_id || '')
    && upstream.appId === cfg.appId
    && upstream.token === cfg.token
    ? upstream : null;
  // upstream vocabulary is app-defined, so shipped-like is an EXACT
  // allowlist of the statuses Paige actually sets — a loose substring
  // match would badge exception states ("delivery exception",
  // "undeliverable return") and drive bogus manual records. Statuses that
  // merely LOOK shipping-related surface informationally, never as badges.
  const upstreamShippedLike = (s: string) => ['shipped', 'delivered'].includes(s.trim().toLowerCase());
  // discovered live 2026-08-30: the ordering app's partial vocabulary is
  // 'partially_shipped' — recognized as its own class, never as fully shipped
  const upstreamPartial = (s: string) => s.trim().toLowerCase() === 'partially_shipped';
  const upstreamShipAdjacent = (s: string) => !upstreamShippedLike(s) && !upstreamPartial(s) && /ship|deliver/i.test(s);
  const LOCAL_SHIPPED = new Set(['shipped', 'delivered', 'reshipped']);
  const upstreamInfoOf = (r: QueueRow) =>
    upstreamLive && r.external_id ? upstreamLive.byId[String(r.external_id)] : undefined;
  const upstreamStatusOf = (r: QueueRow): string | undefined => upstreamInfoOf(r)?.status;
  const upstreamMismatch = (r: QueueRow): boolean => {
    const s = upstreamStatusOf(r);
    if (!s || !upstreamShippedLike(s)) return false;
    // the ordering app still carries a box cancelled here: the fix is its
    // reset, never recording that same box again ("ordering app not reset")
    if (r.upstream_reset_outstanding) return false;
    // vendor-direct completion is recorded WITHOUT a local shipment row —
    // an all-direct order whose vendor lines are marked sent is fully
    // accounted for here, never a mismatch
    if (r.all_direct && !r.direct_outstanding) return false;
    return !LOCAL_SHIPPED.has(r.shipment_state || '');
  };
  // the right recording flow differs: all-direct orders resolve via the
  // Direct ship tab's "Vendor shipped", everything else via Ship > manual
  const mismatchTitle = (r: QueueRow) => r.all_direct
    ? `The ordering app marks this order "${upstreamStatusOf(r)}" but its vendor-shipped items are not marked sent here — use "Vendor shipped" on the Direct ship tab`
    : `The ordering app marks this order "${upstreamStatusOf(r)}" but no shipment is fully recorded here — open Ship and record the carrier + tracking (manual entry)`;
  // partially_shipped upstream, checked PER ITEM against finalized local
  // evidence: an upstream-shipped item whose local line has no finalized
  // shipped quantity is an unrecorded box — an unrelated older local box
  // (or a mere draft) on some OTHER line must not suppress the warning.
  // Items that don't map to a local line fall back to the order-level
  // finalized check.
  const partialMismatch = (r: QueueRow): boolean => {
    const info = upstreamInfoOf(r);
    if (!info || !upstreamPartial(info.status)) return false;
    if (r.upstream_reset_outstanding) return false;
    if (r.all_direct && !r.direct_outstanding) return false;
    const locals = r.upstream_check_json || [];
    const mapped = info.shipped.filter(u => locals.some(l => String(l.ext) === u.pid));
    if (mapped.length > 0) {
      // quantity-deficit aware: local finalized shipped must cover the
      // upstream-shipped quantity (capped at local effective); unusable
      // upstream quantities fall back to the any-coverage check
      return mapped.some(u => {
        const l = locals.find(x => String(x.ext) === u.pid)!;
        const eff = Number(l.effective);
        if (!(eff > 0)) return false;
        const shipped = Number(l.shipped);
        const target = Number.isFinite(u.qty) && u.qty > 0 ? Math.min(u.qty, eff) : null;
        return target != null ? shipped < target : !(shipped > 0);
      });
    }
    return !(Number(r.shipped_packable_qty) > 0);
  };
  const partialTitle = (r: QueueRow) => r.all_direct
    ? 'The ordering app marks this order "partially_shipped" but nothing is recorded here — mark the sent vendor items via "Vendor shipped" on the Direct ship tab'
    : 'The ordering app marks this order "partially_shipped" but nothing is recorded here — open Ship and record the already-shipped box (manual entry, with its quantities)';

  // ---- adopt an upstream shipment: turn the ordering app's per-item
  // shipped facts into a local finalized shipment record (no tracking,
  // carrier 'upstream') so those quantities leave "remaining to pack"
  // and cannot be shipped again ----
  const [adopting, setAdopting] = useState<QueueRow | null>(null);
  const [rawAdoptLines, adoptLinesLoading] = useLoadAction(getPackableItems,
    [], { order_id: adopting?.id ?? 0 }, { enabled: !!adopting });
  const [doAdopt] = useMutateAction(adoptUpstreamShipment);
  const [adoptBusy, setAdoptBusy] = useState(false);
  const [adoptMsg, setAdoptMsg] = useState('');
  type AdoptLine = {
    order_item_id: number; sku_code: string; product_external_id: string | null;
    digital: boolean; direct_ship: boolean; remaining_qty: string;
  };
  const adoptInfo = adopting ? upstreamInfoOf(adopting) : undefined;
  const adoptFull = !!adoptInfo && upstreamShippedLike(adoptInfo.status);
  // upstream facts keep their qty/date cardinality: same-pid entries on
  // ONE date sum their quantities and the adopted qty is clamped to what
  // upstream actually shipped; same-pid entries across DIFFERENT dates
  // (or unusable upstream quantities) are AMBIGUOUS and fail closed —
  // listed, excluded, and pointed at Ship > manual entry instead.
  const adoptComputed = useMemo(() => {
    const empty = { lines: [] as (AdoptLine & { date: string | null; adopt_qty: string; clamped: boolean })[], ambiguous: [] as string[] };
    if (!adopting || !adoptInfo) return empty;
    const out = { lines: [...empty.lines], ambiguous: [...empty.ambiguous] };
    for (const l of rows<AdoptLine>(rawAdoptLines)) {
      if (l.direct_ship || l.digital || !(Number(l.remaining_qty) > 0)) continue;
      const entries = adoptInfo.shipped.filter(x => x.pid === String(l.product_external_id));
      const dates = Array.from(new Set(entries.map(e => e.date)));
      if (dates.length > 1) { out.ambiguous.push(l.sku_code); continue; }
      if (entries.length === 0) {
        // no per-item fact: only order-level shipped/delivered covers it
        if (adoptFull) out.lines.push({ ...l, date: null, adopt_qty: String(l.remaining_qty), clamped: false });
        continue;
      }
      const upQty = entries.reduce((s, e) => s + (Number.isFinite(e.qty) && e.qty > 0 ? e.qty : 0), 0);
      if (!(upQty > 0)) { out.ambiguous.push(l.sku_code); continue; }
      const m = Math.min(Number(l.remaining_qty), upQty);
      if (!(m > 0)) continue;
      out.lines.push({ ...l, date: dates[0], adopt_qty: m.toFixed(2), clamped: m < Number(l.remaining_qty) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adopting, rawAdoptLines, adoptFull, JSON.stringify(adoptInfo?.shipped)]);
  const adoptLines = adoptComputed.lines;
  // undated lines only exist on order-level shipped/delivered adoption;
  // they need an explicit operator confirmation (the order status alone
  // is weaker evidence than a per-item date)
  const undatedCount = adoptLines.filter(l => l.date == null).length;
  const [adoptConfirmed, setAdoptConfirmed] = useState(false);
  useEffect(() => { setAdoptConfirmed(false); }, [adopting?.id]);
  const runAdopt = async () => {
    if (!adopting || groupBuyId == null || adoptLines.length === 0) return;
    if (undatedCount > 0 && !adoptConfirmed) return;
    setAdoptBusy(true); setAdoptMsg('');
    try {
      // confirm-time freshness: re-read THIS upstream order and require
      // the facts the adoption set was built from to still hold — the
      // other admin may have corrected the ordering app since the check
      const fresh = await getB44Order(cfg, String(adopting.external_id || ''));
      const freshStatus = String(fresh.status ?? '');
      const freshShipped = (Array.isArray(fresh.items) ? fresh.items : [])
        .filter(it => it.shipped_date != null && String(it.shipped_date) !== '' && it.product_id != null)
        .map(it => ({ pid: String(it.product_id), date: String(it.shipped_date), qty: Number(it.quantity ?? 0) }));
      const stale = adoptLines.some(l => {
        if (l.date == null) return !upstreamShippedLike(freshStatus);
        const entries = freshShipped.filter(x => x.pid === String(l.product_external_id));
        const dates = Array.from(new Set(entries.map(e => e.date)));
        if (dates.length !== 1 || dates[0] !== l.date) return true;
        const upQty = entries.reduce((s, e) => s + (Number.isFinite(e.qty) && e.qty > 0 ? e.qty : 0), 0);
        return upQty + 1e-9 < Number(l.adopt_qty);
      });
      if (stale) {
        setAdoptMsg('The ordering app changed since the check ran — nothing was recorded. Close, run "Check ordering app" again, and re-open.');
        return;
      }
      // one shipment row PER upstream ship date, each carrying its true
      // shipped_at; undated lines (order-level evidence) become their own
      // row stamped now() with the note saying the date is unknown
      const groups = new Map<string, typeof adoptLines>();
      for (const l of adoptLines) {
        const k = l.date ?? '';
        groups.set(k, [...(groups.get(k) ?? []), l]);
      }
      // the ordering app stores shipped_date as display text ("Aug 28,
      // 2026") — the fn wants YYYY-MM-DD, so normalize here; an
      // unparseable date falls back to '' (recorded now() + "date
      // unknown" note) rather than refusing the whole record
      const isoDate = (s: string): string => {
        const t = Date.parse(s);
        return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-CA') : '';
      };
      let recorded = 0;
      for (const [date, lines] of groups) {
        const note = `Recorded from ordering app (status "${adoptInfo?.status ?? ''}"; ${date
          ? `item shipped date ${date}`
          : 'no per-item ship date — adopted on the order-level status, date unknown'}) — no tracking; adopted via the upstream check.`;
        const res = await doAdopt({
          order_id: adopting.id, group_buy_id: groupBuyId,
          items: JSON.stringify(lines.map(l => ({ order_item_id: l.order_item_id, qty: l.adopt_qty }))),
          shipped_date: date ? isoDate(date) : '', note, actor: userName,
        }) as unknown[] | null;
        if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
          setAdoptMsg(recorded > 0
            ? `${recorded} box${recorded > 1 ? 'es' : ''} recorded, then one refused — the order changed underneath (a draft or box may now cover the rest). Close and re-check.`
            : 'Not recorded — the order changed since this list loaded (a draft or box may now cover these items, or the order was cancelled). Close and re-check.');
          reload();
          return;
        }
        recorded += 1;
      }
      setAdopting(null);
      reload();
    } catch (e: unknown) {
      setAdoptMsg(e instanceof Error ? e.message : 'Failed to record the upstream shipment');
      reload();
    } finally {
      setAdoptBusy(false);
    }
  };

  // a row's place in the session plan: all its orders fit together or none do
  const groupPackability = (g: OrderGroup): 'full' | 'partial' | 'none' => {
    const each = g.members.map(packability);
    return each.every(p => p === 'full') ? 'full' : each.some(p => p !== 'none') ? 'partial' : 'none';
  };
  const displayGroups = useMemo(() => {
    if (!sessionActive || stage !== 'ready') return queueGroups;
    const rank = { full: 0, partial: 1, none: 2 } as const;
    // the session FILTERS, not just sorts: only rows the PLAN fits show
    // by default (partials only when toggled, never 'none'), listed in
    // the same order the allocator walked them
    const byMode = (a: OrderGroup, b: OrderGroup) => sessionSort === 'largest'
      ? groupNeed(b) - groupNeed(a) || a.lead.order_number.localeCompare(b.lead.order_number)
      : a.lead.order_number.localeCompare(b.lead.order_number);
    // rows paid for a faster label stay first within each packability rank
    const fast = (g: OrderGroup) => (g.members.some(m => isExpedited(m.ship_speed)) ? 0 : 1);
    return queueGroups
      .filter(g => { const p = groupPackability(g); return p === 'full' || (showPartials && p === 'partial'); })
      .sort((a, b) => rank[groupPackability(a)] - rank[groupPackability(b)] || fast(a) - fast(b) || byMode(a, b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueGroups, sessionActive, stage, showPartials, sessionSort, allocation]);
  const ordersIn = (gs: OrderGroup[]) => gs.reduce((s, g) => s + g.members.length, 0);
  const sessionHiddenCount = sessionActive && stage === 'ready' ? queue.length - ordersIn(displayGroups) : 0;
  // flagged-only narrows AFTER the session filter; inert without a live
  // snapshot (the toggle resets when the snapshot drops). The text
  // search narrows last: order #, customer, contact, or tracking. Both keep
  // or drop a whole row, so a filter never splits a member's orders.
  const searchQ = search.trim().toLowerCase();
  const matchesSearch = (r: QueueRow) => !searchQ || [r.order_number, r.customer_name, r.contact_name, r.tracking_numbers]
    .some(v => String(v || '').toLowerCase().includes(searchQ));
  const visibleGroups = displayGroups.filter(g =>
    (!(upstreamLive && showFlaggedOnly) || g.members.some(r => upstreamMismatch(r) || partialMismatch(r)))
    && g.members.some(matchesSearch));
  const visibleOrderCount = ordersIn(visibleGroups);
  const groupByLead = new Map(visibleGroups.map(g => [g.lead.id, g] as const));
  // the rows each layout lists: one per member's address (its lead)
  const listedQueue = visibleGroups.map(g => g.lead);
  const groupOf = (r: QueueRow): OrderGroup => groupByLead.get(r.id) ?? { key: `order:${r.id}`, lead: r, members: [r] };
  const isPackage = (r: QueueRow) => groupOf(r).members.length > 1;
  const orderItemsText = (r: QueueRow) => stage === 'direct' ? r.direct_outstanding_summary
    : r.all_direct ? r.direct_items_summary
    : (stage === 'ready' ? (r.remaining_summary || r.items_summary) : r.items_summary);
  // a row of several orders: each product summed across them, as one order
  // shows it (what is left to pack on Ready, what was ordered elsewhere)
  const packageText = (r: QueueRow) => {
    const ms = groupOf(r).members;
    if (stage === 'direct') return packageItemsText(ms);
    const ours = (stage === 'ready'
      ? packageLinesText(ms, m => (m.packable_json || []).map(l => ({ sku: l.sku, qty: l.remaining })))
      : '') || packageLinesText(ms, m => m.items_json);
    // orders whose every line the vendor ships carry none of ours
    return ours || Array.from(new Set(ms.map(m => m.direct_items_summary).filter(Boolean))).join('; ');
  };
  const itemsText = (r: QueueRow) => (isPackage(r) ? packageText(r) : orderItemsText(r));
  const itemsTitle = (r: QueueRow) => isPackage(r)
    ? groupOf(r).members.map(m => `${m.order_number}: ${orderItemsText(m) || '—'}`).join('\n')
    : itemsText(r);
  // counted over the whole loaded stage, not the session-filtered view — a
  // session must not hide the existence of unrecorded-shipped orders.
  // listFulfillmentQueue caps at 1000 rows; at the cap the stage may be
  // truncated, so the banner must not claim clean stage-wide coverage
  const mismatchCount = upstreamLive ? queue.filter(upstreamMismatch).length : 0;
  const partialMismatchCount = upstreamLive ? queue.filter(partialMismatch).length : 0;
  const queueTruncated = queue.length >= 1000;
  // ship-adjacent-but-unrecognized statuses get named in the banner so a
  // vocabulary change upstream degrades visibly, never silently
  const shipAdjacentStatuses = upstreamLive
    ? Array.from(new Set(queue.map(upstreamStatusOf).filter((s): s is string => !!s && upstreamShipAdjacent(s))))
    : [];

  const toggleFilter = (pid: number) => {
    setFilterIds(s => { const n = new Set(s); if (n.has(pid)) n.delete(pid); else n.add(pid); return n; });
  };

  // ---- vendor-shipped dialog: pick WHICH direct lines the vendor shipped
  // (subset allowed) and optionally record the vendor's carrier + tracking.
  // A row of the Direct ship tab may be a member's several orders to one
  // address (1790110800): the dialog lists every outstanding direct line of
  // them all, and each vendor's PACKAGE takes one label stamped on every
  // ticked line it carries, all or nothing (mark_direct_lines_shipped), so
  // one tracking never lands on part of its package. "A tracking number per
  // line" keeps the older way (Ian: each selected direct package gets its
  // own carrier + tracking), and stays the default for one order alone. ----
  const [directing, setDirecting] = useState<OrderGroup | null>(null);
  const directMulti = !!directing && directing.members.length > 1;
  const [rawDirectLines, directLinesLoading] = useLoadAction(getPackableItems, [], {
    order_id: directing?.lead.id ?? 0,
    order_ids: directing && directMulti ? directing.members.map(m => m.id).join(',') : '',
  }, { enabled: !!directing });
  type DirectLine = {
    order_item_id: number; order_id: number; order_number: string; sku_code: string; effective_qty: string;
    direct_ship: boolean; direct_fulfilled_at: string | null; digital: boolean; vendor_code: string | null;
    // where the line's order goes as this dialog read it; the write refuses
    // when it moved since (a ship-to change while the dialog was open)
    ship_to_digest: string; ship_to_name: string | null; ship_to_line1: string | null; ship_to_line2: string | null;
    ship_to_city: string | null; ship_to_state: string | null; ship_to_zip: string | null;
  };
  // NOT digital mirrors the queue's direct-side projection — a misflagged
  // digital+direct line is not vendor shipping work and must never be
  // stamped (the write refuses digital lines server-side too)
  const directLines = useMemo(() =>
    rows<DirectLine>(rawDirectLines)
      .filter(l => l.direct_ship && !l.direct_fulfilled_at && !l.digital)
      .sort((a, b) => (a.vendor_code || '').localeCompare(b.vendor_code || '')
        || a.sku_code.localeCompare(b.sku_code) || a.order_number.localeCompare(b.order_number)),
    [rawDirectLines]);
  const directVendors = useMemo(() => Array.from(new Set(directLines.map(l => l.vendor_code || ''))), [directLines]);
  // the destination as this dialog read it — the read the write is anchored
  // to, shown in full (every order of a package shares it)
  const directDest = directLines.find(l => Number(l.order_id) === Number(directing?.lead.id)) ?? directLines[0];
  const directDestText = directDest
    ? [directDest.ship_to_name, directDest.ship_to_line1, directDest.ship_to_line2,
       `${directDest.ship_to_city || ''}, ${directDest.ship_to_state || ''} ${dbText(directDest.ship_to_zip)}`.trim()]
        .filter(Boolean).join(', ')
    : '';
  // ...against the row the operator clicked: a ship-to changed in between is
  // said, never passed off as the one on the list
  const sameText = (a: unknown, b: unknown) =>
    String(a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const sameZip = (a: unknown, b: unknown) =>
    String(a ?? '').replace(/\D/g, '').replace(/^0+/, '') === String(b ?? '').replace(/\D/g, '').replace(/^0+/, '');
  const directDestMoved = !!directDest && !!directing && !(
    sameText(directDest.ship_to_name, directing.lead.contact_name)
    && sameText(directDest.ship_to_line1, directing.lead.address_line1)
    && sameText(directDest.ship_to_line2, directing.lead.address_line2)
    && sameText(directDest.ship_to_city, directing.lead.city)
    && sameText(directDest.ship_to_state, directing.lead.state_code)
    && sameZip(dbText(directDest.ship_to_zip), directing.lead.postal_code));
  // a package's orders must still go to one name and address
  const directDestSplit = new Set(directLines.map(l => l.ship_to_digest)).size > 1;
  const [directChecked, setDirectChecked] = useState<Set<number>>(new Set());
  // a label per line, or one per vendor package
  const [directPerLine, setDirectPerLine] = useState(true);
  const [dvByLine, setDvByLine] = useState<Record<number, { carrier: string; tracking: string }>>({});
  const [dvByVendor, setDvByVendor] = useState<Record<string, { carrier: string; tracking: string }>>({});
  const [directBusy, setDirectBusy] = useState(false);
  const [directMsg, setDirectMsg] = useState('');
  useEffect(() => {
    // a package of several orders opens as one label per vendor, one order
    // alone as a label per line, as it always has
    setDirectPerLine(!directMulti);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directing?.key]);
  useEffect(() => {
    // fresh dialog: everything checked, fields cleared
    setDirectChecked(new Set(directLines.map(l => Number(l.order_item_id))));
    setDvByLine({}); setDvByVendor({}); setDirectMsg('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directing?.key, JSON.stringify(directLines.map(l => l.order_item_id))]);
  const vendorLabel = (v: string) => v || 'No vendor set';
  const runVendorShipped = async () => {
    if (!directing || directChecked.size === 0) return;
    const chosen = directLines.filter(l => directChecked.has(Number(l.order_item_id)));
    // what gets one label each: every ticked line, or each vendor's ticked lines
    const packages = directPerLine
      ? chosen.map(l => ({
          label: directMulti ? `${l.sku_code} (${l.order_number})` : l.sku_code,
          lines: [l], dv: dvByLine[Number(l.order_item_id)] || NO_LABEL,
        }))
      : directVendors.map(v => ({
          label: `${vendorLabel(v)} package`,
          lines: chosen.filter(l => (l.vendor_code || '') === v), dv: dvByVendor[v] || NO_LABEL,
        })).filter(p => p.lines.length > 0);
    // validate every label BEFORE stamping anything
    for (const p of packages) {
      if (p.dv.tracking.trim() && !p.dv.carrier.trim()) {
        setDirectMsg(`${p.label}: enter the carrier for its tracking number (or clear the tracking).`);
        return;
      }
    }
    setDirectBusy(true); setDirectMsg('');
    // one audited write per package, all or nothing within it; a refusal
    // says exactly which package and what already landed — earlier packages
    // are correct and stay
    const done: string[] = [];
    const landed = () => (done.length > 0 ? `Already marked: ${done.join(', ')}.` : 'Nothing was marked.');
    try {
      for (const p of packages) {
        let res: unknown[] | null;
        try {
          // each line as the operator confirmed it: the write refuses when
          // its quantity or its order's ship-to moved since this dialog read it
          res = await doMarkDirectLines({
            lines: JSON.stringify(p.lines.map(l => ({
              id: Number(l.order_item_id), qty: String(l.effective_qty), ship_to: l.ship_to_digest,
            }))),
            vendor_carrier: p.dv.carrier, vendor_tracking: p.dv.tracking, actor: userName,
          }) as unknown[] | null;
        } catch (e: unknown) {
          setDirectMsg(`${p.label} not marked: ${e instanceof Error ? e.message : 'the write failed'} ${landed()}`);
          reload();
          return;
        }
        if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
          setDirectMsg(`${p.label} not marked: it changed since this list loaded. ${landed()} Close and open it again.`);
          reload();
          return;
        }
        done.push(p.label);
      }
      setDirecting(null);
      reload();
    } finally {
      setDirectBusy(false);
    }
  };

  const markDirect = async (r: QueueRow, fulfilled: boolean) => {
    if (fulfilled) { setDirecting(groupOf(r)); return; }
    setSaving(true); setError('');
    try {
      const res = await doMarkDirect({
        order_id: r.id, item_id: '', expected_ids: '', expected_qty: '',
        fulfilled, vendor_carrier: '', vendor_tracking: '', actor: userName,
      }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setError(`${r.order_number}'s direct lines changed since this list loaded — list refreshed, please check and try again.`);
      }
      reload();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to update direct-ship state');
    } finally {
      setSaving(false);
    }
  };

  // an order the member paid to send faster (1790107100): solid, first, on
  // every tab that ships from here (the Direct ship tab is the vendor's
  // shipping, which the upgrade does not cover)
  const fastToShip = (r: QueueRow) => isExpedited(r.ship_speed) && stage !== 'direct'
    && !['shipped', 'delivered', 'reshipped'].includes(r.shipment_state || '');
  // counted over the whole loaded stage: a search or session must not hide one
  const fastCount = queue.filter(fastToShip).length;
  // a row of several orders is red, or held, when any of them is: the box
  // ships at the fastest speed any of them paid for (1790109100)
  const rowFast = (r: QueueRow) => groupOf(r).members.some(fastToShip);
  const rowHeld = (r: QueueRow) => groupOf(r).members.some(m => m.hold_shipping);
  const rowBadges = (r: QueueRow) => (
    <span className="inline-flex flex-wrap gap-1 align-middle">
      {isExpedited(r.ship_speed) && stage !== 'direct' && (
        <span className="inline-flex items-center gap-1 rounded bg-rose-600 text-white text-[10px] font-bold px-1.5 py-0.5 uppercase tracking-wide"
          title={`The member paid $${Number(r.expedite_fee_usd || 0).toFixed(2)} for ${shipSpeedLabel(r.ship_speed)}. Buy that UPS service for every box of this order.`}>
          <Zap className="w-3 h-3" />{shipSpeedLabel(r.ship_speed)}
        </span>
      )}
      {r.ships_alone && stage !== 'direct' && (
        <span className="rounded bg-violet-400/10 text-violet-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase"
          title="The member chose at checkout to ship this order on its own and paid its own shipping. It never shares a box with their other orders to this address.">
          ships on its own
        </span>
      )}
      {r.shipment_state === 'partial' && <span className="rounded bg-blue-400/10 text-blue-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">partial</span>}
      {r.has_draft && !r.draft_needs_recovery && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="An unfinished shipment draft exists — open Ship to continue or delete it">draft</span>}
      {r.draft_needs_recovery && <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="A draft's Shippo purchase was dispatched but never saved — it may hold a PAID label. Open Ship to recover.">needs recovery</span>}
      {r.push_outstanding && <span className="inline-flex items-center gap-1 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="A shipped box has not been pushed to the ordering app — open Ship and use Push upstream"><Led className="w-1.5 h-1.5" />not pushed</span>}
      {Number(r.pending_payment_count) > 0 && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="Verified money already covers this order, so it can ship — but a payment hash on it is still pending. Open the order and Verify or Reject it; if it verifies, the order reads over.">{Number(r.pending_payment_count) === 1 ? 'pending hash' : `${r.pending_payment_count} pending hashes`}</span>}
      {r.upstream_reset_outstanding && <span className="inline-flex items-center gap-1 rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title="A box on this order was cancelled (recorded shipped by mistake) and the ordering app may still show it shipped — open Ship and use Reset ordering app"><Led className="w-1.5 h-1.5" />ordering app not reset</span>}
      {upstreamMismatch(r) && <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title={mismatchTitle(r)}>shipped upstream</span>}
      {partialMismatch(r) && <span className="rounded bg-orange-400/10 text-orange-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase" title={partialTitle(r)}>partial upstream</span>}
      {sessionActive && stage === 'ready' && packability(r) === 'full' && <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">packable</span>}
      {sessionActive && stage === 'ready' && packability(r) === 'partial' && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">part-packable</span>}
    </span>
  );
  // a row that carries several orders: the badge, then every other order
  // with its own flags, so a pending hash or a faster label still names its
  // order. Off the Direct ship tab each order also opens its own Ship dialog
  // (its earlier boxes, its own Undo direct)
  const packageOrders = (r: QueueRow) => {
    if (!isPackage(r)) return null;
    const g = groupOf(r);
    const list = g.members.map(m => m.order_number).join(', ');
    return (
      <>
        <span className="rounded bg-sky-400/10 text-sky-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap"
          title={stage === 'direct'
            ? `Same member, name and address: ${list}. Each vendor sends its lines of all of them as one package; Vendor shipped records it on every order.`
            : stage === 'ready'
              ? `Same member, name and address: ${list}. Ship packs them in one box under one label (untick any to ship it alone).`
              : `Same member, name and address: ${list}.`}>
          {g.members.length} orders combined
        </span>
        {g.members.slice(1).map(m => (
          <div key={m.id} className="text-[11px] font-normal text-muted-foreground whitespace-normal">
            {'+ '}
            {stage === 'direct' ? m.order_number : (
              <button type="button" className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                title={`Open ${m.order_number}'s own Ship dialog`} onClick={() => setShipping(m)}>
                {m.order_number}
              </button>
            )}
            {' '}{rowBadges(m)}
            {(upstreamMismatch(m) || partialMismatch(m)) && !m.all_direct && (
              <button type="button" className="ml-1 underline decoration-dotted underline-offset-2 text-rose-300 hover:text-rose-200"
                title={`Record the ordering app's shipped items as a local shipment of ${m.order_number}`}
                onClick={() => { setAdoptMsg(''); setAdopting(m); }}>
                record here
              </button>
            )}
            {stage !== 'direct' && m.direct_items_summary && !m.direct_outstanding && (
              <button type="button" className="ml-1 underline decoration-dotted underline-offset-2 hover:text-foreground disabled:opacity-50"
                disabled={saving} title={`Put ${m.order_number}'s vendor-shipped items back in the Direct ship tab`}
                onClick={() => markDirect(m, false)}>
                undo direct
              </button>
            )}
          </div>
        ))}
      </>
    );
  };
  // one delivery badge per distinct state: orders that share a box read alike
  const deliveryKey = (m: QueueRow) => [m.finalized_count, m.delivered_count, m.returned_count, m.attention_count,
    m.attention_substatus, m.out_for_delivery_count, m.moving_count, m.next_eta, m.last_delivered_at].join('|');
  const packageDelivered = (r: QueueRow) => {
    const seen = new Set<string>();
    return groupOf(r).members.filter(m => { const k = deliveryKey(m); if (seen.has(k)) return false; seen.add(k); return true; })
      .map(m => <React.Fragment key={m.id}>{deliveredBadge(m)}</React.Fragment>);
  };
  // the row's "+ direct" / "direct ✓" mark, over every order of it
  const directMark = (r: QueueRow) => {
    const ms = groupOf(r).members.filter(m => !m.all_direct && m.direct_items_summary);
    if (ms.length === 0) return null;
    const outstanding = ms.some(m => m.direct_outstanding);
    return (
      <span
        className={`rounded text-[10px] font-semibold px-1.5 py-0.5 uppercase whitespace-nowrap ${outstanding ? 'bg-violet-400/10 text-violet-300' : 'bg-emerald-400/10 text-emerald-300'}`}
        title={ms.map(m => `${ms.length > 1 ? `${m.order_number} — ` : ''}${m.direct_outstanding ? 'Vendor still owes' : 'Vendor shipped'}: ${m.direct_items_summary}`).join('\n')}
      >
        {outstanding ? '+ direct' : 'direct ✓'}
      </span>
    );
  };
  // what a package row shows once for all its orders: each distinct value
  const packageValues = (r: QueueRow, f: (m: QueueRow) => string) =>
    Array.from(new Set(groupOf(r).members.map(f)));
  const packageNotes = (r: QueueRow) => packageValues(r, m => m.customer_note || '').filter(Boolean);
  const packageTracking = (r: QueueRow) => packageValues(r, m => m.tracking_numbers || '').filter(Boolean).join(', ');

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <Truck className="h-6 w-6 text-cyan-300" /> Fulfillment
          {testMode && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1.5 py-0.5 uppercase">Shippo test mode</span>}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          "Ready" = payment matched, not held, and something REMAINS to pack — partially shipped orders stay here until their last box.
        </p>
      </div>

      <Tabs value={stage} onValueChange={setStage}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="ready">Ready to pack</TabsTrigger>
          <TabsTrigger value="direct">Direct ship</TabsTrigger>
          <TabsTrigger value="packed">Packed</TabsTrigger>
          <TabsTrigger value="shipped">Shipped</TabsTrigger>
          <TabsTrigger value="held">On hold</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {/* toolbar: search + product filter (searchable multi-select) + session toggle */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="relative">
          <Input placeholder="Search order #, customer, tracking…" value={search}
            onChange={e => setSearch(e.target.value)} className="h-8 w-64 pr-7 text-sm" />
          {search && (
            <button className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-60 hover:opacity-100"
              title="Clear search" onClick={() => setSearch('')}>
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
        <Popover open={filterOpen} onOpenChange={setFilterOpen}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" className="h-8">
              <Filter className="w-3.5 h-3.5 mr-1.5" />
              Filter products{filterIds.size > 0 ? ` (${filterIds.size})` : ''}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="p-0 w-72" align="start">
            <Command>
              <CommandInput placeholder="Search products…" />
              <CommandList>
                <CommandEmpty>No product matches.</CommandEmpty>
                {products.map(p => (
                  <CommandItem key={p.id} value={p.sku_code} onSelect={() => toggleFilter(p.id)}>
                    <Check className={`w-3.5 h-3.5 mr-2 ${filterIds.has(p.id) ? 'opacity-100' : 'opacity-0'}`} />
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${productChipClass(p.id)}`}>{p.sku_code}</span>
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {filterIds.size > 0 && (
          <>
            <span className="inline-flex flex-col gap-0.5">
              <span className="inline-flex rounded-md border overflow-hidden text-xs h-8">
                <button className={`px-2.5 ${filterMode === 'contains' ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'}`}
                  onClick={() => setFilterMode('contains')}>contains</button>
                <button className={`px-2.5 border-l ${filterMode === 'only' ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground'}`}
                  onClick={() => setFilterMode('only')}>only</button>
              </span>
              {/* the mode semantics were hover-only (title=) — invisible on
                  touch (mobile audit #5); a visible one-liner replaces them */}
              <span className="text-[10px] text-muted-foreground">
                {filterMode === 'contains' ? 'any selected product remains' : 'ONLY selected products remain'}
              </span>
            </span>
            {products.filter(p => filterIds.has(p.id)).map(p => (
              <button key={p.id}
                className={`rounded text-[11px] font-semibold pl-1.5 pr-1 py-0.5 inline-flex items-center gap-1 ${productChipClass(p.id)}`}
                title="Remove from filter"
                onClick={() => toggleFilter(p.id)}>
                {p.sku_code}
                <X className="w-3 h-3 opacity-60" />
              </button>
            ))}
            <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => setFilterIds(new Set())}>Clear</Button>
          </>
        )}
        {stage === 'shipped' && pushAllCandidates.length > 0 && (
          <Button size="sm" variant="outline" className="h-8" disabled={pushAllBusy}
            title="Push every shipped order still marked 'not pushed' to the ordering app — same verified push as the modal's Push upstream, one order at a time"
            onClick={pushAll}>
            {pushAllBusy ? 'Pushing…' : `Push all (${pushAllCandidates.length})`}
          </Button>
        )}
        {stage === 'shipped' && (
          deliveryBusy ? (
            <Button size="sm" variant="outline" className="h-8"
              title="Stop after the current box — everything checked so far stays saved"
              onClick={() => { deliveryCancel.current = true; }}>
              Stop
            </Button>
          ) : (
            <Button size="sm" variant="outline" className="h-8"
              title="Ask Shippo for the tracking status of every finalized box the carrier hasn't called delivered yet — already-delivered boxes are never re-checked"
              onClick={refreshDeliveries}>
              Check deliveries
            </Button>
          )
        )}
        <Button size="sm" variant="outline" className="h-8 ml-auto" disabled={!canCheck || checking}
          title={canCheck
            ? 'Pull every order\'s status from the ordering app and flag orders marked shipped there with no shipment recorded here'
            : 'Needs the ordering-app token in Settings and a campaign linked to the ordering app'}
          onClick={checkUpstream}>
          {checking ? 'Checking…' : 'Check ordering app'}
        </Button>
        <Button size="sm" variant={sessionActive ? 'default' : 'outline'} className="h-8" onClick={() => setSessionOpen(o => !o)}>
          Shipment session{poolEntries.length > 0 ? ` · ${poolEntries.length} product${poolEntries.length > 1 ? 's' : ''}` : ''}
        </Button>
      </div>
      {pushAllMsg && stage === 'shipped' && <p className="text-xs text-amber-200">{pushAllMsg}</p>}
      {/* while a run is live the progress line follows the operator to any
          tab (the loop keeps going regardless); at rest it stays with the
          Shipped tab it belongs to */}
      {deliveryMsg && (stage === 'shipped' || deliveryBusy) && (
        <p aria-live="polite" className={`text-xs ${deliveryFailed ? 'text-amber-200' : 'text-muted-foreground'}`}>{deliveryMsg}</p>
      )}

      {/* per-product totals: the tab's whole workload (ready) or output
          (shipped) at a glance — scoped by the product filter, NOT by the
          search box (find-an-order, not scope-of-work) */}
      {(stage === 'ready' || stage === 'shipped') && queueLoading && (
        // shape-matched placeholder: collapsing during load would shove the
        // list down twice per tab switch — and the stale queue would compute
        // WRONG totals for the incoming stage (ready rows have no shipped_json)
        <Card>
          <CardContent className="py-2.5 px-3 sm:px-4">
            <div className="h-6 w-64 max-w-full rounded bg-muted/40 animate-pulse" />
          </CardContent>
        </Card>
      )}
      {(stage === 'ready' || stage === 'shipped') && !queueLoading && productTotals.length > 0 && (
        <Card>
          <CardContent className="py-1.5 px-3 sm:px-4">
            {/* always-visible summary line doubles as the expand control —
                the per-product breakdown is opt-in, never forced scroll */}
            <button type="button" className="w-full min-h-10 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-left rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-expanded={totalsOpen} aria-controls="fulfill-totals-grid" onClick={() => setTotalsOpen(!totalsOpen)}>
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">
                {stage === 'ready' ? 'To pack' : 'Shipped'} · {queueTruncated ? '1000+' : queue.length} order{queue.length === 1 ? '' : 's'}
                {stage === 'shipped' && <span> · our boxes only</span>}
                {filterIds.size > 0 && stage === 'ready' && <span className="text-cyan-300"> · filtered</span>}
                {/* the filter keys on REMAINING work, so filtered shipped
                    numbers — the collapsed total included — are partial; the
                    caveat cannot hide behind the expander */}
                {filterIds.size > 0 && stage === 'shipped' && <span className="text-amber-300"> · filtered — partial</span>}
              </span>
              <span className="font-mono text-sm font-semibold whitespace-nowrap">
                {fmtNum(productTotalUnits)} unit{productTotalUnits === 1 ? '' : 's'}
              </span>
              {(visibleOrderCount !== queue.length || listedQueue.length !== queue.length) && (
                <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                  {visibleOrderCount === queue.length ? 'all' : visibleOrderCount} shown below
                  {listedQueue.length !== visibleOrderCount && ` in ${listedQueue.length} row${listedQueue.length === 1 ? '' : 's'}`}
                </span>
              )}
              <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">
                {productTotals.length} product{productTotals.length === 1 ? '' : 's'}
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${totalsOpen ? 'rotate-180' : ''}`} />
              </span>
            </button>
            {totalsOpen && filterIds.size > 0 && stage === 'shipped' && (
              // the product filter keys on REMAINING work, so on this tab it
              // drops every fully-shipped order — these are NOT full shipped
              // totals for the selected products
              <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-300 pb-1.5">
                filtered by remaining work — not full shipped totals
              </p>
            )}
            {totalsOpen && (
              // aligned picking-list grid, not free wrap: chip left, count
              // right in a shared mono column per cell. ONE column on the
              // narrowest screens — 2-col at 375px truncated long SKUs
              // ("CJC-1295 (no dac)/Ipamorelin 20mg") with only a hover
              // title as recovery, which doesn't exist on touch
              <div id="fulfill-totals-grid" className="grid grid-cols-1 min-[480px]:grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-5 gap-y-1.5 pb-1.5 pt-0.5">
                {productTotals.map(t => (
                  <span key={t.pid} className="flex items-center justify-between gap-2 min-w-0">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold truncate ${productChipClass(t.pid)}`} title={t.sku}>{t.sku}</span>
                    <span className="font-mono text-sm font-semibold shrink-0">{fmtNum(t.qty)}</span>
                  </span>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* shipment session: only the products you SAY you have, as a tidy list */}
      {sessionOpen && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex flex-wrap items-center gap-2">
              <span>Shipment session</span>
              {sessionActive && (
                <span className="text-xs font-normal text-muted-foreground">
                  {poolEntries.length} product{poolEntries.length > 1 ? 's' : ''} · {fmtNum(poolUnitsLeft)} units in the pool
                  {stage === 'ready' && <> · <span className="font-medium text-foreground">fits {allocation.allocated.size} order{allocation.allocated.size === 1 ? '' : 's'}</span> ({fmtNum(sessionLeftoverUnits)} units left over)</>}
                  {' '}— counts down as you ship
                </span>
              )}
              <span className="ml-auto flex gap-1">
                {sessionActive && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setPool({}); setShowPartials(false); }}>Reset</Button>}
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setSessionOpen(false)}>Hide</Button>
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select value={sAddProduct} onValueChange={setSAddProduct}>
                <SelectTrigger className="h-8 w-64"><SelectValue placeholder="Add a product you have on hand…" /></SelectTrigger>
                <SelectContent>
                  {products.filter(p => !(p.id in pool)).map(p => (
                    <SelectItem key={p.id} value={String(p.id)}>{p.sku_code}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input placeholder="Qty" value={sAddQty} onChange={e => setSAddQty(e.target.value)} className="h-8 w-20"
                onKeyDown={e => { if (e.key === 'Enter') addToPool(); }} />
              <Button size="sm" className="h-8" disabled={!sAddProduct || !(Number(sAddQty) > 0)} onClick={addToPool}>Add</Button>
            </div>
            {poolEntries.length > 0 && (
              <div className="border rounded-lg divide-y max-w-md">
                {poolEntries.map(([pid, qty]) => {
                  const p = products.find(x => x.id === Number(pid));
                  return (
                    <div key={pid} className="flex items-center gap-2 px-2 py-1.5">
                      <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${productChipClass(Number(pid))}`}>{p?.sku_code || pid}</span>
                      <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                        left:
                        <Input value={qty} onChange={e => setPool(m => ({ ...m, [Number(pid)]: e.target.value }))} className="h-7 w-20 text-xs text-right" />
                        <button className="p-2 -m-1 opacity-60 hover:opacity-100" title="Remove from pool"
                          onClick={() => setPool(m => { const n = { ...m }; delete n[Number(pid)]; return n; })}>
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                Fit orders:
                <Button size="sm" variant={sessionSort === 'largest' ? 'default' : 'outline'} className="h-6 px-2 text-[11px]" onClick={() => pickSessionSort('largest')}>Largest first</Button>
                <Button size="sm" variant={sessionSort === 'oldest' ? 'default' : 'outline'} className="h-6 px-2 text-[11px]" onClick={() => pickSessionSort('oldest')}>Oldest first</Button>
              </span>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={showPartials} onChange={e => setShowPartials(e.target.checked)} />
                Show partially packable
              </label>
              {sessionHiddenCount > 0 && (
                <span className="text-xs text-muted-foreground">{sessionHiddenCount} order{sessionHiddenCount > 1 ? 's' : ''} hidden by the session</span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              "Ready" lists a PACKING PLAN: orders are fitted {sessionSort === 'largest' ? 'largest-first' : 'oldest-first'}, each listed order's full need is reserved from the pool, and an order shows only if it still fits after the ones above it — so everything listed can be packed <span className="font-medium">together</span>, until the stock runs out. <span className="rounded bg-emerald-400/10 text-emerald-300 text-[10px] font-semibold px-1 py-0.5 uppercase">packable</span> = fits this plan{showPartials && <>; <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1 py-0.5 uppercase">part-packable</span> = the leftover stock could start a partial box</>}.
            </p>
          </CardContent>
        </Card>
      )}

      {error && <p className="text-sm text-rose-400">{error}</p>}
      {checkError && <p className="text-sm text-rose-400">{checkError}</p>}

      {/* what the ordering-app shipments pass recorded or could not settle
          for THIS campaign — shown only for a campaign the ordering app
          runs (the provider never starts a run for any other) */}
      {groupBuyId != null && groupBuy?.external_id && !groupBuy?.storefront_code && (
        <AutoAdoptCard
          state={autoAdopt.state.groupBuyId === groupBuyId ? autoAdopt.state : { running: false, groupBuyId, trigger: null, summary: null, error: null }}
          onRun={runAutoAdoptNow} canRun={canCheck} />
      )}

      {/* upstream check result — persists until cleared or re-pulled so the
          rose "shipped upstream" badges have a visible legend */}
      {upstreamLive && (
        <div className={`rounded-lg border px-3 py-1.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1 ${mismatchCount > 0 ? 'border-rose-400/40 bg-rose-400/10' : (partialMismatchCount > 0 || queueTruncated) ? 'border-amber-400/40 bg-amber-400/5' : 'border-emerald-400/30 bg-emerald-400/10'}`}>
          <span className={`font-medium ${mismatchCount > 0 ? 'text-rose-300' : (partialMismatchCount > 0 || queueTruncated) ? 'text-amber-200' : 'text-emerald-300'}`}>
            Ordering app checked at {upstreamLive.at} ({fmtNum(upstreamLive.total)} orders) — {mismatchCount === 0
              ? `no order in this ${filterIds.size > 0 ? 'filtered view' : 'stage'} is marked shipped there without being recorded here.`
              : `${mismatchCount} order${mismatchCount > 1 ? 's' : ''} in this ${filterIds.size > 0 ? 'filtered view' : 'stage'} marked shipped there without being recorded here.`}
          </span>
          {partialMismatchCount > 0 && (
            <span className="text-orange-300">{partialMismatchCount} order{partialMismatchCount > 1 ? 's' : ''} partially shipped there with nothing recorded here — see the <span className="rounded bg-orange-400/10 text-orange-300 text-[10px] font-semibold px-1 py-0.5 uppercase">partial upstream</span> badge.</span>
          )}
          {queueTruncated && (
            <span className="text-amber-200">Only the first 1000 loaded orders were checked — this stage may hold more; narrow by stage or product filter to cover the rest.</span>
          )}
          {shipAdjacentStatuses.length > 0 && (
            <span className="text-amber-200">Unrecognized shipping-related upstream status{shipAdjacentStatuses.length > 1 ? 'es' : ''} not flagged: {shipAdjacentStatuses.map(s => `"${s}"`).join(', ')} — only "shipped"/"delivered" are recognized; review these by eye.</span>
          )}
          {mismatchCount > 0 && (
            <span className="text-rose-300">Look for the <span className="rounded bg-rose-400/10 text-rose-300 text-[10px] font-semibold px-1 py-0.5 uppercase">shipped upstream</span> badge — its tooltip names the recording flow (Ship, or Vendor shipped for direct orders).</span>
          )}
          {filterIds.size > 0 && (
            <span className="text-amber-200">The product filter is narrowing this check — orders outside it are not counted. <button className="underline" onClick={() => setFilterIds(new Set())}>Clear filter</button> for full-stage coverage.</span>
          )}
          <span className="text-muted-foreground">Switch to the All tab for coverage across every stage.</span>
          <span className="ml-auto flex gap-1">
            {(mismatchCount > 0 || partialMismatchCount > 0) && (
              <Button size="sm" variant={showFlaggedOnly ? 'default' : 'outline'} className="h-6 px-2 text-xs"
                onClick={() => setShowFlaggedOnly(v => !v)}>
                {showFlaggedOnly ? 'Show all orders' : 'Show flagged only'}
              </Button>
            )}
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={checking} onClick={checkUpstream}>Refresh</Button>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setUpstream(null); setShowFlaggedOnly(false); }}>Clear</Button>
          </span>
        </div>
      )}

      {/* persistent whenever the session is filtering rows out — the
          collapsible card is not the only place this is visible, so a
          hidden card can never silently shrink the Ready queue */}
      {sessionActive && stage === 'ready' && sessionHiddenCount > 0 && (
        <div className="rounded-lg border border-violet-400/40 bg-cyan-400/10 px-3 py-1.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-violet-300">
            Shipment session is filtering "Ready" — {sessionHiddenCount} order{sessionHiddenCount > 1 ? 's' : ''} hidden.
          </span>
          <label className="flex items-center gap-1.5 cursor-pointer text-violet-300">
            <input type="checkbox" checked={showPartials} onChange={e => setShowPartials(e.target.checked)} />
            Show partially packable
          </label>
          {!sessionOpen && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setSessionOpen(true)}>Open session</Button>
          )}
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setPool({}); setShowPartials(false); }}>End session</Button>
        </div>
      )}

      {fastCount > 0 && (
        <div role="alert" className="rounded-lg border-2 border-rose-500 bg-rose-500/15 px-3 py-2 text-sm flex items-start gap-2">
          <Zap className="w-4 h-4 mt-0.5 shrink-0 text-rose-300" />
          <span>
            <span className="font-semibold text-rose-200">
              {fastCount === 1 ? '1 order here was' : `${fastCount} orders here were`} paid for faster shipping.
            </span>{' '}
            They are listed first and marked in red. Buy the UPS service named on each one, for every box of the order.
          </span>
        </div>
      )}

      {/* mobile: cards (same data, packing-first) */}
      <div className="md:hidden space-y-2">
        {listedQueue.map(r => (
          <div key={r.id} className={`rounded-lg p-3 space-y-1.5 ${rowFast(r) ? 'border-2 border-rose-500 bg-rose-500/10' : 'border'}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">{r.order_number} {rowHeld(r) && <PauseCircle className="inline w-3.5 h-3.5 text-amber-300" />}</p>
                {packageOrders(r)}
                <p className="text-sm truncate">{r.customer_name}</p>
              </div>
              <span className="flex gap-1 shrink-0">
                {stage === 'direct' ? (
                  <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => markDirect(r, true)}>Vendor shipped</Button>
                ) : (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setShipping(r)}>Ship</Button>
                )}
                {(upstreamMismatch(r) || partialMismatch(r)) && !r.all_direct && (
                  <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-300" title="Record the ordering app's shipped items as a local shipment"
                    onClick={() => { setAdoptMsg(''); setAdopting(r); }}>Record here</Button>
                )}
                {stage !== 'direct' && r.direct_items_summary && !r.direct_outstanding && (
                  <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={saving}
                    title="Put the vendor-shipped items back in the Direct ship tab"
                    onClick={() => markDirect(r, false)}>
                    Undo direct
                  </Button>
                )}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {r.address_line1}{r.address_line2 ? `, ${r.address_line2}` : ''} · {r.city}, {r.state_code} {r.postal_code}
            </p>
            <p className="text-xs" title={itemsTitle(r)}>{itemsText(r)}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {isPackage(r) ? (
                <>
                  {packageValues(r, m => m.recon_status || 'awaiting').map(v => <StatusPill key={`r-${v}`} value={v} />)}
                  {packageValues(r, m => m.shipment_state || 'pending').map(v => <StatusPill key={`s-${v}`} value={v} />)}
                  {packageDelivered(r)}
                </>
              ) : (
                <>
                  <StatusPill value={r.recon_status || 'awaiting'} />
                  <StatusPill value={r.shipment_state || 'pending'} />
                  {deliveredBadge(r)}
                </>
              )}
              {rowBadges(r)}
            </div>
            {(isPackage(r) ? packageTracking(r) : r.tracking_numbers) && (
              <p className="text-[11px] font-mono text-muted-foreground break-all">{trackingLinks(isPackage(r) ? packageTracking(r) : r.tracking_numbers)}</p>
            )}
          </div>
        ))}
        {/* loading must never wear the empty state's clothes — "Nothing in
            this stage" while the queue is still fetching reads as truth */}
        {queueLoading && listedQueue.length === 0 && (
          <div className="px-3 py-4 space-y-2">
            <Skeleton className="h-5 w-full" /><Skeleton className="h-5 w-3/4" /><Skeleton className="h-5 w-5/6" />
          </div>
        )}
        {!queueLoading && listedQueue.length === 0 && (
          <p className="text-center text-muted-foreground py-6 text-sm">{searchQ ? `No order in this stage matches “${search.trim()}” — try the All tab, or clear the search.` : showFlaggedOnly && upstreamLive ? 'No flagged orders in this stage — "Show all orders" in the banner restores the full list.' : `Nothing in this stage${filterIds.size > 0 ? ' matching the product filter' : ''}.`}</p>
        )}
      </div>

      <div className="hidden md:block border rounded-lg overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Order #</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Ship to</TableHead>
              <TableHead>{stage === 'ready' ? 'Remaining to pack' : 'Items'}</TableHead>
              <TableHead>Recon</TableHead>
              <TableHead>Shipment</TableHead>
              <TableHead>Tracking</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {listedQueue.map(r => (
              <TableRow key={r.id} className={rowFast(r) ? 'bg-rose-500/10 hover:bg-rose-500/15 shadow-[inset_4px_0_0_0_rgb(244_63_94)]' : undefined}>
                <TableCell className="font-medium whitespace-nowrap">
                  {r.order_number}
                  {rowHeld(r) && <PauseCircle className="inline w-3.5 h-3.5 ml-1 text-amber-300" />}
                  <div>{rowBadges(r)}</div>
                  {packageOrders(r)}
                </TableCell>
                <TableCell>
                  {r.customer_name}
                  {(isPackage(r) ? packageNotes(r) : r.customer_note ? [r.customer_note] : []).map(n => (
                    <div key={n} className="text-xs text-amber-300 max-w-[200px] truncate" title={n}>“{n}”</div>
                  ))}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground max-w-[200px]">
                  {r.address_line1}{r.address_line2 ? `, ${r.address_line2}` : ''}<br />
                  {r.city}, {r.state_code} {r.postal_code}
                </TableCell>
                <TableCell className="text-xs max-w-[220px]">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className={isPackage(r) ? 'whitespace-normal' : 'truncate'} title={itemsTitle(r)}>
                      {itemsText(r)}
                    </span>
                    {stage !== 'direct' && directMark(r)}
                  </span>
                </TableCell>
                <TableCell>
                  {isPackage(r)
                    ? <span className="flex flex-wrap gap-1">{packageValues(r, m => m.recon_status || 'awaiting').map(v => <StatusPill key={v} value={v} />)}</span>
                    : <StatusPill value={r.recon_status || 'awaiting'} />}
                </TableCell>
                <TableCell>
                  {isPackage(r) ? (
                    <span className="flex flex-wrap items-center gap-1">
                      {packageValues(r, m => m.shipment_state || 'pending').map(v => <StatusPill key={v} value={v} />)}
                      {packageDelivered(r)}
                    </span>
                  ) : (
                    <>
                      <span className="flex flex-wrap items-center gap-1">
                        <StatusPill value={r.shipment_state || 'pending'} />
                        {deliveredBadge(r)}
                      </span>
                      {Number(r.shipment_count) > 1 && <span className="block text-[10px] text-muted-foreground">{r.shipment_count} boxes</span>}
                    </>
                  )}
                </TableCell>
                {/* wraps instead of truncating now that the content is
                    interactive — a truncated second box's link would be
                    invisible AND unclickable */}
                <TableCell className="text-xs font-mono max-w-[180px] break-all">
                  {(isPackage(r) ? packageTracking(r) : r.tracking_numbers)
                    ? trackingLinks(isPackage(r) ? packageTracking(r) : r.tracking_numbers)
                    : '—'}
                </TableCell>
                <TableCell>
                  <span className="flex gap-1">
                    {stage === 'direct' ? (
                      <Button size="sm" className="h-7 text-xs" disabled={saving} onClick={() => markDirect(r, true)}>
                        Vendor shipped
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setShipping(r)}>
                        Ship
                      </Button>
                    )}
                    {(upstreamMismatch(r) || partialMismatch(r)) && !r.all_direct && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-300" title="Record the ordering app's shipped items as a local shipment"
                        onClick={() => { setAdoptMsg(''); setAdopting(r); }}>Record here</Button>
                    )}
                    {stage !== 'direct' && r.direct_items_summary && !r.direct_outstanding && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={saving}
                        title="Put the vendor-shipped items back in the Direct ship tab"
                        onClick={() => markDirect(r, false)}>
                        Undo direct
                      </Button>
                    )}
                  </span>
                </TableCell>
              </TableRow>
            ))}
            {listedQueue.length === 0 && (
              queueLoading ? (
                <TableRow><TableCell colSpan={8} className="py-4">
                  <Skeleton className="h-5 w-full mb-2" /><Skeleton className="h-5 w-3/4 mb-2" /><Skeleton className="h-5 w-5/6" />
                </TableCell></TableRow>
              ) : (
                <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-6">{searchQ ? `No order in this stage matches “${search.trim()}” — try the All tab, or clear the search.` : showFlaggedOnly && upstreamLive ? 'No flagged orders in this stage — "Show all orders" in the banner restores the full list.' : `Nothing in this stage${filterIds.size > 0 ? ' matching the product filter (filters match REMAINING work to pack)' : ''}.`}</TableCell></TableRow>
              )
            )}
          </TableBody>
        </Table>
      </div>

      {/* vendor-shipped dialog: choose which direct lines the vendor
          shipped + optionally record the vendor's tracking on them. A row
          of several orders (1790110800) lists all their lines, one package
          per vendor */}
      <Dialog open={!!directing} onOpenChange={o => { if (!o) setDirecting(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Vendor shipped — {directMulti ? `${directing?.lead.customer_name}, ${directing?.members.length} orders` : directing?.lead.order_number}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {directDest && directing && (
              <p className="text-xs">
                {directMulti ? 'One shipment to ' : 'Ships to '}
                <span className="font-medium">{directDestText}</span>
                {directMulti && <>: {directing.members.map(m => m.order_number).join(', ')}</>}.
              </p>
            )}
            {directDestMoved && !directDestSplit && (
              <p className="text-xs text-amber-300">
                The ship-to changed since the list loaded: the address above is where the order goes now. Check it against the vendor's label.
              </p>
            )}
            {directDestSplit && (
              <p className="text-xs text-rose-400">
                These orders no longer go to one name and address. Close this and open the Direct ship tab again.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Tick the lines the vendor shipped — unticked lines stay in the Direct ship tab.{' '}
              {directPerLine
                ? 'Each ticked line takes its OWN carrier + tracking (optional), recorded on that line.'
                : 'Each vendor\'s package takes one carrier + tracking (optional), recorded on every ticked line in it.'}
            </p>
            {directLinesLoading && <p className="text-xs text-muted-foreground">Loading lines…</p>}
            {!directLinesLoading && directLines.length === 0 && (
              <p className="text-xs text-amber-300">No outstanding direct lines — they may have been marked in another session.</p>
            )}
            {directLines.length > 0 && (
              <div className="border rounded-lg divide-y">
                {directVendors.map(v => {
                  const vLines = directLines.filter(l => (l.vendor_code || '') === v);
                  const pkg = dvByVendor[v] || NO_LABEL;
                  const setPkg = (patch: Partial<typeof NO_LABEL>) =>
                    setDvByVendor(m => ({ ...m, [v]: { ...(m[v] || NO_LABEL), ...patch } }));
                  return (
                    <div key={v || '_none'} className="px-2 py-1.5 space-y-1.5">
                      {(directVendors.length > 1 || !directPerLine) && (
                        <p className="text-xs font-semibold">
                          {vendorLabel(v)}{!directPerLine && <span className="font-normal text-muted-foreground"> · one package</span>}
                        </p>
                      )}
                      {!directPerLine && (
                        <div className="grid gap-1.5 grid-cols-[7rem_1fr]">
                          <Field label="Carrier">
                            <Input value={pkg.carrier} onChange={e => setPkg({ carrier: e.target.value })} className="h-7 text-xs" />
                          </Field>
                          <Field label="Tracking number · optional">
                            <Input value={pkg.tracking} onChange={e => setPkg({ tracking: e.target.value })} className="h-7 text-xs font-mono" />
                          </Field>
                        </div>
                      )}
                      {vLines.map(l => {
                        const id = Number(l.order_item_id);
                        const dv = dvByLine[id] || NO_LABEL;
                        const checked = directChecked.has(id);
                        return (
                          <div key={l.order_item_id} className="space-y-1.5">
                            <label className="flex items-center gap-2 text-xs cursor-pointer">
                              <input type="checkbox" checked={checked}
                                onChange={e => setDirectChecked(s => { const n = new Set(s); if (e.target.checked) n.add(id); else n.delete(id); return n; })} />
                              <span className="font-medium">{l.sku_code}</span>
                              <span className="text-muted-foreground">× {fmtNum(Number(l.effective_qty))}</span>
                              {directMulti && <span className="ml-auto text-muted-foreground">{l.order_number}</span>}
                            </label>
                            {directPerLine && checked && (
                              <div className="grid gap-1.5 grid-cols-[7rem_1fr] pl-6">
                                <Field label="Carrier">
                                  <Input value={dv.carrier}
                                    onChange={e => setDvByLine(m => ({ ...m, [id]: { ...(m[id] || NO_LABEL), carrier: e.target.value } }))}
                                    className="h-7 text-xs" />
                                </Field>
                                <Field label="Tracking number · optional">
                                  <Input value={dv.tracking}
                                    onChange={e => setDvByLine(m => ({ ...m, [id]: { ...(m[id] || NO_LABEL), tracking: e.target.value } }))}
                                    className="h-7 text-xs font-mono" />
                                </Field>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
            {directLines.length > 1 && (
              <label className="flex items-center gap-2 text-xs cursor-pointer text-muted-foreground">
                <input type="checkbox" checked={directPerLine} onChange={e => setDirectPerLine(e.target.checked)} />
                The vendor sent each line in its own package (a tracking number per line)
              </label>
            )}
            {directMsg && <p className="text-xs text-rose-400">{directMsg}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDirecting(null)}>Cancel</Button>
              <Button size="sm" disabled={directBusy || directLinesLoading || directChecked.size === 0 || directDestSplit} onClick={runVendorShipped}>
                {directBusy ? 'Marking…' : `Mark ${directChecked.size} line${directChecked.size === 1 ? '' : 's'} vendor shipped`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* adopt-upstream dialog: turns the ordering app's shipped facts
          into a local finalized shipment (no tracking) so those
          quantities leave "remaining to pack" */}
      <Dialog open={!!adopting} onOpenChange={o => { if (!o) setAdopting(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Record upstream shipment — {adopting?.order_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">
              The ordering app marks {adoptFull ? <>this order <span className="font-semibold">"{adoptInfo?.status}"</span></> : <>these items shipped</>}.
              Recording creates a finalized local shipment (carrier "upstream", <span className="font-semibold">no tracking</span>) so these
              quantities leave "remaining to pack" and cannot be shipped again. If you have the real carrier + tracking, use Ship &gt; manual entry instead.
            </p>
            {adoptLinesLoading && <p className="text-xs text-muted-foreground">Loading items…</p>}
            {!adoptLinesLoading && adoptLines.length === 0 && (
              <p className="text-xs text-amber-300">Nothing to record — every matching item is already covered by a local shipment or draft.</p>
            )}
            {adoptLines.length > 0 && (
              <div className="border rounded-lg divide-y">
                {adoptLines.map(l => (
                  <div key={l.order_item_id} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                    <span className="font-medium">{l.sku_code}</span>
                    <span className="text-muted-foreground">× {fmtNum(Number(l.adopt_qty))}</span>
                    {l.clamped && <span className="rounded bg-amber-400/10 text-amber-300 text-[10px] font-semibold px-1 py-0.5" title={`Upstream shipped less than the local remaining ${fmtNum(Number(l.remaining_qty))} — only the upstream-shipped quantity is recorded`}>of {fmtNum(Number(l.remaining_qty))}</span>}
                    <span className="ml-auto text-muted-foreground">{l.date ? `shipped upstream ${l.date}` : `order marked ${adoptInfo?.status}`}</span>
                  </div>
                ))}
              </div>
            )}
            {adoptComputed.ambiguous.length > 0 && (
              <p className="text-xs text-amber-300">
                Not recordable automatically (conflicting upstream dates or unusable quantities): {adoptComputed.ambiguous.join(', ')} — record {adoptComputed.ambiguous.length > 1 ? 'these' : 'it'} via Ship &gt; manual entry.
              </p>
            )}
            {undatedCount > 0 && (
              <label className="flex items-start gap-1.5 text-xs text-amber-200 cursor-pointer">
                <input type="checkbox" className="mt-0.5" checked={adoptConfirmed} onChange={e => setAdoptConfirmed(e.target.checked)} />
                <span>{undatedCount} item{undatedCount > 1 ? 's have' : ' has'} no per-item shipped date — only the order-level "{adoptInfo?.status}" status covers {undatedCount > 1 ? 'them' : 'it'}. I confirm these items really shipped.</span>
              </label>
            )}
            {adoptMsg && <p className="text-xs text-rose-400">{adoptMsg}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setAdopting(null)}>Cancel</Button>
              <Button size="sm" disabled={adoptBusy || adoptLinesLoading || adoptLines.length === 0 || (undatedCount > 0 && !adoptConfirmed)} onClick={runAdopt}>
                {adoptBusy ? 'Recording…' : `Record ${adoptLines.length} item${adoptLines.length === 1 ? '' : 's'} as shipped`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {shipping && (
        <ShippingModal
          order={shipping}
          addresses={addresses}
          shippoKey={shippoKey} shippoHttp={shippoHttp} testMode={testMode}
          settings={settings} cfg={cfg} userName={userName} groupBuyId={groupBuyId}
          onClose={() => { setShipping(null); reload(); }}
          onShipped={onShipped}
          reload={reload}
        />
      )}
    </div>
  );
}
