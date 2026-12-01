import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import getStorefrontCampaign from '@/actions/storefront/getStorefrontCampaign';
import upsertStorefrontCampaign from '@/actions/storefront/upsertStorefrontCampaign';
import listStorefrontPaymentOptions from '@/actions/storefront/listStorefrontPaymentOptions';
import addStorefrontPaymentOption from '@/actions/storefront/addStorefrontPaymentOption';
import setStorefrontPaymentOptionActive from '@/actions/storefront/setStorefrontPaymentOptionActive';
import setStorefrontCampaignVisibility from '@/actions/storefront/setStorefrontCampaignVisibility';
import listStorefrontTesters from '@/actions/storefront/listStorefrontTesters';
import addStorefrontTester from '@/actions/storefront/addStorefrontTester';
import removeStorefrontTester from '@/actions/storefront/removeStorefrontTester';
import getStorefrontOrderStats from '@/actions/storefront/getStorefrontOrderStats';
import listWallets from '@/actions/financials/listWallets';
import { shortAddress } from '@/lib/receivingWallet';
import { useApp, platformOf } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { AutoImportStatus } from '@/components/AutoImportStatus';
import { rows } from '@/lib/rows';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Globe, ExternalLink } from 'lucide-react';

/**
 * Storefront (p2collective.app) publishing for the selected campaign:
 * the storefront code that prefixes order numbers, the member-facing copy,
 * the wallets/handles members may pay on, and who sees it: nobody, the
 * tester list only (1790106300), or every member. Orders placed there
 * come into this app on their own (the auto-import pass: the server every
 * 2 minutes, and every open Ops every 3) or through Import → "Refresh from
 * storefront"; nothing here touches the money views.
 */

type CampaignSettingsRow = {
  group_buy_id: number;
  code: string;
  published: boolean;
  /** shown to the tester list only; never true together with published (1790106300) */
  tester_preview: boolean;
  description_md: string | null;
  payment_instructions_md: string | null;
  near_default_rail: string | null;
  insurance_rate_pct: string;
  next_order_seq: number;
  /** opaque version token (updated_at) handed back on save — a stale page refuses instead of overwriting */
  version: string;
};
type OptionRow = { id: number; rail: string; token: string; address: string; label: string | null; active: boolean; sort: number; orders_using: string; wallet_name: string | null };
type WalletRow = { id: number; name: string; chain: string; address: string | null; active: boolean; is_default: boolean | null };
type TesterRow = { auth_user_id: string; email: string; name: string | null; added_at: string; added_by: string };
type Visibility = 'hidden' | 'testers' | 'members';
type StatsRow = { unpaid: string; payment_submitted: string; paid: string; cancelled: string; not_imported: string; number_collisions: string; last_placed_at: string | null };

const STOREFRONT_ORIGIN = 'https://p2collective.app';
const RAIL_LABEL: Record<string, string> = { eth: 'Ethereum', sol: 'Solana', base: 'Base', cash: 'Cash' };
const CODE_RE = /^[A-Z0-9]{2,8}$/;

