import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import findStorefrontMember from '@/actions/storefront/findStorefrontMember';
import createOpsOrderTicket from '@/actions/storefront/createOpsOrderTicket';
import listStorefrontPaymentOptions from '@/actions/storefront/listStorefrontPaymentOptions';
import getStorefrontCampaign from '@/actions/storefront/getStorefrontCampaign';
import listCampaignProducts from '@/actions/campaign/listCampaignProducts';
import listOrders from '@/actions/orders/listOrders';
import { useApp } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { dbText, firstRow, rows } from '@/lib/rows';
import { fmtUSD } from '@/lib/fmt';
import { shipSpeedLabel, type ShipSpeed } from '@/lib/shipSpeed';
import { RAIL_LABEL, type OptionRow } from '@/app/pages/storefront/steps/types';
import { sendStorefrontOrderTicket, ticketOf, type OpenStorefrontOrder } from './storefrontOrderTicket';
import { Field } from '@/components/Field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, Plus, Search, Trash2 } from 'lucide-react';

/**
 * Orders → Add order on a campaign that runs on p2collective.app (1790107300;
 * Ian 2026-12-04: "If they have an account on the p2 collective app I would
 * like the manual order to link to their account so they can see the order
 * confirmation in their orders history as if the customer placed it
 * normally"). The order becomes the MEMBER's p2collective.app order:
 *
 *  1. the operator looks the customer up by the email on their account
 *     (findStorefrontMember) and fills the order;
 *  2. Place order mints a one-time ticket in the database
 *     (createOpsOrderTicket: the database resolves the member from the email
 *     again, and keeps the operator's name) and sends only the ticket to
 *     p2collective.app, which prices and places the order through the same
 *     code a member's own form uses (every rule, the price and the organizer
 *     fee are the storefront's; this page only shows the items at campaign
 *     price) and emails the member as usual;
 *  3. the order imports into Ops like any storefront order (the import is
 *     nudged here), unpaid until the member pays it on the app or someone
 *     records the payment on its order sheet.
 *
 * No account uses the email: refused unless the operator confirms placing it
 * with no account. Such an order is priced and imported the same, nobody
 * sees it on the app and nothing is emailed; its order sheet can cancel it
 * on p2collective.app. One client token per open: a retry after a lost
 * answer gets back the order the first try placed, never a second one. So
 * after an answer that leaves the outcome unknown the form freezes and only
 * the very same order (customer, lines, everything) can be sent again, until
 * a resend comes back placed or the operator closes the form: a refusal of a
 * resend proves nothing, since the first try may still be placing it. The
 * database also refuses the token for any other customer or campaign.
 */

type MemberOrder = { order_number: string; status: string; total_usd: string; admin_fee_usd: string; placed_at: string; placed_by: string | null };
type Member = {
  auth_user_id: string; email: string; display_name: string; phone: string | null;
  address_line1: string | null; address_line2: string | null; city: string | null; state_code: string | null; postal_code: string | null;
  suspended: boolean; group_buys_open: boolean; is_tester: boolean; orders: MemberOrder[] | string | null;
};
type Product = { group_buy_product_id: number; sku_code: string; product_name: string; mass_label: string | null; gb_price_usd: string; status: string; split_fee_usd: string | null; direct_freight_usd: string | null; digital: boolean | null; vendor_code: string | null;
  /** the vendor ships this line straight to the member (1790109700) */
  vendor_ships_direct: boolean | null;
  /** a COA line: the line it is for (1790109000); listed right after it and marked └ */
  coa_for_line_id: number | string | null };
type CampaignRow = { published: boolean; tester_preview: boolean; insurance_rate_pct: string };
type Line = { key: number; gbp: string; qty: string; direct: boolean };
/** `email`: the normalized address the answer is for; any edit of the field drops the answer (and any still in flight) */
type Lookup = { state: 'idle' } | { state: 'loading' } | { state: 'found'; member: Member; email: string } | { state: 'none'; email: string } | { state: 'error'; text: string };
/** An order sent whose outcome is unknown: only this exact request may be sent again. */
type Pending = { forEmail: string; noAccount: boolean; requestJson: string };
type Placed = { orderNumber: string; created: boolean; forAccount: boolean; email: string; totalUsd?: string | null; adminFeeUsd?: string | null; shippingFeeUsd?: string | null; addedTo?: string | null };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ZIP = /^\d{5}(-\d{4})?$/;

const mintClientToken = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  h[12] = '4';
  h[16] = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

