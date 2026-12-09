import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import getStorefrontCampaign from '@/actions/storefront/getStorefrontCampaign';
import listStorefrontPaymentOptions from '@/actions/storefront/listStorefrontPaymentOptions';
import setStorefrontCampaignVisibility from '@/actions/storefront/setStorefrontCampaignVisibility';
import listStorefrontTesters from '@/actions/storefront/listStorefrontTesters';
import getStorefrontOrderStats from '@/actions/storefront/getStorefrontOrderStats';
import listStorefrontCoaProducts from '@/actions/storefront/listStorefrontCoaProducts';
import listCampaignProducts from '@/actions/campaign/listCampaignProducts';
import listWallets from '@/actions/financials/listWallets';
import getPnl from '@/actions/financials/getPnl';
import listReceiveAddresses from '@/actions/receiving/listReceiveAddresses';
import { useApp, platformOf } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { AutoImportStatus } from '@/components/AutoImportStatus';
import { SetupSteps } from '@/components/SetupSteps';
import { rows, firstRow } from '@/lib/rows';
import { firstOpenStep, isStepKey, launchChecks, setupSteps, type StepKey, type Visibility } from '@/lib/campaignReadiness';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Globe } from 'lucide-react';
import type { CampaignProduct } from '@/app/pages/products/CampaignProductsPanel';
import { CampaignStep } from './steps/CampaignStep';
import { ProductsStep } from './steps/ProductsStep';
import { StorefrontDetailsStep } from './steps/StorefrontDetailsStep';
import { CampaignMediaCard } from './steps/CampaignMediaCard';
import { PaymentStep } from './steps/PaymentStep';
import { TesterPreviewStep } from './steps/TesterPreviewStep';
import { ReleaseStep } from './steps/ReleaseStep';
import { storefrontUrlOf, type CampaignSettingsRow, type OptionRow, type StatsRow, type TesterRow, type VisibilityControl, type WalletRow } from './steps/types';

/**
 * Campaign Setup: one guided page that takes a group buy from nothing to
 * released on p2collective.app (2026-12-02; Ian: "a lot of jumping around
 * between panels"). Six ordered steps, each done or still to do, each
 * saving on its own through the action it always used, so setup can be
 * left and resumed any day:
 *
 *   1 Campaign · 2 Products · 3 Storefront details · 4 Payment options ·
 *   5 Tester preview · 6 Release to members
 *
 * The page adds NO rule. `src/lib/campaignReadiness.ts` only describes what
 * the database holds; every refusal still comes from the step's own action.
 * The route it walks is hidden → testers → members: "Publish to members"
 * is offered only from tester preview, so a campaign is looked at by the
 * tester list and corrected before any member sees it.
 *
 * A campaign on the base44 ordering app shows step 1 only (its record:
 * name, fees, dates, status); a campaign runs on one platform (1790101100).
 * Orders placed on the storefront come into this app on their own (the
 * auto-import pass) or through Import; nothing here touches the money views.
 */

type AddressRow = { id: number; active: boolean; is_default_ship_from: boolean };
type CoaLineRow = { group_buy_product_id: number; digital: boolean; report_count: string };
type PnlRow = { splits: { party: string; pct: string }[] | null };

