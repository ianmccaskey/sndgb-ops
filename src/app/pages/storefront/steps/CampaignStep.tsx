import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutateAction } from '@uibakery/data';
import updateGroupBuy from '@/actions/groupBuys/updateGroupBuy';
import createGroupBuy from '@/actions/groupBuys/createGroupBuy';
import { useApp, platformOf } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/Field';
import { checkSteps, describeShipping, MAX_TIERS, parseTiers, sameSteps, toDrafts, type TierDraft } from '@/lib/shippingTiers';

/**
 * Step 1: the campaign record itself. Creating a buy and editing its name,
 * fees, dates and status moved here from Settings (2026-12-02), for every
 * campaign whatever platform it orders on: this is where a campaign's status
 * is changed through its whole life, not only while it is being set up.
 */

const STATUSES = ['draft', 'open', 'closed', 'ordering', 'fulfillment', 'complete'];
const dateOf = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : '');
const numOf = (v: string | null | undefined) => String(Number(v));
/** a fee typed as a number, 0 or more; '' is never a silent zero */
const feeOk = (v: string) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
/** a faster-shipping price as stored (1790107100): '' when the campaign does not offer it */
const upgradeOf = (v: string | null | undefined) => (v == null || v === '' ? '' : String(Number(v)));
/** blank (not offered) or a price above $0 up to $1,000 in whole cents, as the database's CHECK takes it */
const upgradeOk = (v: string) => v.trim() === ''
  || (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 1000 && Math.abs(Number(v) * 100 - Math.round(Number(v) * 100)) < 1e-6);
/** the whole-order direct-ship size as stored (1790107700): '' when members choose direct ship per line */
const directOverOf = (v: number | string | null | undefined) => (v == null || v === '' ? '' : String(Number(v)));
/** blank (per line) or a whole number of kits from 0 to 999, as the database's CHECK takes it */
const directOverOk = (v: string) => v.trim() === '' || /^\d{1,3}$/.test(v.trim());