export function StorefrontPage() {
  const { groupBuyId, groupBuy, reloadGroupBuys, userName } = useApp();
  const enabled = groupBuyId != null;

  const [rawCs, csLoading, , reloadCs] = useLoadAction(getStorefrontCampaign, [], { group_buy_id: groupBuyId }, { enabled });
  const cs = rows<CampaignSettingsRow>(rawCs)[0] ?? null;
  const [rawOpts, , , reloadOpts] = useLoadAction(listStorefrontPaymentOptions, [], { group_buy_id: groupBuyId }, { enabled });
  const options = rows<OptionRow>(rawOpts);
  const [rawWallets, , , reloadWallets] = useLoadAction(listWallets, [], {});
  const wallets = rows<WalletRow>(rawWallets);
  const [rawStats, , , reloadStats] = useLoadAction(getStorefrontOrderStats, [], { group_buy_id: groupBuyId }, { enabled: enabled && !!cs });
  const stats = rows<StatsRow>(rawStats)[0] ?? null;
  const [rawTesters, testersLoading, , reloadTesters] = useLoadAction(listStorefrontTesters, [], {});
  const testers = rows<TesterRow>(rawTesters);
  // Opening the page asks the auto-import pass for a look at this campaign
  // (its card then says what is new and what waits); every finished look
  // re-reads the counts
  const autoImport = useAutoImport();
  const hasCs = !!cs;
  useEffect(() => {
    if (groupBuyId != null && hasCs) autoImport.runNow(groupBuyId, 'Campaign Setup opened');
  }, [groupBuyId, hasCs]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookVersion = useRef(autoImport.state.version);
  useEffect(() => {
    if (lookVersion.current === autoImport.state.version) return;
    lookVersion.current = autoImport.state.version;
    if (hasCs) reloadStats();
  }, [autoImport.state.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const [doUpsert] = useMutateAction(upsertStorefrontCampaign);
  const [doAddOpt] = useMutateAction(addStorefrontPaymentOption);
  const [doSetActive] = useMutateAction(setStorefrontPaymentOptionActive);
  const [doSetVisibility] = useMutateAction(setStorefrontCampaignVisibility);
  const [doAddTester] = useMutateAction(addStorefrontTester);
  const [doRemoveTester] = useMutateAction(removeStorefrontTester);

  // form mirrors the stored row; re-seeded when the campaign or its row changes
  const [code, setCode] = useState('');
  const [descriptionMd, setDescriptionMd] = useState('');
  const [paymentInstructionsMd, setPaymentInstructionsMd] = useState('');
  const [nearDefaultRail, setNearDefaultRail] = useState('base');
  const [insuranceRatePct, setInsuranceRatePct] = useState('1.27');
  const [saveMsg, setSaveMsg] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setSaveMsg('');
    setCode(cs?.code ?? '');
    setDescriptionMd(cs?.description_md ?? '');
    setPaymentInstructionsMd(cs?.payment_instructions_md ?? '');
    setNearDefaultRail(cs?.near_default_rail ?? 'base');
    setInsuranceRatePct(cs ? String(Number(cs.insurance_rate_pct)) : '1.27');
  }, [groupBuyId, cs?.group_buy_id, cs?.code, cs?.published, cs?.tester_preview, cs?.description_md, cs?.payment_instructions_md, cs?.near_default_rail, cs?.insurance_rate_pct]); // eslint-disable-line react-hooks/exhaustive-deps

  const hasOrders = useMemo(() => !!stats && Number(stats.unpaid) + Number(stats.payment_submitted) + Number(stats.paid) + Number(stats.cancelled) > 0, [stats]);
  // A campaign is run on ONE ordering platform. One linked to the base44
  // ordering app (external_id) imports from there; setting it up here would
  // flip the Import page to the storefront pull and hide the base44 one for
  // a campaign still being fulfilled. The action refuses too; this keeps the
  // page honest about why. Never true for a campaign already set up here.
  const base44Linked = !!groupBuy?.external_id;
  const blocked = base44Linked && !cs;
  const codeOk = CODE_RE.test(code.trim().toUpperCase());
  const activeRails = useMemo(() => new Set(options.filter(o => o.active).map(o => o.rail)), [options]);

  const save = async () => {
    if (groupBuyId == null) return;
    setSaveMsg('');
    if (!codeOk) { setSaveMsg('Code must be 2–8 letters or digits (it prefixes every order number, e.g. 2026-MB6-014).'); return; }
    setSaving(true);
    try {
      // Save never changes the published flag (the action has no such input);
      // it carries the version the page loaded, so a row that moved on since
      // — another admin, another tab — is refused instead of overwritten.
      const res = await doUpsert({
        group_buy_id: groupBuyId,
        code: code.trim().toUpperCase(),
        expected_version: cs?.version ?? '',
        description_md: descriptionMd,
        payment_instructions_md: paymentInstructionsMd,
        near_default_rail: nearDefaultRail === 'none' ? '' : nearDefaultRail,
        insurance_rate_pct: insuranceRatePct.trim(),
      }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) {
        setSaveMsg(base44Linked
          ? 'Refused: this campaign runs through the base44 ordering app. The storefront is for new campaigns — create the next buy under Settings → New campaign and select it in the header.'
          : hasOrders && cs && cs.code !== code.trim().toUpperCase()
            ? 'Refused: the code cannot change once orders carry it.'
            : cs
              ? 'Refused: this campaign\'s setup changed since you loaded it (another admin or tab). Reload the page and reapply your edits.'
              : 'Refused: check the code (2–8 letters or digits), or reload — the campaign may have been set up elsewhere.');
      } else {
        setSaveMsg(cs ? 'Saved.' : 'Saved. Add a payment option below, then publish when ready.');
        reloadCs(); reloadGroupBuys(); reloadStats();
      }
    } catch (e: unknown) {
      setSaveMsg(e instanceof Error ? e.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  // Who sees the campaign is a distinct, confirmed step with its own action
  // that writes ONLY the two visibility flags — no copy, no settings — so
  // neither a stale page nor "Save" can carry the other's state across.
  // hidden → nobody; testers → the tester list only; members → everyone.
  const visibility: Visibility = cs?.published ? 'members' : cs?.tester_preview ? 'testers' : 'hidden';
  const [visConfirm, setVisConfirm] = useState<Visibility | null>(null);
  const [publishing, setPublishing] = useState(false);
  useEffect(() => { setVisConfirm(null); }, [groupBuyId, visibility]);
  const setVisibilityTo = async (next: Visibility) => {
    if (groupBuyId == null || !cs) return;
    setSaveMsg('');
    setPublishing(true);
    try {
      const res = await doSetVisibility({ group_buy_id: groupBuyId, state: next, actor: userName }) as { state?: string }[] | null;
      const state = Array.isArray(res) ? res[0]?.state : undefined;
      if (state !== next) setSaveMsg('Refused: nothing changed. Reload the page and try again.');
      else setSaveMsg(next === 'members' ? 'Published — every signed-in member can see it now.'
        : next === 'testers' ? 'Testers only — the tester list can see it and order; no other member can.'
          : 'Hidden — nobody sees it on p2collective.app.');
    } catch (e: unknown) {
      setSaveMsg(`Refused: ${e instanceof Error ? e.message : 'could not change who sees the campaign.'}`);
    } finally {
      setPublishing(false);
      setVisConfirm(null);
      reloadCs(); reloadGroupBuys(); reloadStats(); reloadTesters();
    }
  };

  // The tester list is one list for every campaign: the members who see a
  // campaign in tester preview. Found by the email of their storefront account.
  const [testerEmail, setTesterEmail] = useState('');
  const [testerBusy, setTesterBusy] = useState(false);
  const [testerMsg, setTesterMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const addTester = async () => {
    const email = testerEmail.trim();
    if (!email) return;
    setTesterBusy(true); setTesterMsg(null);
    try {
      const res = await doAddTester({ email, actor: userName }) as { changed?: boolean }[] | null;
      if (!Array.isArray(res) || res.length === 0) throw new Error('Nothing was added. Reload and try again.');
      setTesterMsg({ ok: true, text: res[0]?.changed ? 'Added.' : 'Already a tester.' });
      setTesterEmail('');
    } catch (e: unknown) {
      setTesterMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to add the tester.' });
    } finally {
      setTesterBusy(false);
      reloadTesters();
    }
  };
  const removeTester = async (t: TesterRow) => {
    setTesterBusy(true); setTesterMsg(null);
    try {
      await doRemoveTester({ auth_user_id: t.auth_user_id, actor: userName });
      setTesterMsg({ ok: true, text: `${t.email} removed.` });
    } catch (e: unknown) {
      setTesterMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to remove the tester.' });
    } finally {
      setTesterBusy(false);
      reloadTesters();
    }
  };

  // retiring an option members were told to pay is confirmed, not a bare switch
  const [retireConfirm, setRetireConfirm] = useState<OptionRow | null>(null);

  // new payment option
  const [optRail, setOptRail] = useState('eth');
  const [optToken, setOptToken] = useState('USDC');
  const [optAddress, setOptAddress] = useState('');
  // a crypto option points at one of our wallets (1790106000): picked from
  // Settings → Receiving wallets, never typed, so a typo can't become "ours"
  const [optWalletId, setOptWalletId] = useState('');
  const [optLabel, setOptLabel] = useState('');
  const [optMsg, setOptMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { setOptToken(optRail === 'cash' ? 'ZELLE' : 'USDC'); setOptWalletId(''); }, [optRail]);
  const railWallets = wallets.filter(w => w.active && w.address && w.chain === optRail);

  const addOption = async () => {
    if (groupBuyId == null || !cs) return;
    setOptMsg(null);
    const cash = optRail === 'cash';
    try {
      const res = await doAddOpt({
        group_buy_id: groupBuyId, rail: optRail, token: optToken,
        address: cash ? optAddress : '', wallet_id: cash ? '' : optWalletId,
        label: optLabel, sort: String(options.length),
      }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) {
        setOptMsg({ ok: false, text: cash ? 'Refused: enter the handle members pay (email, phone or @username) and a method.' : 'Refused: pick one of our wallets (and the token must be USDC or USDT).' });
        return;
      }
      setOptAddress(''); setOptWalletId(''); setOptLabel(''); setOptMsg({ ok: true, text: 'Added.' });
      reloadOpts(); reloadWallets();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to add';
      setOptMsg({ ok: false, text: /unique|duplicate/i.test(msg) ? 'That wallet/handle is already on this campaign (retire and re-add to change its label).' : msg });
    }
  };

  const toggleOption = async (o: OptionRow) => {
    if (groupBuyId == null) return;
    setOptMsg(null);
    try {
      const res = await doSetActive({ id: o.id, group_buy_id: groupBuyId, active: String(!o.active) }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) setOptMsg({ ok: false, text: 'Refused: a campaign that is published or shown to testers must keep one active payment option — add the replacement first, or hide the campaign.' });
      reloadOpts(); reloadWallets();
    } catch (e: unknown) {
      setOptMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to update' });
    }
  };

  if (!enabled) return <div className="p-6 text-sm text-muted-foreground">Pick a campaign first.</div>;

  const storefrontUrl = `${STOREFRONT_ORIGIN}/group-buys/${groupBuyId}`;

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <Globe className="h-6 w-6 text-cyan-300" /> Campaign Setup
        </h1>
        <p className="text-base mt-2">
          Setting up: <span className="font-semibold">{groupBuy?.name ?? '— no campaign selected —'}</span>
          {groupBuy && <span className="ml-2 align-middle text-xs rounded border px-1.5 py-0.5 text-muted-foreground">{platformOf(groupBuy)}</span>}
        </p>
        <p className="text-sm text-muted-foreground mt-1">
          Offers this campaign on p2collective.app: its order-number code, the wallets members pay, and publishing. The campaign comes from the header switcher; a new buy is created under Settings → New campaign. Orders come into Ops on their own every 2 minutes, whether or not Ops is open (Import still imports by hand). The P² store itself is set up in the P2 Collective Orders app.
          {groupBuy && groupBuy.status !== 'open' && (
            <span className="block text-amber-300 mt-0.5">Campaign status is <span className="font-mono">{groupBuy.status}</span> — members can see a published campaign, but only an <span className="font-mono">open</span> one takes orders.</span>
          )}
        </p>
      </div>

      {blocked && (
        <Card className="border-amber-400/40 bg-amber-400/5">
          <CardContent className="pt-4 text-sm text-amber-200 space-y-1">
            <p className="font-semibold">{groupBuy?.name} is not a storefront campaign.</p>
            <p>It runs through the base44 ordering app, and a campaign is run on one platform only: setting it up here would switch its Import page to the storefront pull while it is still being fulfilled from base44. The storefront is for new campaigns — create the next buy under Settings → New campaign, select it in the header, and set it up here.</p>
          </CardContent>
        </Card>
      )}

      {!blocked && <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center justify-between gap-3">
            <span>Publishing</span>
            {visibility !== 'hidden' && (
              <a href={storefrontUrl} target="_blank" rel="noreferrer" className="text-xs font-normal text-cyan-300 hover:underline flex items-center gap-1">
                {storefrontUrl} <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {csLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <div className="space-y-1">
              <Label htmlFor="sf-code">Code</Label>
              <Input id="sf-code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} maxLength={8} placeholder="e.g. MB6" className="font-mono" disabled={hasOrders} />
              <p className="text-xs text-muted-foreground">{hasOrders ? 'Frozen — orders carry it.' : 'Prefixes order numbers: 2026-CODE-001.'}</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sf-desc">Description (members see this under the campaign name)</Label>
              <Textarea id="sf-desc" value={descriptionMd} onChange={e => setDescriptionMd(e.target.value)} rows={3} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sf-pay">Payment instructions (shown on the campaign page above the lines)</Label>
            <Textarea id="sf-pay" value={paymentInstructionsMd} onChange={e => setPaymentInstructionsMd(e.target.value)} rows={3} placeholder="USDC or USDT on Ethereum, Solana or Base. Cash by Zelle, Venmo or PayPal adds the processor fee." />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>NEAR Intents settles to</Label>
              <Select value={nearDefaultRail} onValueChange={setNearDefaultRail}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="eth">Ethereum USDC</SelectItem>
                  <SelectItem value="sol">Solana USDC</SelectItem>
                  <SelectItem value="base">Base USDC</SelectItem>
                  <SelectItem value="none">Not offered</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sf-ins">Insurance rate (% of kits)</Label>
              <Input id="sf-ins" value={insuranceRatePct} onChange={e => setInsuranceRatePct(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" className="font-mono" />
              <p className="text-xs text-muted-foreground">Shippo is $1.27 per $100.</p>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <Button onClick={save} disabled={saving || !codeOk}>{saving ? 'Saving…' : cs ? 'Save' : 'Save campaign setup'}</Button>
            {saveMsg && <span className={`text-sm ${/refused|failed|must|add at least/i.test(saveMsg) ? 'text-rose-400' : 'text-emerald-300'}`}>{saveMsg}</span>}
          </div>
          {cs && (
            <div className="border-t pt-3 space-y-3">
              <p className="text-sm">
                {visibility === 'members' && <span className="text-emerald-300">Published — visible to every signed-in member.</span>}
                {visibility === 'testers' && <span className="text-amber-200">Testers only — {testers.length === 0 ? 'nobody is on the tester list, so nobody sees it' : `visible to ${testers.map(t => t.email).join(', ')}`}. Hidden from every other member.</span>}
                {visibility === 'hidden' && <span className="text-muted-foreground">Hidden — nobody sees it on p2collective.app.</span>}
              </p>
              {visConfirm ? (
                <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
                  {visConfirm === 'members' && (
                    <>
                      <p className="font-semibold text-amber-200">Publish {groupBuy?.name} to every member?</p>
                      <p>
                        It appears at <span className="font-mono text-xs">{storefrontUrl}</span> for every signed-in member, paying on {[...activeRails].map(r => RAIL_LABEL[r] ?? r).join(', ')}.
                        Campaign status is <span className="font-mono">{groupBuy?.status}</span>{groupBuy?.status !== 'open' ? ' — only an open campaign takes orders' : ''}.
                        {hasOrders && visibility === 'testers' ? ' Orders placed while testing stay in this campaign: they keep their numbers and count toward its totals.' : ''}
                      </p>
                    </>
                  )}
                  {visConfirm === 'testers' && (
                    <>
                      <p className="font-semibold text-amber-200">Show {groupBuy?.name} to testers only?</p>
                      <p>
                        {testers.map(t => t.email).join(', ')} will see it at <span className="font-mono text-xs">{storefrontUrl}</span> and can order; no other member sees it anywhere.
                        {visibility === 'members' ? ' It is published now: members lose sight of it at once, and anyone part-way through an order is refused. Orders already placed stay visible and payable to whoever placed them.' : ''}
                        {' '}Orders placed while testing are real: they take order numbers, import into Ops and count in this campaign{groupBuy?.status !== 'open' ? `. Campaign status is ${groupBuy?.status} — only an open campaign takes orders` : ''}.
                      </p>
                    </>
                  )}
                  {visConfirm === 'hidden' && (
                    <>
                      <p className="font-semibold text-amber-200">Hide {groupBuy?.name} from everyone?</p>
                      <p>Nobody sees it on p2collective.app, testers included. Orders already placed stay visible and payable to whoever placed them.</p>
                    </>
                  )}
                  <div className="flex gap-2">
                    <Button size="sm" disabled={publishing} onClick={() => setVisibilityTo(visConfirm)}>
                      {publishing ? 'Working…' : visConfirm === 'members' ? 'Publish to members' : visConfirm === 'testers' ? 'Show to testers only' : 'Hide'}
                    </Button>
                    <Button size="sm" variant="outline" disabled={publishing} onClick={() => setVisConfirm(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 flex-wrap">
                  {visibility !== 'members' && (
                    <Button variant="outline" size="sm" disabled={activeRails.size === 0 || publishing} onClick={() => setVisConfirm('members')}>Publish to members</Button>
                  )}
                  {visibility !== 'testers' && (
                    <Button variant="outline" size="sm" disabled={activeRails.size === 0 || testers.length === 0 || publishing} onClick={() => setVisConfirm('testers')}>Show to testers only</Button>
                  )}
                  {visibility !== 'hidden' && (
                    <Button variant="outline" size="sm" disabled={publishing} onClick={() => setVisConfirm('hidden')}>{visibility === 'members' ? 'Unpublish' : 'Hide from testers'}</Button>
                  )}
                  {visibility !== 'members' && (activeRails.size === 0 || testers.length === 0) && (
                    <span className="text-xs text-muted-foreground">
                      {activeRails.size === 0 ? 'Add an active payment option first.' : 'Add a tester below to show it to testers only.'}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>}

      {!blocked && <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Testers</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Members who see a campaign while it is shown to testers only. One list for every campaign; being on it changes nothing else about the account. A tester is added by the email they sign in to p2collective.app with.
          </p>
          {testersLoading && testers.length === 0 ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : testers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No testers yet.</p>
          ) : (
            <ul className="border rounded divide-y">
              {testers.map(t => (
                <li key={t.auth_user_id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">
                    {t.name && <span>{t.name} · </span>}<span className="font-mono text-xs">{t.email}</span>
                  </span>
                  <Button variant="outline" size="sm" disabled={testerBusy} onClick={() => removeTester(t)}>Remove</Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-2 flex-wrap">
            <div className="space-y-1 grow max-w-sm">
              <Label htmlFor="tester-email">Tester&apos;s p2collective.app email</Label>
              <Input id="tester-email" type="email" value={testerEmail} onChange={e => setTesterEmail(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addTester(); }} placeholder="name@example.com" />
            </div>
            <Button onClick={addTester} disabled={testerBusy || !testerEmail.trim()}>Add tester</Button>
          </div>
          {testerMsg && <p role="status" className={`text-sm ${testerMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{testerMsg.text}</p>}
        </CardContent>
      </Card>}

      {!blocked && <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Payment options</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Wallets and handles members may pay on. Each order's payment is verified against the wallet it was told to pay, so this buy can use its own wallets rather than the defaults. A crypto option is one of our wallets, picked from Settings → Receiving wallets. An option cannot be edited in place — retire it and add the new one, so every order keeps pointing at what it was told to pay. Retired options vanish from unpaid orders and the storefront refuses new claims against them.
          </p>
          {!cs && <p className="text-sm text-amber-300">Set up the storefront (above) before adding payment options.</p>}
          {options.length > 0 && (
            <div className="border rounded overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Rail</TableHead>
                    <TableHead>Token / method</TableHead>
                    <TableHead>Address / handle</TableHead>
                    <TableHead>Label</TableHead>
                    <TableHead className="text-right">Orders</TableHead>
                    <TableHead>Active</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {options.map(o => (
                    <TableRow key={o.id} className={o.active ? '' : 'opacity-60'}>
                      <TableCell>{RAIL_LABEL[o.rail] ?? o.rail}</TableCell>
                      <TableCell className="font-mono text-xs">{o.token}</TableCell>
                      <TableCell className="max-w-[260px]" title={o.address}>
                        {o.wallet_name && <div className="text-xs truncate">{o.wallet_name}</div>}
                        <div className="font-mono text-xs truncate">{o.address}</div>
                      </TableCell>
                      <TableCell>{o.label}</TableCell>
                      <TableCell className="text-right font-mono text-xs">{o.orders_using}</TableCell>
                      <TableCell><Switch checked={o.active} onCheckedChange={() => { if (o.active && Number(o.orders_using) > 0) setRetireConfirm(o); else toggleOption(o); }} aria-label={o.active ? 'Retire' : 'Reinstate'} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {retireConfirm && (
            <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
              <p className="font-semibold text-amber-200">Retire {retireConfirm.label || `${RAIL_LABEL[retireConfirm.rail] ?? retireConfirm.rail} ${retireConfirm.token}`}?</p>
              <p>{retireConfirm.orders_using} order(s) were told to pay this address. Unpaid ones will be shown the remaining options; the storefront refuses new claims against it. Add the replacement first if there is one.</p>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { const o = retireConfirm; setRetireConfirm(null); toggleOption(o); }}>Retire</Button>
                <Button size="sm" variant="outline" onClick={() => setRetireConfirm(null)}>Keep</Button>
              </div>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-[8rem_8rem_1fr_10rem_auto] items-end">
            <div className="space-y-1">
              <Label>Rail</Label>
              <Select value={optRail} onValueChange={setOptRail}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="eth">Ethereum</SelectItem>
                  <SelectItem value="sol">Solana</SelectItem>
                  <SelectItem value="base">Base</SelectItem>
                  <SelectItem value="cash">Cash</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="opt-token">{optRail === 'cash' ? 'Method' : 'Token'}</Label>
              {optRail === 'cash' ? (
                <Select value={optToken} onValueChange={setOptToken}>
                  <SelectTrigger id="opt-token"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ZELLE">Zelle</SelectItem>
                    <SelectItem value="VENMO">Venmo</SelectItem>
                    <SelectItem value="PAYPAL">PayPal</SelectItem>
                  </SelectContent>
                </Select>
              ) : (
                <Select value={optToken} onValueChange={setOptToken}>
                  <SelectTrigger id="opt-token"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="USDC">USDC</SelectItem>
                    <SelectItem value="USDT">USDT</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
            {optRail === 'cash' ? (
              <div className="space-y-1">
                <Label htmlFor="opt-address">Handle (email, phone or @name)</Label>
                <Input id="opt-address" value={optAddress} onChange={e => setOptAddress(e.target.value.trim())} className="font-mono" placeholder="pay@…" />
              </div>
            ) : (
              <div className="space-y-1 min-w-0">
                <Label htmlFor="opt-wallet">Wallet</Label>
                <Select value={optWalletId} onValueChange={setOptWalletId} disabled={railWallets.length === 0}>
                  <SelectTrigger id="opt-wallet" className="min-w-0">
                    <SelectValue placeholder={railWallets.length === 0 ? `No ${RAIL_LABEL[optRail]} wallets` : 'Pick one of our wallets'} />
                  </SelectTrigger>
                  <SelectContent>
                    {railWallets.map(w => (
                      <SelectItem key={w.id} value={String(w.id)}>
                        {w.name}{w.is_default ? ' (default)' : ''} · <span className="font-mono">{shortAddress(w.address!)}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="opt-label">Label (optional)</Label>
              <Input id="opt-label" value={optLabel} onChange={e => setOptLabel(e.target.value)} placeholder="Main wallet" />
            </div>
            <Button onClick={addOption} disabled={!cs || !optToken || (optRail === 'cash' ? !optAddress : !optWalletId)}>Add</Button>
          </div>
          {optRail !== 'cash' && (
            <p className="text-xs text-muted-foreground">
              A buy's own wallet is added once in <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">Settings → Receiving wallets</Link>, then picked here.
              An ETH wallet is added on Base too, so either rail can use it.
            </p>
          )}
          {optMsg && <p role="status" className={`text-sm ${optMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{optMsg.text}</p>}
        </CardContent>
      </Card>}

      {cs && stats && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Orders placed on p2collective.app</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <p>
              <span className="font-mono">{stats.unpaid}</span> unpaid · <span className="font-mono">{stats.payment_submitted}</span> payment submitted · <span className="font-mono">{stats.paid}</span> paid · <span className="font-mono">{stats.cancelled}</span> cancelled
              {stats.last_placed_at && <span className="text-muted-foreground"> · last placed {new Date(stats.last_placed_at).toLocaleString()}</span>}
            </p>
            {Number(stats.number_collisions) > 0 && (
              <p className="text-rose-400">
                {stats.number_collisions} storefront order number(s) coincide with ordering-app orders in this campaign — the import refuses them. This should be impossible (the sequence starts above every existing number); tell the organizers before importing.
              </p>
            )}
            {Number(stats.not_imported) === 0 && (
              <p className="text-muted-foreground">Every live storefront order is imported.</p>
            )}
            <p className="text-xs text-muted-foreground">Next order number: 2026-{cs.code}-{String(cs.next_order_seq).padStart(3, '0')}</p>
            {/* Members' Paid status and progress bars move only once Ops
                holds the order: the auto-import pass brings them in; what
                it leaves for a person is listed here (1790106200) */}
            <div className="border-t pt-2 mt-2">
              <AutoImportStatus groupBuyId={Number(cs.group_buy_id)} notImported={Number(stats.not_imported) || 0} />
              <p className="text-xs text-muted-foreground mt-1">
                Members&apos; progress bars and Paid status move only once an order is imported here. <Link to="/import" className="text-cyan-300 hover:underline">Import</Link> still imports by hand.
              </p>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