export function StorefrontPage() {
  const { groupBuyId, groupBuy, reloadGroupBuys, userName, settings } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  // "+ New campaign…" in the header switcher lands here with ?new=1
  // also when no campaign is selected or the saved selection matches none
  // (an empty list): there is nothing to edit, only one to create
  const creating = searchParams.get('new') === '1' || groupBuyId == null || !groupBuy;
  const enabled = groupBuyId != null && !!groupBuy;

  const [rawCs, csLoading, , reloadCs] = useLoadAction(getStorefrontCampaign, [], { group_buy_id: groupBuyId }, { enabled });
  // rows a campaign switch left in flight belong to the other campaign: dropped
  const cs = rows<CampaignSettingsRow>(rawCs).find(r => Number(r.group_buy_id) === groupBuyId) ?? null;
  const [rawOpts, optsLoading, , reloadOpts] = useLoadAction(listStorefrontPaymentOptions, [], { group_buy_id: groupBuyId }, { enabled });
  const options = rows<OptionRow>(rawOpts).filter(o => o.group_buy_id == null || Number(o.group_buy_id) === groupBuyId);
  const [rawLines, linesLoading, , reloadLines] = useLoadAction(listCampaignProducts, [], { group_buy_id: groupBuyId }, { enabled });
  const lines = rows<CampaignProduct>(rawLines).filter(l => Number(l.group_buy_id) === groupBuyId);
  const [rawWallets, , , reloadWallets] = useLoadAction(listWallets, [], {});
  const wallets = rows<WalletRow>(rawWallets);
  const [rawStats, , , reloadStats] = useLoadAction(getStorefrontOrderStats, [], { group_buy_id: groupBuyId }, { enabled: enabled && !!cs });
  const stats = cs ? rows<StatsRow>(rawStats)[0] ?? null : null;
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

  const hasOrders = useMemo(() => !!stats && Number(stats.unpaid) + Number(stats.payment_submitted) + Number(stats.paid) + Number(stats.cancelled) > 0, [stats]);
  // A campaign is run on ONE ordering platform. One linked to the base44
  // ordering app (external_id) imports from there; setting it up here would
  // flip the Import page to the storefront pull and hide the base44 one for
  // a campaign still being fulfilled. The action refuses too; this keeps the
  // page honest about why. Never true for a campaign already set up here.
  const base44Linked = !!groupBuy?.external_id;
  const base44Only = base44Linked && !cs;
  const activeRails = useMemo(() => [...new Set(options.filter(o => o.active).map(o => o.rail))], [options]);
  const activeOptionCount = options.filter(o => o.active).length;
  const visibility: Visibility = cs?.published ? 'members' : cs?.tester_preview ? 'testers' : 'hidden';

  const readiness = {
    hasCampaign: !!groupBuy && !creating,
    status: groupBuy?.status ?? null,
    base44Only: base44Only && !creating,
    lineCount: creating ? 0 : lines.length,
    hasSettings: !!cs && !creating,
    activeOptionCount: creating ? 0 : activeOptionCount,
    testerCount: testers.length,
    visibility: creating ? 'hidden' as Visibility : visibility,
  };
  const steps = setupSteps(readiness);

  // The open step lives in the URL (?step=payment) so a link can open one.
  // With none named, the page opens on the first step not done, once the
  // loads that decide it are in (an unloaded list is not "none").
  const stepParam = searchParams.get('step');
  const settling = enabled && !creating && (csLoading || optsLoading || linesLoading) && !isStepKey(stepParam);
  const requested = isStepKey(stepParam) && steps.some(s => s.key === stepParam) ? stepParam : null;
  const active: StepKey = creating ? 'campaign' : requested ?? firstOpenStep(steps);
  const goTo = (step: StepKey) => setSearchParams({ step });
  // Once the default is known it is written into the URL, so finishing a
  // step never moves the operator off it (adding the first product line
  // must not jump to the next step while more lines are being added). Not
  // on the very first render: the loads have not started reporting yet.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  useEffect(() => {
    if (!mounted || creating || settling || requested) return;
    setSearchParams({ step: active }, { replace: true });
  }, [mounted, creating, settling, requested, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const startNew = () => setSearchParams({ new: '1' });
  const cancelNew = () => setSearchParams({ step: 'campaign' });

  // ── who sees the campaign: one confirmed action that writes ONLY the two
  // visibility flags — no copy, no settings — so neither a stale page nor a
  // "Save" can carry the other's state across.
  const [doSetVisibility] = useMutateAction(setStorefrontCampaignVisibility);
  const [visConfirm, setVisConfirm] = useState<Visibility | null>(null);
  const [visBusy, setVisBusy] = useState(false);
  const [visMsg, setVisMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { setVisConfirm(null); }, [groupBuyId, visibility, active]);
  useEffect(() => { setVisMsg(null); }, [groupBuyId]);
  const applyVisibility = async (next: Visibility) => {
    if (groupBuyId == null || !cs) return;
    setVisMsg(null);
    setVisBusy(true);
    try {
      const res = await doSetVisibility({ group_buy_id: groupBuyId, state: next, actor: userName }) as { state?: string }[] | null;
      const state = Array.isArray(res) ? res[0]?.state : undefined;
      if (state !== next) setVisMsg({ ok: false, text: 'Refused: nothing changed. Reload the page and try again.' });
      else setVisMsg({ ok: true, text: next === 'members' ? 'Published. Every signed-in member can see it now.'
        : next === 'testers' ? 'In tester preview. The tester list can see it and order; no other member can.'
          : 'Hidden. Nobody sees it on p2collective.app.' });
    } catch (e: unknown) {
      setVisMsg({ ok: false, text: `Refused: ${e instanceof Error ? e.message : 'could not change who sees the campaign.'}` });
    } finally {
      setVisBusy(false);
      setVisConfirm(null);
      reloadCs(); reloadGroupBuys(); reloadStats(); reloadTesters();
    }
  };
  const vis: VisibilityControl = { visibility, confirm: visConfirm, setConfirm: setVisConfirm, busy: visBusy, apply: applyVisibility, message: visMsg };

  // edits typed on a step and not saved: the rail says so, and a change of
  // who sees the campaign says that only what is saved is shown
  const [dirty, setDirty] = useState<{ campaign: boolean; details: boolean }>({ campaign: false, details: false });
  const unsaved = [dirty.campaign ? 'Campaign' : '', dirty.details ? 'Storefront details' : ''].filter(Boolean);

  // the release checklist's "worth checking" lines, read only on the two steps that show or lead to it
  const wantChecks = enabled && !creating && !base44Only && (active === 'release' || active === 'preview');
  const [rawAddresses, addressesLoading] = useLoadAction(listReceiveAddresses, [], {}, { enabled: wantChecks });
  const [rawPnl, pnlLoading] = useLoadAction(getPnl, [], { group_buy_id: groupBuyId }, { enabled: wantChecks });
  const [rawCoa, coaLoading] = useLoadAction(listStorefrontCoaProducts, [], { group_buy_id: groupBuyId }, { enabled: wantChecks });
  const checks = useMemo(() => {
    const splits = firstRow<PnlRow>(rawPnl)?.splits ?? [];
    const coaLines = rows<CoaLineRow>(rawCoa).filter(l => !l.digital);
    return launchChecks({
      ...readiness,
      activeRails,
      hasMoralisKey: !!settings.moralis_api_key,
      hasHeliusKey: !!settings.helius_api_key,
      hasShippoKey: !!settings.shippo_api_key,
      hasDefaultShipFrom: !wantChecks || addressesLoading ? null : rows<AddressRow>(rawAddresses).some(a => a.active && a.is_default_ship_from),
      splitTotalPct: !wantChecks || pnlLoading ? null : splits.reduce((t, s) => t + Number(s.pct || 0), 0),
      linesWithoutCoa: !wantChecks || coaLoading ? null : coaLines.filter(l => Number(l.report_count) === 0).length,
    });
  }, [rawPnl, rawCoa, rawAddresses, addressesLoading, pnlLoading, coaLoading, wantChecks, activeRails, settings, readiness.hasCampaign, readiness.status, readiness.lineCount, readiness.hasSettings, readiness.activeOptionCount, readiness.visibility]); // eslint-disable-line react-hooks/exhaustive-deps

  const storefrontUrl = groupBuyId != null ? storefrontUrlOf(groupBuyId) : '';
  const railSteps = steps.map(s => ({
    key: s.key, label: s.label, done: s.done,
    disabled: creating && s.key !== 'campaign',
    note: s.key === 'campaign' && dirty.campaign ? 'Unsaved changes'
      : s.key === 'details' && dirty.details ? 'Unsaved changes'
        : s.key === 'preview' && visibility === 'testers' && !creating ? 'In preview now'
          : undefined,
  }));
  const activeStep = steps.find(s => s.key === active);
  const needs = !creating ? activeStep?.needs : undefined;
  const show = (key: StepKey) => active === key && !settling;

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <Globe className="h-6 w-6 text-cyan-300" /> Campaign Setup
        </h1>
        {creating ? (
          <p className="text-base mt-2">Setting up: <span className="font-semibold">a new campaign</span></p>
        ) : (
          <p className="text-base mt-2 flex items-center gap-2 flex-wrap">
            <span>Setting up: <span className="font-semibold">{groupBuy?.name}</span></span>
            {groupBuy && <span className="text-xs rounded border px-1.5 py-0.5 text-muted-foreground">{platformOf(groupBuy)}</span>}
            {!base44Only && (
              <span className={`text-xs rounded px-1.5 py-0.5 ${visibility === 'members' ? 'bg-emerald-400/10 text-emerald-300' : visibility === 'testers' ? 'bg-amber-400/10 text-amber-300' : 'bg-slate-400/10 text-slate-300'}`}>
                {visibility === 'members' ? 'Published to members' : visibility === 'testers' ? 'In tester preview: not released' : 'Hidden'}
              </span>
            )}
          </p>
        )}
        <p className="text-sm text-muted-foreground mt-1">
          {base44Only && !creating
            ? 'This campaign takes its orders through the base44 ordering app. Its name, fees, dates and status are edited here; its products and the ordering-app link are on Products.'
            : 'Takes a group buy from nothing to released on p2collective.app, in order. Every step saves on its own, so setup can be left and picked up again. The P² store itself is set up in the P2 Collective Orders app.'}
        </p>
      </div>

      {/* minmax(0,1fr) below lg too: an auto column would grow to the step
          strip's full width and push every card off a phone's screen */}
      <div className="grid gap-4 grid-cols-[minmax(0,1fr)] lg:grid-cols-[15rem_minmax(0,1fr)] items-start">
        <div className="min-w-0 lg:sticky lg:top-4">
          <SetupSteps label="Campaign setup steps" steps={railSteps} active={active} onSelect={goTo} />
        </div>

        <div className="space-y-4 min-w-0">
          {settling && <p className="text-sm text-muted-foreground">Loading this campaign&apos;s setup…</p>}

          {!settling && needs && needs.step !== active && (
            <div role="status" className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm flex items-center justify-between gap-3 flex-wrap">
              <span className="text-amber-200">{needs.text}</span>
              <Button size="sm" variant="outline" onClick={() => goTo(needs.step)}>
                Open {steps.find(s => s.key === needs.step)?.label ?? 'that step'}
              </Button>
            </div>
          )}

          {/* Steps with a form stay mounted while another is open, so a
              half-typed edit survives a look at a different step; the rail
              marks them "Unsaved changes". */}
          <div hidden={!show('campaign')}>
            <CampaignStep
              creating={creating}
              onCreated={() => setSearchParams({ step: 'products' })}
              onStartNew={startNew}
              onCancelNew={cancelNew}
              onDirty={d => setDirty(s => (s.campaign === d ? s : { ...s, campaign: d }))}
              directLines={!enabled || linesLoading ? null : lines.filter(l => l.vendor_ships_direct && !l.digital && !l.is_coa).map(l => l.sku_code)}
            />
            {base44Only && !creating && (
              <Card className="border-amber-400/40 bg-amber-400/5 mt-4">
                <CardContent className="pt-4 text-sm text-amber-200 space-y-1">
                  <p className="font-semibold">{groupBuy?.name} is not a storefront campaign.</p>
                  <p>
                    It runs through the base44 ordering app, and a campaign is run on one platform only: setting it up for p2collective.app would switch its Import page to the storefront pull while it is still being fulfilled from base44. Its product lines and the ordering-app link are on{' '}
                    <Link to="/products" className="underline underline-offset-2">Products</Link>. The storefront is for new campaigns: create the next buy with New campaign above.
                  </p>
                </CardContent>
              </Card>
            )}
          </div>

          {enabled && !creating && !base44Only && groupBuy && groupBuyId != null && (
            <>
              <div hidden={!show('products')}>
                <ProductsStep groupBuyId={groupBuyId} campaign={lines} reloadCampaign={reloadLines} />
              </div>
              <div hidden={!show('details')}>
                <StorefrontDetailsStep
                  groupBuyId={groupBuyId} cs={cs} csLoading={csLoading} hasOrders={hasOrders} base44Linked={base44Linked}
                  onSaved={() => { reloadCs(); reloadGroupBuys(); reloadStats(); }}
                  onDirty={d => setDirty(s => (s.details === d ? s : { ...s, details: d }))}
                />
                <CampaignMediaCard groupBuyId={groupBuyId} hasSettings={!!cs} lines={lines} />
              </div>
              <div hidden={!show('payment')}>
                <PaymentStep groupBuyId={groupBuyId} hasSettings={!!cs} options={options} wallets={wallets} reloadOptions={reloadOpts} reloadWallets={reloadWallets} />
              </div>
              {show('preview') && (
                <TesterPreviewStep
                  groupBuy={groupBuy} hasSettings={!!cs} lineCount={lines.length} activeOptionCount={activeOptionCount} activeRails={activeRails}
                  testers={testers} testersLoading={testersLoading} reloadTesters={reloadTesters}
                  vis={vis} hasOrders={hasOrders} storefrontUrl={storefrontUrl} unsaved={unsaved} goTo={goTo}
                />
              )}
              {show('release') && (
                <ReleaseStep
                  groupBuy={groupBuy} checks={checks} activeRails={activeRails} testers={testers}
                  vis={vis} hasOrders={hasOrders} storefrontUrl={storefrontUrl} unsaved={unsaved} goTo={goTo}
                />
              )}
            </>
          )}

          {!creating && cs && stats && (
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
                    Orders come into Ops on their own every 2 minutes, whether or not Ops is open. Members&apos; progress bars and Paid status move only once an order is imported here. <Link to="/import" className="text-cyan-300 hover:underline">Import</Link> still imports by hand.
                  </p>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