const ordersOf = (m: Member): MemberOrder[] => {
  if (Array.isArray(m.orders)) return m.orders;
  if (typeof m.orders === 'string') { try { const v = JSON.parse(m.orders); return Array.isArray(v) ? v : []; } catch { return []; } }
  return [];
};

const accountAddress = (m: Member) => {
  const zip = dbText(m.postal_code);
  if (!m.address_line1 || !m.city || !m.state_code || !zip) return null;
  return [m.address_line1, m.address_line2, `${m.city}, ${m.state_code} ${zip}`].filter(Boolean).join(' · ');
};

/**
 * Add kits to a p2collective.app order from its sheet (1790110700, Ian 2026-12-13: kits added to a paid order are
 * an add-on payment): the customer, the order's own ship-to and payment option, filled in. The storefront makes the
 * order an add-on of the one at that ship-to, as for any placement here (1790109200); nothing about it is decided here.
 */
export type OrderPrefill = {
  email: string;
  addsTo: string;
  paymentOptionId: number | null;
  shipTo: { name: string; phone: string; line1: string; line2: string; city: string; state: string; zip: string };
};

export function MemberOrderDialog({ open, onClose, onOpenOrder, prefill }: {
  open: boolean;
  onClose: () => void;
  /** the order once it has imported into Ops: open its sheet (none: the dialog offers no button) */
  onOpenOrder?: (orderId: number) => void;
  prefill?: OrderPrefill | null;
}) {
  const { groupBuyId, groupBuy, userName } = useApp();
  const autoImport = useAutoImport();
  const enabled = open && groupBuyId != null;
  const [rawProducts, productsLoading, , reloadProducts] = useLoadAction(listCampaignProducts, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawOptions, , , reloadOptions] = useLoadAction(listStorefrontPaymentOptions, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawCampaign, , , reloadCampaign] = useLoadAction(getStorefrontCampaign, [], { group_buy_id: groupBuyId }, { enabled });
  const [doFind] = useMutateAction(findStorefrontMember);
  const [doTicket] = useMutateAction(createOpsOrderTicket);
  const [findOrders] = useMutateAction(listOrders);

  const products = useMemo(() => rows<Product>(rawProducts).filter(p => p.status === 'active'), [rawProducts]);
  const options = useMemo(() => rows<OptionRow>(rawOptions).filter(o => o.active), [rawOptions]);
  const campaign = firstRow<CampaignRow>(rawCampaign);
  const insurancePct = Number(campaign?.insurance_rate_pct || 0);
  const speeds = useMemo(() => {
    const out: { value: ShipSpeed; usd: number }[] = [];
    if (groupBuy?.ups_second_day_air_usd != null) out.push({ value: 'ups_second_day_air', usd: Number(groupBuy.ups_second_day_air_usd) });
    if (groupBuy?.ups_next_day_air_usd != null) out.push({ value: 'ups_next_day_air', usd: Number(groupBuy.ups_next_day_air_usd) });
    return out;
  }, [groupBuy?.ups_second_day_air_usd, groupBuy?.ups_next_day_air_usd]);
  // direct ship as one choice for the whole order, for orders of more than this many physical kits (1790107700); null = per line
  const directOver = groupBuy?.direct_ship_over_kits == null || groupBuy.direct_ship_over_kits === '' ? null : Number(groupBuy.direct_ship_over_kits);
  // chosen per line, a line may go direct only with more than this many kits of its product (1790109700); null = any quantity
  const lineOver = groupBuy?.direct_ship_line_over_kits == null || groupBuy.direct_ship_line_over_kits === '' ? null : Number(groupBuy.direct_ship_line_over_kits);

  const [email, setEmail] = useState('');
  const [lookup, setLookup] = useState<Lookup>({ state: 'idle' });
  const [noAccount, setNoAccount] = useState(false);
  const [useAccountAddress, setUseAccountAddress] = useState(true);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [zip, setZip] = useState('');
  const [optionId, setOptionId] = useState('');
  const [speed, setSpeed] = useState<ShipSpeed>('standard');
  const [insurance, setInsurance] = useState(false);
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([{ key: 1, gbp: '', qty: '1', direct: false }]);
  // the whole order ships direct from the vendor (a campaign with a whole-order size only)
  const [wholeDirect, setWholeDirect] = useState(false);
  const [ackOpen, setAckOpen] = useState(false);
  const [storeOpen, setStoreOpen] = useState<OpenStorefrontOrder[] | null>(null);
  const [clientToken, setClientToken] = useState(mintClientToken);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [importedId, setImportedId] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // a no-account order whose email an account uses right after placing (a sign-up in the same instant)
  const [accountAppeared, setAccountAppeared] = useState(false);
  // bumped by every lookup and every edit of the email: a lookup answering after either is dropped
  const lookupSeq = useRef(0);
  // one attempt at a time, taken synchronously before anything else: a double click or a second submit while a
  // request is out can never become a second "first try" (state updates land too late to stop it)
  const inFlight = useRef(false);

  // a fresh form per open: nothing from the last order leaks into the next
  useEffect(() => {
    if (!open) return;
    lookupSeq.current += 1;
    setEmail(''); setLookup({ state: 'idle' }); setNoAccount(false); setUseAccountAddress(true);
    setName(''); setPhone(''); setLine1(''); setLine2(''); setCity(''); setState(''); setZip('');
    setOptionId(''); setSpeed('standard'); setInsurance(false); setNote('');
    setLines([{ key: 1, gbp: '', qty: '1', direct: false }]);
    setWholeDirect(false);
    setAckOpen(false); setStoreOpen(null); setClientToken(mintClientToken());
    setSaving(false); setMsg(''); setPlaced(null); setImportedId(null); setPending(null); setAccountAppeared(false);
    if (groupBuyId != null) { reloadProducts(); reloadOptions(); reloadCampaign(); }
    // kits added from an order's sheet (1790110700): that order's customer, ship-to and payment option
    if (prefill) {
      setEmail(prefill.email); setUseAccountAddress(false);
      setName(prefill.shipTo.name); setPhone(prefill.shipTo.phone); setLine1(prefill.shipTo.line1); setLine2(prefill.shipTo.line2);
      setCity(prefill.shipTo.city); setState(prefill.shipTo.state); setZip(prefill.shipTo.zip);
      setOptionId(prefill.paymentOptionId != null ? String(prefill.paymentOptionId) : '');
      void lookupEmail(prefill.email, true);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // once placed, every import look may have brought it in: find its Ops copy to open
  useEffect(() => {
    if (!placed || importedId != null || groupBuyId == null) return;
    let live = true;
    (async () => {
      try {
        const res = await findOrders({ group_buy_id: groupBuyId, search: placed.orderNumber, status: 'all', rail: 'all', recon: 'all' }) as unknown;
        const hit = rows<{ id: number; order_number: string }>(res).find(o => o.order_number === placed.orderNumber);
        if (live && hit) setImportedId(Number(hit.id));
      } catch { /* the next look tries again */ }
    })();
    return () => { live = false; };
  }, [placed, autoImport.state.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const member = lookup.state === 'found' ? lookup.member : null;
  const memberOrders = member ? ordersOf(member) : [];
  const openOrders = memberOrders.filter(o => o.status === 'unpaid');
  const address = member ? accountAddress(member) : null;
  const typedAddress = noAccount || !member || !useAccountAddress || !address;
  const visibility = !campaign ? null : campaign.published ? 'members' : campaign.tester_preview ? 'testers' : 'hidden';

  // why the order can't be placed for this customer, before anything is sent (p2collective.app decides again)
  const blocker = (() => {
    if (visibility === 'hidden') return 'This buy is hidden on p2collective.app. Show it to testers or members in Campaign Setup first.';
    if (member?.suspended) return 'This member\'s sign-in is suspended. Reinstate them in P2 Collective Orders before placing an order for them.';
    if (member && !member.group_buys_open) return 'Group buys are closed to this member (P2 Collective Orders → Members). Open them there first.';
    if (member && visibility === 'testers' && !member.is_tester) return 'This buy is shown to testers only, and this member isn\'t on the tester list (Campaign Setup → Tester preview).';
    return null;
  })();

  const find = () => lookupEmail(email, false);
  // `keepShipTo`: the form was filled from an order's sheet, so its ship-to stays the order's, not the account's
  const lookupEmail = async (raw: string, keepShipTo: boolean) => {
    const e = raw.trim().toLowerCase();
    if (!EMAIL.test(e)) { setLookup({ state: 'error', text: 'Enter the email on the customer\'s p2collective.app account.' }); return; }
    const seq = ++lookupSeq.current;
    setLookup({ state: 'loading' }); setNoAccount(false); setAckOpen(false); setStoreOpen(null); setMsg('');
    try {
      const m = firstRow<Member>(await doFind({ email: e, group_buy_id: groupBuyId }) as unknown);
      // the email was edited, or another lookup started, while this one was out: its answer is not for the field
      if (seq !== lookupSeq.current) return;
      if (m) {
        setLookup({ state: 'found', member: m, email: e });
        setUseAccountAddress(!keepShipTo);
      } else {
        setLookup({ state: 'none', email: e });
      }
    } catch (err: unknown) {
      if (seq !== lookupSeq.current) return;
      setLookup({ state: 'error', text: err instanceof Error ? err.message : 'The lookup failed. Try again.' });
    }
  };

  const productOf = (id: string) => products.find(p => String(p.group_buy_product_id) === id);
  // a line the vendor can ship direct: its campaign line is ticked "Vendor ships direct" (1790109700), and it is not a COA report
  const directOffered = (p: Product | undefined) => !!p && p.vendor_ships_direct === true && !p.digital;
  // chosen per line: the line may go direct at this quantity (more than the product size, when the buy sets one)
  const lineDirectOpen = (p: Product | undefined, qty: string) => directOffered(p) && (lineOver === null || (Number.isFinite(Number(qty)) && Number(qty) > lineOver));
  // the kits that count toward the whole-order size, per vendor (1790108700): each vendor's direct-ship lines,
  // half kits as half; a COA report or a line without direct ship (another vendor's T100) never counts
  const directKits = new Map<string, number>();
  for (const l of lines) {
    const p = productOf(l.gbp);
    const q = Number(l.qty);
    if (p && directOffered(p) && Number.isFinite(q) && q > 0) directKits.set(p.vendor_code ?? '', (directKits.get(p.vendor_code ?? '') ?? 0) + q);
  }
  const openVendors = directOver === null ? [] : [...directKits].filter(([, k]) => k > directOver).map(([v]) => v);
  const mostDirectKits = Math.max(0, ...directKits.values());
  const wholeDirectOpen = openVendors.length > 0;
  // a line goes direct with the order's choice when it is a direct-ship line of a vendor over the size
  const goesDirect = (p: Product | undefined) => directOffered(p) && openVendors.includes(p?.vendor_code ?? '');
  // below the size the order ships from us, whatever the box says (p2collective.app and the database refuse it too)
  const shipsWholeDirect = wholeDirect && wholeDirectOpen;
  const itemsUsd = lines.reduce((s, l) => {
    const p = productOf(l.gbp);
    const q = Number(l.qty);
    return p && Number.isFinite(q) && q > 0 ? s + Number(p.gb_price_usd) * q : s;
  }, 0);

  const validate = (): string => {
    // the answer on screen must be for the address in the field (an edit drops it; this is the last check)
    const typed = email.trim().toLowerCase();
    if ((lookup.state === 'found' || lookup.state === 'none') && lookup.email !== typed) return 'The email changed since the lookup: look it up again.';
    if (!member && !(lookup.state === 'none' && noAccount)) return lookup.state === 'none' ? 'No account uses that email: confirm placing it with no account, or look up another email.' : 'Look the customer up by the email on their p2collective.app account first.';
    if (blocker) return blocker;
    if (typedAddress) {
      if (name.trim().length < 2) return 'Enter the recipient\'s name.';
      if (line1.trim().length < 3) return 'Enter the street address.';
      if (city.trim().length < 2) return 'Enter the city.';
      if (!/^[A-Za-z]{2}$/.test(state.trim())) return 'Use the 2-letter state code (e.g. CA).';
      if (!ZIP.test(zip.trim())) return 'Enter a 5-digit ZIP (or ZIP+4).';
    }
    if (!optionId) return 'Pick the payment option the customer will pay on.';
    if (lines.length === 0) return 'Add at least one line.';
    const seen = new Set<string>();
    for (const l of lines) {
      const p = productOf(l.gbp);
      if (!p) return 'Every line needs a product (remove empty lines).';
      if (!/^\d+(\.5)?$/.test(l.qty.trim()) || !(Number(l.qty) > 0)) return `${p.sku_code}: the quantity is a number of kits (a half kit as .5).`;
      if (!Number.isInteger(Number(l.qty)) && !(Number(p.split_fee_usd || 0) > 0)) return `${p.sku_code} isn't sold in half kits: use a whole number.`;
      // one line per product (p2collective.app and the database hold an order to that too)
      const key = l.gbp;
      if (seen.has(key)) return `${p.sku_code} is listed twice: one line per product (change the quantity instead).`;
      seen.add(key);
    }
    if (openOrders.length > 0 && !ackOpen) return 'This member already has an open order in this buy: tick "Place this one anyway" to go ahead.';
    return '';
  };

  const submit = async () => {
    if (groupBuyId == null || inFlight.current) return;
    inFlight.current = true;
    try {
      if (pending) { await send(pending); return; }
      await sendNew();
    } finally {
      inFlight.current = false;
    }
  };

  // the form's first try: validate, build the request, send it
  const sendNew = async () => {
    const err = validate();
    if (err) { setMsg(err); return; }
    const option = options.find(o => String(o.id) === optionId);
    if (!option) { setMsg('That payment option is no longer active. Pick another.'); return; }
    const chosen = speeds.find(s => s.value === speed);
    const request = {
      client_token: clientToken,
      // a whole-order campaign sends direct on exactly the lines the vendor ships, or on none; per line, a ticked
      // line goes direct only while it may at its quantity (under the product size it ships from us)
      lines: lines.map(l => ({ group_buy_product_id: Number(l.gbp), qty: Number(l.qty), direct_ship: directOver === null ? l.direct && lineDirectOpen(productOf(l.gbp), l.qty) : shipsWholeDirect && goesDirect(productOf(l.gbp)) })),
      rail: option.rail,
      payment_option_id: Number(option.id),
      insurance: insurancePct > 0 && insurance,
      ship_speed: chosen ? speed : 'standard',
      expect_expedite_usd: chosen ? chosen.usd : null,
      customer_note: note.trim() || null,
      acknowledge_open: ackOpen,
      ship_to: typedAddress
        ? { contact_name: name.trim(), phone: phone.trim(), address_line1: line1.trim(), address_line2: line2.trim(), city: city.trim(), state_code: state.trim().toUpperCase(), postal_code: zip.trim() }
        : null,
    };
    // the address the accepted lookup answered for (validate() checked it is still the one in the field)
    const forEmail = lookup.state === 'found' || lookup.state === 'none' ? lookup.email : email.trim().toLowerCase();
    await send({ forEmail, noAccount: !member, requestJson: JSON.stringify(request) });
  };

  // one attempt: mint a ticket for exactly this request and hand it to p2collective.app
  const send = async (req: Pending) => {
    if (groupBuyId == null) return;
    setSaving(true); setMsg('');
    try {
      let ticket: string | null;
      try {
        ticket = ticketOf(await doTicket({
          group_buy_id: groupBuyId, email: req.forEmail,
          no_account: req.noAccount ? 'true' : '', request: req.requestJson, actor: userName,
        }) as unknown);
      } catch (e: unknown) {
        const text = e instanceof Error ? e.message : 'The order request could not be made.';
        // the account went away, or appeared, since the lookup: look again (never while an outcome is unknown)
        if (!pending && /No p2collective\.app account uses that email/.test(text)) { lookupSeq.current += 1; setLookup({ state: 'none', email: req.forEmail }); setNoAccount(false); }
        setMsg(text);
        return;
      }
      if (!ticket) { setMsg('No order request came back. Reload the page and try again.'); return; }
      const answer = await sendStorefrontOrderTicket(ticket);
      if (!answer.ok) {
        // unknown whether it was placed: freeze the form on this exact request
        if (!answer.settled) { setPending(req); setMsg(answer.error); return; }
        // a resend refused: the first try may still be placing the order, so the form stays frozen
        if (pending) {
          setMsg(`${answer.error} The first try of this order may still go through: close this form and check Orders before placing it again.`);
          return;
        }
        // the form's first try refused: p2collective.app looked for an earlier order of this form first, and
        // there was no earlier try, so nothing was placed and the form can change
        if (answer.openOrders && answer.openOrders.length > 0) {
          setStoreOpen(answer.openOrders); setAckOpen(false);
          setMsg('This member already has an open order in this buy. Tick "Place this one anyway" to place it too, or add to theirs on p2collective.app.');
          return;
        }
        setMsg(answer.error);
        return;
      }
      setPending(null);
      setPlaced({ orderNumber: answer.orderNumber, created: answer.created !== false, forAccount: answer.forAccount !== false, email: req.forEmail, totalUsd: answer.totalUsd, adminFeeUsd: answer.adminFeeUsd, shippingFeeUsd: answer.shippingFeeUsd, addedTo: answer.addedTo });
      // no account: look once more now that it is placed, in case the customer signed up in the same instant
      if (answer.forAccount === false) {
        try {
          if (firstRow<Member>(await doFind({ email: req.forEmail, group_buy_id: groupBuyId }) as unknown)) setAccountAppeared(true);
        } catch { /* the Orders page lists such orders too */ }
      }
      // bring it into Ops now rather than at the next scheduled look
      autoImport.runNow(groupBuyId, 'Order placed from Ops');
    } finally {
      setSaving(false);
    }
  };

  const setLine = (key: number, patch: Partial<Line>) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l)));
  const addLine = () => setLines(ls => [...ls, { key: (ls[ls.length - 1]?.key || 0) + 1, gbp: '', qty: '1', direct: false }]);
  const removeLine = (key: number) => setLines(ls => ls.filter(l => l.key !== key));
  const anyOpen = openOrders.length > 0 || (storeOpen?.length ?? 0) > 0;

  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !saving) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{prefill ? `Add kits to ${prefill.addsTo}` : `Add order — ${groupBuy?.name}`}</DialogTitle>
          <DialogDescription>
            {prefill && <>The kits go to {prefill.addsTo}'s ship-to, so p2collective.app adds them to that order as a separate payment the member pays (shipping and the organizer fee once). Pick the products below. </>}
            Placed on p2collective.app for the customer, as if they placed it themselves: it shows in their Orders, they get the usual order email, and it imports here. p2collective.app prices it, and adds it as a separate payment to their order to the same address when there is one not yet packed (shipping once).
          </DialogDescription>
        </DialogHeader>

        {placed ? (
          <div className="space-y-3">
            <div className="rounded-md border border-emerald-400/40 bg-emerald-400/10 p-3 text-sm space-y-1">
              <p className="font-semibold text-emerald-200">
                {placed.created ? 'Placed' : 'Already placed by this form'} <span className="font-mono">{placed.orderNumber}</span>
                {placed.totalUsd != null && <> · total <span className="tabular-nums">{fmtUSD(placed.totalUsd)}</span></>}
              </p>
              {placed.totalUsd != null && (
                <p className="text-xs text-muted-foreground">
                  Includes shipping {fmtUSD(placed.shippingFeeUsd)} and organizer fee {fmtUSD(placed.adminFeeUsd)}{Number(placed.adminFeeUsd || 0) === 0 ? ' (another of their orders in this buy carries it)' : ''}, as p2collective.app priced it.
                </p>
              )}
              {placed.addedTo && (
                <p className="text-xs">
                  Added to their order <span className="font-mono">{placed.addedTo}</span> to the same address as a separate payment: shipping is charged once across its payments, so this one pays only what the order's shipping goes up by, and it ships to that order's name and address. They see one order with both payments.
                </p>
              )}
              <p className="text-xs">
                {placed.forAccount
                  ? (placed.created ? 'It is in their Orders on p2collective.app now, and the order email is on its way.' : 'Nothing new was placed: the earlier try had already gone through.')
                  : 'No account: nobody sees it on p2collective.app and no email goes out.'}
              </p>
              <p className="text-xs text-muted-foreground">
                It is unpaid until they pay it on p2collective.app or you record the payment on its order sheet here. {importedId == null ? 'Importing it now…' : 'It has imported.'}
              </p>
              {accountAppeared && (
                <p className="text-xs text-amber-200">
                  An account was just created with {placed.email}, so this order isn't in it. Open the order, cancel it on p2collective.app, and place it again for them.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              {importedId == null && (
                <Button variant="outline" onClick={() => groupBuyId != null && autoImport.runNow(groupBuyId, 'Order placed from Ops')} disabled={autoImport.state.running}>
                  {autoImport.state.running ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Importing…</> : 'Check now'}
                </Button>
              )}
              <Button variant="outline" onClick={onClose}>Done</Button>
              {importedId != null && onOpenOrder && <Button onClick={() => onOpenOrder(importedId)}>Open {placed.orderNumber}</Button>}
            </div>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={e => { e.preventDefault(); submit(); }}>
            {pending && (
              <div className="rounded-md border border-amber-400/40 bg-amber-400/10 p-3 text-sm space-y-1">
                <p className="font-semibold text-amber-200">This order may already be placed.</p>
                <p className="text-xs text-amber-100">p2collective.app didn't give a clear answer. Send the same order again to find out: if the first try went through you get that order back, never a second one. The form is locked until then; to place a different order, close this and start again after checking Orders.</p>
              </div>
            )}
            {/* frozen while a request is out, and after an unknown outcome until a resend settles it */}
            <fieldset disabled={!!pending || saving} className="space-y-5 disabled:opacity-60">
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Customer</legend>
              <div className="flex items-end gap-2">
                <Field label="Email on their p2collective.app account" className="flex-1">
                  <Input type="email" inputMode="email" value={email} autoComplete="off"
                    onChange={e => { setEmail(e.target.value); lookupSeq.current += 1; if (lookup.state !== 'idle') { setLookup({ state: 'idle' }); setNoAccount(false); } }}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
                </Field>
                <Button type="button" variant="outline" className="gap-1" onClick={find} disabled={lookup.state === 'loading'}>
                  {lookup.state === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Look up
                </Button>
              </div>

              {lookup.state === 'error' && <p className="text-xs text-rose-400">{lookup.text}</p>}

              {member && (
                <div className="rounded-md border border-white/10 p-3 text-sm space-y-1">
                  <p className="font-medium">{member.display_name} <span className="text-xs text-muted-foreground">· {member.email}</span></p>
                  <p className="text-xs text-muted-foreground">{address ? `Account ship-to: ${address}` : 'No ship-to on their account yet: enter one below.'}</p>
                  {memberOrders.length > 0 && (
                    <div className="text-xs">
                      <p className="text-muted-foreground">Their orders in this buy:</p>
                      <ul className="ml-4 list-disc">
                        {memberOrders.map(o => (
                          <li key={o.order_number}>
                            <span className="font-mono">{o.order_number}</span> · {o.status.replace('_', ' ')} · {fmtUSD(o.total_usd)}
                            {Number(o.admin_fee_usd) > 0 && ' · carries the organizer fee'}
                            {o.placed_by && <span className="text-muted-foreground"> · placed from Ops by {o.placed_by}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {lookup.state === 'none' && (
                <div className="rounded-md border border-amber-400/40 bg-amber-400/10 p-3 text-sm space-y-2">
                  <p className="font-semibold text-amber-200">No p2collective.app account uses that email.</p>
                  <p className="text-xs text-amber-100">Ask them to sign up and look them up again, so the order shows in their account. Or place it with no account: it is priced and imported the same, but nobody sees it on p2collective.app and no email goes out.</p>
                  <label className="flex items-start gap-2 text-xs">
                    <input type="checkbox" className="mt-0.5" checked={noAccount} onChange={e => setNoAccount(e.target.checked)} />
                    <span>I've checked the email: place this order with no account.</span>
                  </label>
                </div>
              )}
            </fieldset>

            {(member || noAccount) && (
              <>
                {blocker && <p className="rounded-md border border-rose-400/40 bg-rose-400/10 p-3 text-sm text-rose-200">{blocker}</p>}

                <fieldset className="space-y-3">
                  <legend className="text-sm font-medium">Ship to</legend>
                  {member && address && (
                    <Select value={useAccountAddress ? 'account' : 'other'} onValueChange={v => setUseAccountAddress(v === 'account')}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="account">Their account ship-to</SelectItem>
                        <SelectItem value="other">Another address for this order</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  {typedAddress && (
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                      <Field label="Recipient name" className="sm:col-span-3">
                        <Input value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
                      </Field>
                      <Field label="Phone (optional)" className="sm:col-span-3">
                        <Input type="tel" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} autoComplete="off" />
                      </Field>
                      <Field label="Address" className="sm:col-span-4">
                        <Input value={line1} onChange={e => setLine1(e.target.value)} autoComplete="off" />
                      </Field>
                      <Field label="Apt / unit" className="sm:col-span-2">
                        <Input value={line2} onChange={e => setLine2(e.target.value)} autoComplete="off" />
                      </Field>
                      <Field label="City" className="sm:col-span-3">
                        <Input value={city} onChange={e => setCity(e.target.value)} autoComplete="off" />
                      </Field>
                      <Field label="State" className="sm:col-span-1" hint="US only, e.g. CA">
                        <Input value={state} onChange={e => setState(e.target.value.toUpperCase())} maxLength={2} autoComplete="off" />
                      </Field>
                      <Field label="ZIP" className="sm:col-span-2">
                        <Input inputMode="numeric" value={zip} onChange={e => setZip(e.target.value)} autoComplete="off" />
                      </Field>
                    </div>
                  )}
                </fieldset>

                <fieldset className="space-y-3">
                  <legend className="text-sm font-medium">Order</legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Payment option" hint="What the order page tells them to pay on. Record a cash or crypto payment on the order sheet once it imports.">
                      <Select value={optionId} onValueChange={setOptionId}>
                        <SelectTrigger><SelectValue placeholder={options.length ? 'Pick an option' : 'No active payment option'} /></SelectTrigger>
                        <SelectContent>
                          {options.map(o => (
                            <SelectItem key={o.id} value={String(o.id)}>
                              {RAIL_LABEL[o.rail] ?? o.rail} · {o.token}{o.label ? ` · ${o.label}` : o.wallet_name ? ` · ${o.wallet_name}` : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Shipping speed" hint={speeds.length ? 'A faster UPS label for the box we ship, at the price members see.' : 'This buy offers standard shipping only.'}>
                      <Select value={speed} onValueChange={v => setSpeed(v as ShipSpeed)} disabled={speeds.length === 0}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="standard">Standard</SelectItem>
                          {speeds.map(s => <SelectItem key={s.value} value={s.value}>{shipSpeedLabel(s.value)} · +{fmtUSD(s.usd)}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                  {insurancePct > 0 && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={insurance} onChange={e => setInsurance(e.target.checked)} />
                      Shipping insurance ({insurancePct}% of the items)
                    </label>
                  )}
                  <Field label="Order note (optional)" hint="Shown on the order like a note the member typed.">
                    <Textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={1000} />
                  </Field>
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Items</legend>
                  {!productsLoading && products.length === 0 && <p className="text-xs text-amber-300">This campaign has no active products.</p>}
                  {lines.map(l => {
                    const p = productOf(l.gbp);
                    const canDirect = directOffered(p);
                    const directNow = lineDirectOpen(p, l.qty);
                    return (
                      <div key={l.key} className="flex flex-wrap items-center gap-2">
                        <Select value={l.gbp} onValueChange={v => setLine(l.key, { gbp: v, direct: false })}>
                          <SelectTrigger className="flex-1 min-w-[12rem]"><SelectValue placeholder="Pick a product" /></SelectTrigger>
                          <SelectContent>
                            {products.map(x => (
                              <SelectItem key={x.group_buy_product_id} value={String(x.group_buy_product_id)}>
                                {x.coa_for_line_id != null ? '└ ' : ''}{x.sku_code} · {x.product_name}{x.mass_label ? ` ${x.mass_label}` : ''} · {fmtUSD(x.gb_price_usd)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input inputMode="decimal" aria-label="Quantity (kits)" value={l.qty} onChange={e => setLine(l.key, { qty: e.target.value })} className="w-20" />
                        {canDirect && directOver === null && (
                          <label className={`flex items-center gap-1 text-xs text-muted-foreground ${directNow ? '' : 'opacity-60'}`}
                            title={directNow ? undefined : `Direct ship on this buy is for more than ${lineOver} kits of one product`}>
                            <input type="checkbox" checked={l.direct && directNow} disabled={!directNow} onChange={e => setLine(l.key, { direct: e.target.checked })} />
                            {directNow ? 'vendor ships direct' : `vendor ships direct over ${lineOver} kits`}
                          </label>
                        )}
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove line" disabled={lines.length === 1} onClick={() => removeLine(l.key)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    );
                  })}
                  {directOver !== null && products.some(directOffered) && (
                    <div className="space-y-1">
                      <label className={`flex items-center gap-2 text-sm ${wholeDirectOpen ? '' : 'text-muted-foreground'}`}>
                        <input type="checkbox" checked={shipsWholeDirect} disabled={!wholeDirectOpen} onChange={e => setWholeDirect(e.target.checked)} />
                        Vendor ships the whole order direct
                      </label>
                      <p className="text-xs text-muted-foreground">
                        {wholeDirectOpen
                          ? `The ${openVendors.filter(Boolean).join(' and ') || 'direct-ship'} lines go direct; COA reports, lines without direct ship and vendors under the size stay with us.`
                          : `On this buy direct ship is for more than ${directOver} kits from one vendor (COA reports and lines without direct ship don't count). This one has ${mostDirectKits}.`}
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button type="button" size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={addLine} disabled={products.length === 0}>
                      <Plus className="h-3.5 w-3.5" /> Add line
                    </Button>
                    <p className="text-sm">Items <span className="font-semibold tabular-nums">{fmtUSD(itemsUsd)}</span> <span className="text-xs text-muted-foreground">at campaign price; p2collective.app adds shipping and fees</span></p>
                  </div>
                </fieldset>

                {anyOpen && (
                  <div className="rounded-md border border-amber-400/40 bg-amber-400/10 p-3 text-sm space-y-2">
                    {storeOpen && storeOpen.length > 0 && (
                      <ul className="ml-4 list-disc text-xs">
                        {storeOpen.map(o => <li key={o.orderNumber}><span className="font-mono">{o.orderNumber}</span> · {o.kits} kits · {fmtUSD(o.totalUsd)} · unpaid</li>)}
                      </ul>
                    )}
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" className="mt-0.5" checked={ackOpen} onChange={e => setAckOpen(e.target.checked)} />
                      <span>They already have an open order in this buy. Place this one anyway (they can add to the open one themselves on p2collective.app). To the same address as one of their orders not yet packed, it is added to that order as a separate payment and shipping is charged once.</span>
                    </label>
                  </div>
                )}
              </>
            )}

            </fieldset>

            {msg && <p className="text-sm text-rose-400">{msg}</p>}

            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{pending ? 'Close' : 'Cancel'}</Button>
              <Button type="submit" disabled={saving || (!pending && (!!blocker || (!member && !noAccount) || products.length === 0))}>
                {saving ? 'Sending…' : pending ? 'Send the same order again' : 'Place order'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