export function CampaignStep({ creating, onCreated, onStartNew, onCancelNew, onDirty, directLines }: {
  /** true while the page is on ?new=1: the form creates a campaign instead of editing the selected one */
  creating: boolean;
  onCreated: () => void;
  onStartNew: () => void;
  onCancelNew: () => void;
  onDirty: (dirty: boolean) => void;
  /** the SKUs of this campaign's lines ticked "Vendor ships direct" (1790109700); null while they load */
  directLines?: string[] | null;
}) {
  const { groupBuys, groupBuy, setGroupBuyId, reloadGroupBuys } = useApp();
  const [doUpdateGb] = useMutateAction(updateGroupBuy);
  const [doCreateGb] = useMutateAction(createGroupBuy);

  // ── new campaign ──
  const [newName, setNewName] = useState('');
  const [newAdminFee, setNewAdminFee] = useState('10');
  const [newShipFee, setNewShipFee] = useState('10');
  const [newCashPct, setNewCashPct] = useState('4.5');
  const [newMsg, setNewMsg] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  // The campaign list reloads asynchronously after a create; selecting the
  // new id before the list holds it would be undone by the context's
  // "default to the most recent" effect. Select once the list has it.
  const [pendingSelect, setPendingSelect] = useState<number | null>(null);
  useEffect(() => {
    if (pendingSelect != null && groupBuys.some(g => Number(g.id) === pendingSelect)) {
      setGroupBuyId(pendingSelect);
      setPendingSelect(null);
      onCreated();
    }
  }, [groupBuys, pendingSelect, setGroupBuyId]); // eslint-disable-line react-hooks/exhaustive-deps
  const newNameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (creating) newNameRef.current?.focus(); }, [creating]);

  const createCampaign = async () => {
    const name = newName.trim();
    if (!name) { setNewMsg('Give the campaign a name.'); return; }
    // Number('') is 0: a cleared fee field must be an error, never a silent
    // zero-fee campaign. Explicit "0" is allowed when a fee really is zero.
    if (![newAdminFee, newShipFee, newCashPct].every(feeOk)) { setNewMsg('Enter all three fees as numbers. Type 0 only if a fee really is zero.'); return; }
    setNewMsg(''); setCreateBusy(true);
    try {
      const res = await doCreateGb({
        name, starts_on: '', ends_on: '',
        admin_fee_usd: Number(newAdminFee), shipping_fee_usd: Number(newShipFee), cash_processor_fee_pct: Number(newCashPct),
      }) as { id: number | string }[] | { id: number | string } | null;
      const row = Array.isArray(res) ? res[0] : res;
      const newId = row ? Number(row.id) : null;
      setNewName('');
      reloadGroupBuys();
      if (newId != null && Number.isFinite(newId)) setPendingSelect(newId);
      else setNewMsg('Created. Pick it in the campaign picker at the top.');
    } catch (e: unknown) {
      setNewMsg(e instanceof Error ? e.message : 'Failed to create the campaign.');
    } finally {
      setCreateBusy(false);
    }
  };

  // ── the selected campaign ──
  const [gbName, setGbName] = useState('');
  const [gbStatus, setGbStatus] = useState('draft');
  const [gbStart, setGbStart] = useState('');
  const [gbEnd, setGbEnd] = useState('');
  const [gbAdminFee, setGbAdminFee] = useState('10');
  const [gbShipFee, setGbShipFee] = useState('10');
  const [gbCashPct, setGbCashPct] = useState('4.5');
  const [gbTolerance, setGbTolerance] = useState('1');
  // shipping steps above the shipping fee (1790106900), as typed
  const [gbTiers, setGbTiers] = useState<TierDraft[]>([]);
  // what each faster UPS label costs a member on top of shipping (1790107100); '' = not offered
  const [gbSecondDay, setGbSecondDay] = useState('');
  const [gbNextDay, setGbNextDay] = useState('');
  // direct ship as one choice per order, for orders of more than this many physical kits (1790107700); '' = per line
  const [gbDirectOver, setGbDirectOver] = useState('');
  // direct ship per line only for more than this many kits of the product (1790109700); '' = any quantity
  const [gbDirectLineOver, setGbDirectLineOver] = useState('');
  // a stored size changed elsewhere while a size typed here was unsaved: both kept apart, nothing saved
  const [directConflict, setDirectConflict] = useState(false);
  // the stored steps changed (another tab or operator) while steps typed here were unsaved: both kept apart, nothing saved
  const [tierConflict, setTierConflict] = useState(false);
  const [gbMsg, setGbMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Leaving "open" ends ordering for members: confirmed inline, never a bare save.
  const [confirmStatus, setConfirmStatus] = useState(false);

  // The form mirrors the stored row. A different campaign re-seeds all of
  // it; on the SAME campaign only a field whose stored value changed is
  // re-seeded (the Tester preview step's "Open for orders" writes the
  // status), so an edit typed here and not yet saved is never discarded by
  // a write made elsewhere on the page.
  const seeded = useRef<{ id: number; v: Record<string, string> } | null>(null);
  useEffect(() => {
    setConfirmStatus(false);
    if (!groupBuy) { seeded.current = null; return; }
    const stored: Record<string, string> = {
      name: groupBuy.name, status: groupBuy.status,
      start: dateOf(groupBuy.starts_on), end: dateOf(groupBuy.ends_on),
      admin: numOf(groupBuy.admin_fee_usd), ship: numOf(groupBuy.shipping_fee_usd),
      cash: numOf(groupBuy.cash_processor_fee_pct), tolerance: numOf(groupBuy.reconcile_tolerance_usd),
      tiers: JSON.stringify(parseTiers(groupBuy.shipping_tiers_json)),
      secondDay: upgradeOf(groupBuy.ups_second_day_air_usd), nextDay: upgradeOf(groupBuy.ups_next_day_air_usd),
      directOver: directOverOf(groupBuy.direct_ship_over_kits),
      directLineOver: directOverOf(groupBuy.direct_ship_line_over_kits),
    };
    const setters: Record<string, (v: string) => void> = {
      name: setGbName, status: setGbStatus, start: setGbStart, end: setGbEnd,
      admin: setGbAdminFee, ship: setGbShipFee, cash: setGbCashPct, tolerance: setGbTolerance,
      tiers: v => setGbTiers(toDrafts(parseTiers(v))),
      secondDay: setGbSecondDay, nextDay: setGbNextDay, directOver: setGbDirectOver, directLineOver: setGbDirectLineOver,
    };
    const typedSize: Record<string, string> = { directOver: gbDirectOver, directLineOver: gbDirectLineOver };
    const prev = seeded.current && seeded.current.id === Number(groupBuy.id) ? seeded.current.v : null;
    if (!prev) { setTierConflict(false); setDirectConflict(false); }
    // the two direct-ship sizes share one conflict note: either one in conflict raises it
    let sizeConflict = false;
    let sizeAgrees = false;
    for (const k of Object.keys(stored)) {
      if (prev && prev[k] === stored[k]) continue;
      // Shipping steps typed here and not saved are kept when the stored steps change elsewhere:
      // the page says so and saves nothing until the operator picks the saved steps (Codex, 1790106900).
      if (k === 'tiers' && prev) {
        if (sameSteps(gbTiers, parseTiers(stored.tiers))) { setTierConflict(false); continue; }
        if (!sameSteps(gbTiers, parseTiers(prev.tiers))) { setTierConflict(true); continue; }
      }
      // the direct-ship sizes the same way (1790107700, Codex; 1790109700): a size typed here is never overwritten unseen
      if ((k === 'directOver' || k === 'directLineOver') && prev) {
        if (directOverOf(typedSize[k]) === stored[k]) { sizeAgrees = true; continue; }
        if (directOverOf(typedSize[k]) !== prev[k]) { sizeConflict = true; continue; }
      }
      setters[k](stored[k]);
    }
    if (sizeConflict) setDirectConflict(true);
    else if (sizeAgrees) setDirectConflict(false);
    seeded.current = { id: Number(groupBuy.id), v: stored };
  }, [groupBuy?.id, groupBuy?.name, groupBuy?.status, groupBuy?.starts_on, groupBuy?.ends_on, groupBuy?.admin_fee_usd, groupBuy?.shipping_fee_usd, groupBuy?.cash_processor_fee_pct, groupBuy?.reconcile_tolerance_usd, groupBuy?.shipping_tiers_json, groupBuy?.ups_second_day_air_usd, groupBuy?.ups_next_day_air_usd, groupBuy?.direct_ship_over_kits, groupBuy?.direct_ship_line_over_kits]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setGbMsg(null); }, [groupBuy?.id]);

  const dirty = !!groupBuy && !creating && (
    gbName !== groupBuy.name || gbStatus !== groupBuy.status
    || gbStart !== dateOf(groupBuy.starts_on) || gbEnd !== dateOf(groupBuy.ends_on)
    || gbAdminFee !== numOf(groupBuy.admin_fee_usd) || gbShipFee !== numOf(groupBuy.shipping_fee_usd)
    || gbCashPct !== numOf(groupBuy.cash_processor_fee_pct) || gbTolerance !== numOf(groupBuy.reconcile_tolerance_usd)
    || !sameSteps(gbTiers, parseTiers(groupBuy.shipping_tiers_json))
    || upgradeOf(gbSecondDay) !== upgradeOf(groupBuy.ups_second_day_air_usd)
    || upgradeOf(gbNextDay) !== upgradeOf(groupBuy.ups_next_day_air_usd)
    || directOverOf(gbDirectOver) !== directOverOf(groupBuy.direct_ship_over_kits)
    || directOverOf(gbDirectLineOver) !== directOverOf(groupBuy.direct_ship_line_over_kits));
  useEffect(() => { onDirty(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveCampaign = async (confirmed = false) => {
    if (!groupBuy) return;
    setGbMsg(null);
    if (!gbName.trim()) { setGbMsg({ ok: false, text: 'The campaign needs a name.' }); return; }
    if (![gbAdminFee, gbShipFee, gbCashPct, gbTolerance].every(feeOk)) {
      setGbMsg({ ok: false, text: 'Fees and the recon tolerance must be numbers. Type 0 only if one really is zero.' });
      return;
    }
    if (gbStart && gbEnd && gbEnd < gbStart) { setGbMsg({ ok: false, text: 'The end date is before the start date.' }); return; }
    if (tierConflict) {
      setGbMsg({ ok: false, text: 'The shipping steps were changed elsewhere while you were editing them. Pick "Use the saved steps", then make your change again.' });
      return;
    }
    const steps = checkSteps(gbTiers);
    if (!steps.ok) { setGbMsg({ ok: false, text: steps.error }); return; }
    if (!upgradeOk(gbSecondDay) || !upgradeOk(gbNextDay)) {
      setGbMsg({ ok: false, text: 'A faster-shipping price is dollars and cents above $0 (at most $1,000). Leave it blank to not offer it.' });
      return;
    }
    if (directConflict) {
      setGbMsg({ ok: false, text: 'A direct-ship size was changed elsewhere while you were editing it. Pick "Use the saved sizes", then make your change again.' });
      return;
    }
    if (!directOverOk(gbDirectOver) || !directOverOk(gbDirectLineOver)) {
      setGbMsg({ ok: false, text: 'A direct-ship size is a whole number of kits from 0 to 999. Leave both blank to let members choose direct ship on any line the vendor ships direct.' });
      return;
    }
    if (gbDirectOver.trim() !== '' && gbDirectLineOver.trim() !== '') {
      setGbMsg({ ok: false, text: 'Direct ship goes by one size: each product, or the whole order. Clear one of the two.' });
      return;
    }
    const leavingOpen = groupBuy.status === 'open' && gbStatus !== 'open';
    if (leavingOpen && !confirmed) { setConfirmStatus(true); return; }
    setConfirmStatus(false);
    setSaving(true);
    try {
      const res = await doUpdateGb({
        id: groupBuy.id, name: gbName.trim(), status: gbStatus, starts_on: gbStart, ends_on: gbEnd,
        admin_fee_usd: Number(gbAdminFee), shipping_fee_usd: Number(gbShipFee),
        shipping_tiers: JSON.stringify(steps.tiers),
        // saved only while the stored steps are still the ones this page loaded
        expected_shipping_tiers: groupBuy.shipping_tiers_json ?? '',
        // faster UPS labels (1790107100): 'off' stops offering one; a base44 campaign sends '' (kept as stored)
        ups_second_day_air_usd: platformOf(groupBuy) === 'base44' ? '' : gbSecondDay.trim() === '' ? 'off' : String(Number(gbSecondDay)),
        ups_next_day_air_usd: platformOf(groupBuy) === 'base44' ? '' : gbNextDay.trim() === '' ? 'off' : String(Number(gbNextDay)),
        // direct ship per order (1790107700): 'off' = per line again; a base44 campaign sends '' (kept as stored)
        direct_ship_over_kits: platformOf(groupBuy) === 'base44' ? '' : gbDirectOver.trim() === '' ? 'off' : String(Number(gbDirectOver)),
        // saved only while the stored size is still the one this page loaded
        expected_direct_ship_over_kits: platformOf(groupBuy) === 'base44' ? '' : directOverOf(groupBuy.direct_ship_over_kits) || 'off',
        // direct ship per line over a product size (1790109700), sent and checked the same way
        direct_ship_line_over_kits: platformOf(groupBuy) === 'base44' ? '' : gbDirectLineOver.trim() === '' ? 'off' : String(Number(gbDirectLineOver)),
        expected_direct_ship_line_over_kits: platformOf(groupBuy) === 'base44' ? '' : directOverOf(groupBuy.direct_ship_line_over_kits) || 'off',
        cash_processor_fee_pct: Number(gbCashPct), reconcile_tolerance_usd: Number(gbTolerance),
        notes: groupBuy.notes || '',
      }) as { id: number | string }[] | { id: number | string } | null;
      reloadGroupBuys();
      const row = Array.isArray(res) ? res[0] : res;
      if (!row) {
        setGbMsg({ ok: false, text: 'Nothing was saved: the shipping steps or a direct-ship size were changed elsewhere since this page loaded. The page now shows them; check them and save again.' });
        return;
      }
      setGbMsg({ ok: true, text: 'Saved.' });
    } catch (e: unknown) {
      setGbMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to save.' });
    } finally {
      setSaving(false);
    }
  };

  if (creating) {
    return (
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">New campaign</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            <Field label="Name" className="col-span-2 sm:col-span-4">
              <Input ref={newNameRef} placeholder="e.g. Mixed Buy #6" value={newName} onChange={e => setNewName(e.target.value)} className="h-9 w-full"
                onKeyDown={e => { if (e.key === 'Enter') createCampaign(); }} />
            </Field>
            <Field label="Admin fee $ / member"><Input inputMode="decimal" value={newAdminFee} onChange={e => setNewAdminFee(e.target.value)} className="h-9 w-full" /></Field>
            <Field label="Shipping fee $ / order"><Input inputMode="decimal" value={newShipFee} onChange={e => setNewShipFee(e.target.value)} className="h-9 w-full" /></Field>
            <Field label="Cash processor fee %"><Input inputMode="decimal" value={newCashPct} onChange={e => setNewCashPct(e.target.value)} className="h-9 w-full" /></Field>
          </div>
          <p className="text-xs text-muted-foreground">It starts as a draft that nobody sees. Dates and the rest can be set once it exists; the next step adds its products.</p>
          {newMsg && <p role="alert" className="text-sm text-amber-300">{newMsg}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={createCampaign} disabled={createBusy || pendingSelect != null || !newName.trim()}>
              {createBusy || pendingSelect != null ? 'Creating…' : 'Create campaign'}
            </Button>
            {groupBuy && <Button size="sm" variant="outline" onClick={onCancelNew} disabled={createBusy || pendingSelect != null}>Cancel</Button>}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!groupBuy) {
    return (
      <Card>
        <CardContent className="pt-4 space-y-2 text-sm">
          <p>No campaign yet.</p>
          <Button size="sm" onClick={onStartNew}>New campaign</Button>
        </CardContent>
      </Card>
    );
  }

  const platform = platformOf(groupBuy);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center justify-between gap-3">
          <span>Campaign details</span>
          <Button size="sm" variant="outline" className="h-7 text-xs font-normal" onClick={onStartNew}>New campaign…</Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="Name" className="col-span-2">
            <Input value={gbName} onChange={e => setGbName(e.target.value)} className="h-9 w-full" />
          </Field>
          <Field label="Starts"><Input type="date" value={gbStart} onChange={e => setGbStart(e.target.value)} className="h-9 w-full" /></Field>
          <Field label="Ends"><Input type="date" value={gbEnd} onChange={e => setGbEnd(e.target.value)} className="h-9 w-full" /></Field>
          {/* p2collective.app charges it once per member per buy; the ordering app charges it on every order */}
          <Field label={platform === 'base44' ? 'Admin fee $ / order' : 'Admin fee $ / member'}><Input inputMode="decimal" value={gbAdminFee} onChange={e => setGbAdminFee(e.target.value)} className="h-9 w-full" /></Field>
          <Field label="Shipping fee $ / order"><Input inputMode="decimal" value={gbShipFee} onChange={e => setGbShipFee(e.target.value)} className="h-9 w-full" /></Field>
          <Field label="Cash processor fee %"><Input inputMode="decimal" value={gbCashPct} onChange={e => setGbCashPct(e.target.value)} className="h-9 w-full" /></Field>
          <Field label="Recon tolerance $"><Input inputMode="decimal" value={gbTolerance} onChange={e => setGbTolerance(e.target.value)} className="h-9 w-full" /></Field>
          <Field label="Status" hint="Only an open campaign takes orders." className="col-span-2">
            <Select value={gbStatus} onValueChange={setGbStatus}>
              <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {platform !== 'base44' && (
          <ShippingSteps baseFee={gbShipFee} drafts={gbTiers} onChange={setGbTiers} conflict={tierConflict}
            onUseSaved={() => { setGbTiers(toDrafts(parseTiers(groupBuy.shipping_tiers_json))); setTierConflict(false); setGbMsg(null); }} />
        )}
        {platform !== 'base44' && (
          <div className="space-y-2">
            <div>
              <h3 className="text-sm font-medium">Faster shipping</h3>
              <p className="text-xs text-muted-foreground">
                What a member pays on top of shipping to have the box sent by UPS 2nd Day Air or Next Day Air. Leave one blank to not offer it.
                Fulfillment marks every order that paid for it in red, and the Ship dialog picks that UPS service.
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Field label="UPS 2nd Day Air +$"><Input inputMode="decimal" placeholder="not offered" value={gbSecondDay} onChange={e => setGbSecondDay(e.target.value)} className="h-9 w-full" /></Field>
              <Field label="UPS Next Day Air +$"><Input inputMode="decimal" placeholder="not offered" value={gbNextDay} onChange={e => setGbNextDay(e.target.value)} className="h-9 w-full" /></Field>
            </div>
          </div>
        )}
        {platform !== 'base44' && (
          <div className="space-y-2">
            <div>
              <h3 className="text-sm font-medium">Direct ship from the vendor</h3>
              <p className="text-xs text-muted-foreground">
                Members may choose direct ship only on lines ticked "Vendor ships direct" in step 2 (never a COA report); the vendor's freight per box is separate and can be $0.
                Both blank: any such line, any quantity, chosen line by line.
                Each product: a line may go direct only when the order has more than that many kits of that product, each line on its own.
                Whole order: one choice for the order, offered once it has more than that many kits of one vendor's direct-ship lines (half kits as half); they then all go direct, and their freight is counted per order, not per line.
                Use one size, not both. A change reaches new orders and edits, never an order already placed.
              </p>
            </div>
            {directConflict && (
              <div role="alert" className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
                <p>A direct-ship size was changed elsewhere while you were editing it: it is now {directOverOf(groupBuy.direct_ship_over_kits) ? `whole order, over ${directOverOf(groupBuy.direct_ship_over_kits)}` : directOverOf(groupBuy.direct_ship_line_over_kits) ? `each product, over ${directOverOf(groupBuy.direct_ship_line_over_kits)}` : 'per line, any quantity'}. Yours is below, unsaved; the campaign is not saved until you pick the saved sizes.</p>
                <Button size="sm" variant="outline" onClick={() => { setGbDirectOver(directOverOf(groupBuy.direct_ship_over_kits)); setGbDirectLineOver(directOverOf(groupBuy.direct_ship_line_over_kits)); setDirectConflict(false); setGbMsg(null); }}>Use the saved sizes</Button>
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Field label="Each product, over kits">
                <Input inputMode="numeric" placeholder="any amount" value={gbDirectLineOver} onChange={e => setGbDirectLineOver(e.target.value)} className="h-9 w-full" />
              </Field>
              <Field label="Whole order, over kits">
                <Input inputMode="numeric" placeholder="per line" value={gbDirectOver} onChange={e => setGbDirectOver(e.target.value)} className="h-9 w-full" />
              </Field>
            </div>
            {gbDirectOver.trim() !== '' && gbDirectLineOver.trim() !== '' ? (
              <p className="text-xs text-amber-300">Pick one: each product, or the whole order. Clear the other before saving.</p>
            ) : directOverOk(gbDirectOver) && gbDirectOver.trim() !== '' ? (
              <p className="text-xs text-muted-foreground">
                An order with more than {Number(gbDirectOver)} kits of one vendor's direct-ship lines may ship them direct; with {Number(gbDirectOver)} or fewer they ship from us.
              </p>
            ) : directOverOk(gbDirectLineOver) && gbDirectLineOver.trim() !== '' ? (
              <p className="text-xs text-muted-foreground">
                A direct-ship line with more than {Number(gbDirectLineOver)} kits in the order may ship direct; with {Number(gbDirectLineOver)} or fewer that line ships from us. Each product counts on its own.
              </p>
            ) : null}
            {directLines != null && (directLines.length === 0 ? (
              <p className="text-xs text-amber-300">
                No line of this buy is ticked "Vendor ships direct" (step 2, edit the line), so no order can ship direct{gbDirectOver.trim() !== '' || gbDirectLineOver.trim() !== '' ? ', whatever the size' : ''}.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Vendor ships direct: {directLines.join(', ')}.</p>
            ))}
          </div>
        )}
        {confirmStatus ? (
          <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
            <p className="font-semibold text-amber-200">Set {groupBuy.name} to "{gbStatus}"?</p>
            <p>It is open now. Leaving "open" means members can no longer place orders{groupBuy.storefront_published ? ' (it stays visible on the storefront as a published campaign)' : ''}. Fees and dates save with it.</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={saving} onClick={() => saveCampaign(true)}>Yes, set {gbStatus}</Button>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => { setConfirmStatus(false); setGbStatus(groupBuy.status); }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 flex-wrap">
            <Button size="sm" onClick={() => saveCampaign()} disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save campaign'}</Button>
            {dirty && <span className="text-xs text-amber-300">Unsaved changes</span>}
            {gbMsg && !dirty && <span role="status" className={`text-sm ${gbMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{gbMsg.text}</span>}
          </div>
        )}
        {gbMsg && dirty && !gbMsg.ok && <p role="alert" className="text-sm text-rose-400">{gbMsg.text}</p>}
        {platform === 'not set up' && (
          <p className="text-xs text-muted-foreground border-t pt-3">
            The steps here set this campaign up on p2collective.app. Taking its orders through the base44 ordering app instead? Link it in{' '}
            <Link to="/products?tab=sync" className="text-cyan-300 hover:underline">Products → Ordering app</Link>. A campaign runs on one of the two, never both.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Shipping by order size (1790106900): steps above the shipping fee. They save
 * with the campaign (Save campaign), and p2collective.app prices them; a base44
 * campaign takes its shipping from base44, so it is never shown this.
 */
function ShippingSteps({ baseFee, drafts, onChange, conflict, onUseSaved }: {
  baseFee: string; drafts: TierDraft[]; onChange: (d: TierDraft[]) => void;
  /** the stored steps changed elsewhere while these were being edited */
  conflict: boolean; onUseSaved: () => void;
}) {
  const set = (i: number, patch: Partial<TierDraft>) => onChange(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const checked = checkSteps(drafts);
  const base = Number(baseFee);
  return (
    <section className="space-y-2 border-t pt-3" aria-labelledby="ship-steps-h">
      <div>
        <h3 id="ship-steps-h" className="text-sm font-medium">Shipping by order size</h3>
        <p className="text-xs text-muted-foreground">
          Every order pays the shipping fee above until it passes a step; an order with more kits than a step pays that step's fee.
          Only kits we ship count: COA reports and vendor-direct lines don't, and half kits count as half.
          A change reaches new orders and edits, never an order already placed.
        </p>
      </div>
      {conflict && (
        <div role="alert" className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
          <p>The shipping steps were changed elsewhere while you were editing them. Yours are below, unsaved; the campaign is not saved until you pick the saved steps.</p>
          <Button size="sm" variant="outline" onClick={onUseSaved}>Use the saved steps</Button>
        </div>
      )}
      {drafts.map((d, i) => (
        <div key={i} className="flex items-end gap-2">
          <Field label="Over kits" className="w-28">
            <Input inputMode="decimal" value={d.over} onChange={e => set(i, { over: e.target.value })} placeholder="30" className="h-9 w-full" aria-label={`Step ${i + 1}: over how many kits`} />
          </Field>
          <Field label="Shipping $" className="w-28">
            <Input inputMode="decimal" value={d.fee} onChange={e => set(i, { fee: e.target.value })} placeholder="20" className="h-9 w-full" aria-label={`Step ${i + 1}: shipping fee`} />
          </Field>
          <Button size="sm" variant="ghost" className="h-9" onClick={() => onChange(drafts.filter((_, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      <div className="flex items-center gap-3 flex-wrap">
        <Button size="sm" variant="outline" disabled={drafts.length >= MAX_TIERS} onClick={() => onChange([...drafts, { over: '', fee: '' }])}>
          {drafts.length === 0 ? 'Add a step' : 'Add another step'}
        </Button>
        {checked.ok && feeOk(baseFee) && (
          <span className="text-xs text-muted-foreground">Members pay {describeShipping(base, checked.tiers)}.</span>
        )}
      </div>
    </section>
  );
}
