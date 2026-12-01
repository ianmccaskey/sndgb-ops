import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listCampaignProducts from '@/actions/campaign/listCampaignProducts';
import listCampaignProductLinks from '@/actions/products/listCampaignProductLinks';
import listActiveExternalOrders from '@/actions/orders/listActiveExternalOrders';
import cancelDeletedUpstream from '@/actions/orders/cancelDeletedUpstream';
import listImportFailures from '@/actions/orders/listImportFailures';
import resolveImportFailure from '@/actions/orders/resolveImportFailure';
import listImportFailureContext from '@/actions/orders/listImportFailureContext';
import { useApp } from '@/app/AppContext';
import { useImportRunner, importSourceKey, lastResultFor } from '@/app/ImportRunner';
import { useAutoRecon } from '@/app/AutoRecon';
import { AutoReconCard } from '@/components/AutoReconCard';
import { AutoAdoptCard } from '@/components/AutoAdoptCard';
import { useAutoAdopt } from '@/app/AutoAdopt';
import { useAutoImport } from '@/app/AutoImport';
import { AutoImportStatus } from '@/components/AutoImportStatus';
import { rows } from '@/lib/rows';
import { fmtUSD, fmtDateTime } from '@/lib/fmt';
import { parseOrderPaste, ParseResult } from '@/lib/parseOrderImport';
import { B44_DEFAULT_APP_ID, B44Order, b44OrderExists, listB44Orders } from '@/lib/base44';
import { mapB44Orders, MappedOrders } from '@/lib/mapB44Order';
import listStorefrontOrders from '@/actions/storefront/listStorefrontOrders';
import { mapStorefrontOrders, StorefrontOrderRow } from '@/lib/mapStorefrontOrder';
import { AskAssistant } from '@/components/AskAssistant';
import { importFacts, importFailureFacts } from '@/lib/assistant';
import { useAssistantTools } from '@/lib/useAssistantTools';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AlertTriangle, ClipboardPaste, CloudDownload, CheckCircle2, XCircle, Sparkles } from 'lucide-react';

type CampaignProduct = { sku_code: string };
type FailureRow = {
  id: number; order_number: string; message: string; seen_count: string | number;
  first_seen_at: string; last_seen_at: string; resolved_recently: string | number;
};
type ProductLink = { group_buy_id: number | string; external_id: string; sku_code: string };
type LocalExtOrder = { id: number; order_number: string; external_id: string; contact_name: string | null; total_usd: string };

const EMPTY_RESULT: ParseResult = { orders: [], errors: [] };

export function ImportPage() {
  const { groupBuyId, groupBuy, settings, userName } = useApp();
  const [text, setText] = useState('');
  // The import itself runs in the app-level ImportRunner so it survives
  // navigation; this page just starts it and renders its progress. Results
  // render only while the CURRENT parsed input matches the job's content
  // snapshot — editing the paste or re-pulling different data must not show
  // stale green rows under the same order numbers (computed below, after
  // the input is parsed).
  const { job, startImport } = useImportRunner();
  const importing = job.running;
  // read-only assistant over the preview + results (red rows explained,
  // next moves named); tools pinned to this campaign
  const [askOpen, setAskOpen] = useState(false);
  const assistantTools = useAssistantTools(groupBuyId);
  // the pass the runner starts after every finished import
  const autoRecon = useAutoRecon();
  const autoAdopt = useAutoAdopt();
  // the auto-import pass (storefront campaigns): its imports close failures too
  const autoImport = useAutoImport();

  const enabled = groupBuyId != null;
  // The durable failure basin: open failures recorded by past runs (this
  // session's or not) — the whole point is that they survive the next
  // pull and a reload, unlike the in-memory results below.
  // the error slot matters here: a surface promising "failures survive
  // reloads" must never render a load error as the all-clear empty state
  const [rawFailures, , failuresError, reloadFailures] = useLoadAction(listImportFailures, [], { group_buy_id: groupBuyId }, { enabled });
  const failures = rows<FailureRow>(rawFailures);
  const [doResolveFailure] = useMutateAction(resolveImportFailure);
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [failureMsg, setFailureMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // a finished run has just recorded/auto-resolved rows — refresh the basin
  // and drop any stale resolve confirmation from before the run
  useEffect(() => { if (job.finished) { setFailureMsg(null); reloadFailures(); } }, [job.finished]); // eslint-disable-line react-hooks/exhaustive-deps
  // ...and so has every look of the auto-import pass
  const lookVersion = useRef(autoImport.state.version);
  useEffect(() => {
    if (lookVersion.current === autoImport.state.version) return;
    lookVersion.current = autoImport.state.version;
    reloadFailures();
  }, [autoImport.state.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Assistant triage of the failure basin. The evidence (local order and
  // payments, every holder of a named hash, earlier hand resolutions) is
  // loaded at click time — never from a render that may predate a pull —
  // and the dialog opens only once it has landed, so the first question
  // (asked automatically for a single row) never runs on empty facts.
  // Every load is bound to the campaign it was started for: a response that
  // lands after a campaign switch (or after leaving the page) is another
  // campaign's evidence and is dropped, and the dialog renders only while
  // the stored result's campaign is the selected one — never A's failures
  // under B's facts, tools and audit scope.
  const [doLoadTriage] = useMutateAction(listImportFailureContext);
  const [triage, setTriage] = useState<{ loadId: number; gbId: number; rows: Record<string, unknown>[]; openTotal: number; focus: string | null; loadedAt: string } | null>(null);
  // each successful load is its own conversation: the dialog is keyed on
  // this, so reopening never continues a history built on older evidence
  const triageSeq = useRef(0);
  const [triageOpen, setTriageOpen] = useState(false);
  const [triageLoading, setTriageLoading] = useState(false);
  const currentGbRef = useRef(groupBuyId);
  currentGbRef.current = groupBuyId;
  const pageAliveRef = useRef(true);
  useEffect(() => () => { pageAliveRef.current = false; }, []);
  const openTriage = async (focus: string | null) => {
    const gb = groupBuyId;
    if (gb == null || triageLoading) return;
    const stillCurrent = () => pageAliveRef.current && currentGbRef.current === gb;
    setTriageLoading(true);
    setFailureMsg(null);
    try {
      // a row's Ask loads exactly that row's failure (however many are open)
      const loaded = rows<Record<string, unknown>>(await doLoadTriage({ group_buy_id: gb, focus_order: focus ?? '' }));
      if (!stillCurrent()) return;
      if (loaded.length === 0) {
        setFailureMsg({ ok: true, text: focus
          ? `${focus}'s failure is no longer open (it imported clean or was resolved) — nothing to triage.`
          : 'No open import failures right now — nothing to triage.' });
        reloadFailures();
        return;
      }
      const openTotal = Number(loaded[0].open_total ?? loaded.length) || loaded.length;
      setTriage({ loadId: ++triageSeq.current, gbId: gb, rows: loaded, openTotal, focus, loadedAt: new Date().toISOString() });
      setTriageOpen(true);
    } catch (e: unknown) {
      if (stillCurrent()) setFailureMsg({ ok: false, text: `Couldn't load the failure details for the assistant: ${e instanceof Error ? e.message : 'the request failed'} — try again.` });
    } finally {
      if (stillCurrent()) setTriageLoading(false);
    }
  };
  // another campaign's failures must never stay on screen as this one's; a
  // load still pending for the old campaign is discarded on arrival
  useEffect(() => { setTriageOpen(false); setTriage(null); setTriageLoading(false); }, [groupBuyId]);

  const resolveFailure = async (f: FailureRow) => {
    if (resolvingId != null) return;
    if (!window.confirm(`Mark ${f.order_number} resolved? Only do this after addressing the cause — the same failure on a future pull will reopen it.`)) return;
    // optional audit note; cancelling the prompt still resolves (blank note)
    const note = window.prompt('Optional note — what addressed it? (blank is fine)', '') ?? '';
    setResolvingId(f.id);
    setFailureMsg(null);
    try {
      const res = await doResolveFailure({ failure_id: f.id, resolution: note.trim(), actor: userName }) as unknown[] | null;
      // zero rows = already resolved (a clean re-import raced the click) — done either way
      setFailureMsg({ ok: true, text: (Array.isArray(res) && res.length > 0) ? `${f.order_number} resolved.` : `${f.order_number} was already resolved.` });
      reloadFailures();
    } catch (e: unknown) {
      setFailureMsg({ ok: false, text: `Couldn't resolve ${f.order_number}: ${e instanceof Error ? e.message : 'the request failed'} — try again.` });
    } finally {
      setResolvingId(null);
    }
  };
  // A campaign set up on the storefront (p2collective.app) pulls its orders
  // from our own database instead of the ordering app. Preview and import
  // below are identical; only the source differs — and the base44-only
  // machinery (token, external ids, deleted-upstream diff) stays off.
  const sfMode = !!groupBuy?.storefront_code;
  // Paste input is a base44/manual path only. In storefront mode it is hidden,
  // so it must also be INERT: a paste left over from another campaign would
  // otherwise keep overriding the storefront pull with rows nobody can see.
  // pasteText is what every derived value reads; the state itself is cleared
  // on entering storefront mode and on every campaign switch.
  const pasteText = sfMode ? '' : text;
  useEffect(() => { setText(''); }, [groupBuyId, sfMode]);
  const [rawSf, sfLoading, sfError, reloadSf] = useLoadAction(listStorefrontOrders, [], { group_buy_id: groupBuyId }, { enabled: enabled && sfMode });
  // a read that failed is not an empty campaign: map nothing (so nothing
  // imports and no "0 orders" shows) and say so beside the Refresh button
  const sfFailed = sfMode && sfError != null && !sfLoading;
  const sfMapped = useMemo<MappedOrders | null>(
    () => (sfMode && !sfFailed ? mapStorefrontOrders(rows<StorefrontOrderRow>(rawSf)) : null),
    [sfMode, sfFailed, rawSf],
  );
  const [rawProducts] = useLoadAction(listCampaignProducts, [], { group_buy_id: groupBuyId }, { enabled });
  const campaignSkus = useMemo(
    () => new Set(rows<CampaignProduct>(rawProducts).map(p => p.sku_code)),
    [rawProducts],
  );
  // Pulled items map through THIS campaign's ordering-app product links:
  // base44 keeps a separate Product record per group buy, so one id per
  // product could only ever be right for one campaign (1790101900).
  const [rawLinks, catalogLoading] = useLoadAction(listCampaignProductLinks, [], { group_buy_id: groupBuyId }, { enabled });
  const skuByExternalId = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of rows<ProductLink>(rawLinks)) {
      // a response still in flight from before a campaign switch carries
      // the previous campaign's links — never map with those
      if (Number(l.group_buy_id) === groupBuyId && l.external_id) m.set(l.external_id, l.sku_code);
    }
    return m;
  }, [rawLinks, groupBuyId]);

  const [doCancelDeleted] = useMutateAction(cancelDeletedUpstream);
  const [rawLocalExt, , , reloadLocalExt] = useLoadAction(
    listActiveExternalOrders,
    [],
    { group_buy_id: groupBuyId, gb_external_id: groupBuy?.external_id || '' },
    { enabled: enabled && !!groupBuy?.external_id },
  );

  // Ordering-app pull — same preview/import flow as paste, different source.
  const cfg = useMemo(() => ({
    appId: settings.base44_app_id || B44_DEFAULT_APP_ID,
    token: settings.base44_token || '',
  }), [settings.base44_app_id, settings.base44_token]);
  const canPull = !sfMode && !!cfg.token && !!groupBuy?.external_id;
  // Raw pulled orders stay bound to their FULL source identity — the local
  // campaign AND the ordering-app source that produced them (app id, external
  // campaign id, token). The snapshot goes inert the moment any of those
  // change (campaign relinked, settings edited), so a stale set can never
  // drive the deleted-upstream diff against a different source.
  const [pulled, setPulled] = useState<{ forGroupBuyId: number; appId: string; gbExternalId: string; token: string; orders: B44Order[] } | null>(null);
  const [pulling, setPulling] = useState(false);
  const [pullError, setPullError] = useState('');

  const pull = async () => {
    if (!canPull || !groupBuy?.external_id || groupBuyId == null) return;
    const source = { forGroupBuyId: groupBuyId, appId: cfg.appId, gbExternalId: groupBuy.external_id, token: cfg.token };
    setPulling(true); setPullError('');
    try {
      const orders = await listB44Orders(cfg, source.gbExternalId);
      setPulled({ ...source, orders });
      setText('');
    } catch (e: unknown) {
      setPullError(e instanceof Error ? e.message : 'Failed to pull orders');
    } finally {
      setPulling(false);
    }
  };

  // Snapshot is only usable while its source identity still matches the
  // current one — everything below consumes pulledFresh, never pulled.
  const pulledFresh = useMemo(
    () => (pulled
      && pulled.forGroupBuyId === groupBuyId
      && pulled.appId === cfg.appId
      && pulled.gbExternalId === (groupBuy?.external_id || '')
      && pulled.token === cfg.token
      ? pulled : null),
    [pulled, groupBuyId, cfg.appId, cfg.token, groupBuy?.external_id],
  );

  // Pull automatically once per campaign, only after the catalog has loaded —
  // the identity mapping is meaningless against an unloaded catalog.
  const autoPulledFor = useRef<number | null>(null);
  // A source change (relinked campaign, edited settings) invalidates the
  // snapshot above — also re-arm the auto-pull so a fresh one replaces it.
  useEffect(() => { autoPulledFor.current = null; }, [cfg.appId, cfg.token, groupBuy?.external_id]);
  useEffect(() => {
    if (canPull && !catalogLoading && groupBuyId != null && autoPulledFor.current !== groupBuyId) {
      autoPulledFor.current = groupBuyId;
      pull();
    }
  }, [canPull, catalogLoading, groupBuyId, cfg, groupBuy?.external_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pulledMapped = useMemo<MappedOrders | null>(
    () => (sfMode ? sfMapped : pulledFresh ? mapB44Orders(pulledFresh.orders, skuByExternalId) : null),
    [sfMode, sfMapped, pulledFresh, skuByExternalId],
  );

  const parsed = useMemo(
    () => (pasteText.trim() !== '' ? parseOrderPaste(pasteText) : pulledMapped ?? EMPTY_RESULT),
    [pasteText, pulledMapped],
  );

  // Pre-flight: every SKU in every order must exist as a campaign product,
  // otherwise line items would silently vanish at insert time.
  const skuProblems = useMemo(() => {
    const missing = new Map<string, string[]>();
    for (const o of parsed.orders) {
      for (const it of o.items) {
        if (!campaignSkus.has(it.sku)) {
          missing.set(it.sku, [...(missing.get(it.sku) || []), o.orderNumber]);
        }
      }
    }
    return missing;
  }, [parsed, campaignSkus]);

  // Upstream cancellations only apply when the pulled set is the active source.
  const cancellations = pasteText.trim() === '' && pulledMapped ? pulledMapped.cancellations : [];
  // Rejected claims to release first — from every pulled row, including the
  // ones the validator skipped (they still produced no order, but their
  // stale local hash must not block the orders that do import).
  const releases = pasteText.trim() === '' && pulledMapped ? (pulledMapped.releases ?? []) : [];

  // Orders DELETED upstream never appear in the pull at all (deletion has no
  // status), so they'd linger locally in demand/revenue forever. Diff the
  // pulled ids against active local orders that came from the ordering app.
  // Guards against false positives: only for a completed pull (listB44Orders
  // throws on any page error, so a returned set is fully paginated), only for
  // the campaign it was pulled for, only while the pull is the active source,
  // and never when the pull came back empty — an empty set alongside existing
  // local orders means a broken filter/token, not a mass deletion.
  const [deletedResults, setDeletedResults] = useState<Map<number, { busy?: boolean; ok?: boolean; message?: string }>>(new Map());
  useEffect(() => { setDeletedResults(new Map()); }, [groupBuyId, pulled]);
  const missingUpstream = useMemo<LocalExtOrder[]>(() => {
    if (pasteText.trim() !== '' || !pulledFresh || pulledFresh.orders.length === 0) return [];
    const pulledIds = new Set(pulledFresh.orders.map(o => o.id));
    return rows<LocalExtOrder>(rawLocalExt).filter(o => !pulledIds.has(o.external_id));
  }, [pasteText, pulledFresh, rawLocalExt]);

  // Cancelling is a human call (per-order click): a vanished id USUALLY means
  // deleted upstream, but the operator confirms. Cancelled orders drop out of
  // demand, recon, and P&L (views exclude them); the note records why.
  const markDeletedUpstream = async (m: LocalExtOrder) => {
    // Inert snapshot (source changed since the flag was computed) — refuse.
    if (!pulledFresh) return;
    setDeletedResults(prev => new Map(prev).set(m.id, { busy: true }));
    try {
      // The pulled snapshot that flagged this row may be stale — re-check the
      // specific order at click time. Only a definitive not-found proceeds;
      // auth/network errors throw and abort the cancel.
      if (await b44OrderExists(cfg, m.external_id)) {
        setDeletedResults(prev => new Map(prev).set(m.id, { ok: false, message: 'Still exists in the ordering app — pull again to refresh this list.' }));
        return;
      }
      const ts = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC]`;
      // One atomic action: status + note + audit land together or not at all,
      // and a retry against an already-cancelled order writes nothing twice.
      const res = await doCancelDeleted({
        order_id: m.id,
        group_buy_id: groupBuyId,
        gb_external_id: pulledFresh.gbExternalId,
        note: `${ts} marked cancelled: order no longer exists in the ordering app (deleted upstream).`,
        actor: userName,
        external_id: m.external_id,
      }) as { id: number }[] | { id: number } | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      setDeletedResults(prev => new Map(prev).set(m.id, { ok: true, message: touched ? 'marked cancelled' : 'already cancelled' }));
      reloadLocalExt();
    } catch (e: unknown) {
      setDeletedResults(prev => new Map(prev).set(m.id, { ok: false, message: e instanceof Error ? e.message : 'Failed to cancel' }));
    }
  };

  const statusCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of parsed.orders) {
      const s = o.status || 'unknown';
      m.set(s, (m.get(s) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [parsed]);

  const sourceKey = useMemo(
    () => (groupBuyId == null ? null : importSourceKey({ groupBuyId, orders: parsed.orders, cancellations, releases })),
    [groupBuyId, parsed.orders, cancellations, releases],
  );
  const results = sourceKey != null && job.sourceKey === sourceKey ? job.results : [];

  const canImport = enabled && (parsed.orders.length > 0 || cancellations.length > 0 || releases.length > 0) && skuProblems.size === 0 && !importing;
  // Results with no row in the preview: releases for rows the validator
  // skipped, and the abort marker. They would otherwise exist only as a count
  // in the floating widget.
  const prePassResults = results.filter(r => !parsed.orders.some(o => o.orderNumber === r.orderNumber) && !cancellations.some(c => c.orderNumber === r.orderNumber));

  const runImport = () => {
    if (!canImport || groupBuyId == null) return;
    // Hands the validated set to the app-level runner and returns
    // immediately — progress renders below and in the floating widget.
    startImport({ groupBuyId, orders: parsed.orders, cancellations, releases });
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <ClipboardPaste className="h-6 w-6 text-cyan-300" /> Import Orders
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {sfMode ? (
            <>Orders for <span className="font-medium">{groupBuy?.name}</span> come only from the storefront (p2collective.app, code <span className="font-mono">{groupBuy?.storefront_code}</span>).
            Ops imports them on its own every 2 minutes, on the server, whether or not anyone has Ops open; here you can still pull and import by hand. Re-importing the same orders is safe — they update in place, they don't duplicate.</>
          ) : (
            <>Orders for <span className="font-medium">{groupBuy?.name}</span> pull straight from the ordering app;
            the paste box below stays as a fallback. Re-importing the same orders is safe — they update in place, they don't duplicate.</>
          )}
        </p>
      </div>

      {/* what the auto-reconcile pass did with the hashes this run imported —
          shown while the campaign matches the run it followed */}
      {groupBuyId != null && autoRecon.state.groupBuyId === groupBuyId && autoRecon.state.trigger === 'after import'
        && (autoRecon.state.running || autoRecon.state.summary != null || autoRecon.state.error != null) && (
        <AutoReconCard state={autoRecon.state} />
      )}
      {/* and what the ordering-app shipments pass pulled down after the pull */}
      {groupBuyId != null && autoAdopt.state.groupBuyId === groupBuyId && autoAdopt.state.trigger === 'after import'
        && (autoAdopt.state.running || autoAdopt.state.summary != null || autoAdopt.state.error != null) && (
        <AutoAdoptCard state={autoAdopt.state} />
      )}

      {/* the auto-import pass: last import, and what it left for a person */}
      {sfMode && groupBuyId != null && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Automatic import</CardTitle></CardHeader>
          <CardContent><AutoImportStatus groupBuyId={groupBuyId} /></CardContent>
        </Card>
      )}

      {(failures.length > 0 || failureMsg || failuresError) && (
        <Card className={failures.length > 0 ? 'border-rose-400/40' : failuresError != null ? 'border-amber-400/40' : undefined}>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base flex items-center gap-2">
                {/* a load error must out-rank "all clear" — hidden failures
                    may exist, and green chrome would say the opposite */}
                {failures.length > 0
                  ? <XCircle className="w-4 h-4 text-rose-400" />
                  : failuresError != null
                    ? <AlertTriangle className="w-4 h-4 text-amber-300" />
                    : <CheckCircle2 className="w-4 h-4 text-emerald-300" />}
                Import failures — {failures.length > 0 ? `${failures.length} open` : failuresError != null ? "couldn't load" : 'all clear'}
              </CardTitle>
              {failures.length > 0 && groupBuyId != null && (
                <Button size="sm" variant="outline" className="h-7 text-xs gap-1" disabled={triageLoading} onClick={() => openTriage(null)}>
                  <Sparkles className="h-3.5 w-3.5 text-cyan-300" /> {triageLoading ? 'Loading details…' : 'Triage with assistant'}
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Failed rows from every run land here and stay until addressed — they survive re-pulls and reloads.
              A row closes itself when its order later imports clean{Number(failures[0]?.resolved_recently ?? 0) > 0 ? ` (${failures[0].resolved_recently} closed in the last 7 days)` : ''}; Resolve closes it by hand,
              but a row whose cause is still in the source data reopens on the next pull.
            </p>
          </CardHeader>
          <CardContent className="space-y-2 max-h-60 overflow-y-auto">
            {failuresError != null && (
              <p className="text-xs text-amber-300 flex items-center gap-2 flex-wrap">
                Couldn't load open import failures — there may be open ones not shown.
                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => reloadFailures()}>Retry</Button>
              </p>
            )}
            {failures.map(f => (
              // phone width: the message takes its own full-width line under
              // the order number and controls instead of being squeezed
              <div key={f.id} className="flex flex-wrap sm:flex-nowrap items-start gap-x-2 gap-y-1 text-sm">
                <span className="font-mono text-xs pt-0.5 whitespace-nowrap">{f.order_number}</span>
                <span className="text-xs text-rose-300 min-w-0 break-words order-last basis-full sm:order-none sm:flex-1">{f.message}</span>
                <span className={`text-[11px] whitespace-nowrap pt-0.5 ml-auto sm:ml-0 ${Number(f.seen_count) > 2 ? 'text-amber-300' : 'text-muted-foreground'}`}
                  title={`First seen ${fmtDateTime(f.first_seen_at)}, last ${fmtDateTime(f.last_seen_at)}`}>
                  {Number(f.seen_count) > 1 ? `×${f.seen_count} · since ${fmtDateTime(f.first_seen_at)}` : fmtDateTime(f.last_seen_at)}
                </span>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] shrink-0 gap-1"
                  disabled={triageLoading || groupBuyId == null}
                  title={`Ask the assistant why ${f.order_number} failed and what to do`}
                  onClick={() => openTriage(f.order_number)}>
                  <Sparkles className="h-3 w-3 text-cyan-300" /> Ask
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px] shrink-0"
                  disabled={resolvingId != null}
                  onClick={() => resolveFailure(f)}>
                  {resolvingId === f.id ? 'Resolving…' : 'Resolve'}
                </Button>
              </div>
            ))}
            {failures.length === 0 && failuresError == null && <p className="text-sm text-emerald-300">No open import failures.</p>}
            {failureMsg && <p className={`text-xs ${failureMsg.ok ? 'text-muted-foreground' : 'text-rose-400'}`}>{failureMsg.text}</p>}
          </CardContent>
        </Card>
      )}

      {/* outside the card: the card unmounts when its last failure closes,
          and an answer being read must not vanish with it */}
      {groupBuyId != null && triage && triage.gbId === groupBuyId && (
        <AskAssistant
          // remount per load: fresh history on fresh evidence, and an answer
          // still in flight from the previous load is dropped on unmount
          key={triage.loadId}
          open={triageOpen}
          onClose={() => setTriageOpen(false)}
          title={triage.focus ? `Triage ${triage.focus}` : 'Triage import failures'}
          context={{
            kind: 'import_failures',
            label: triage.focus
              ? `the import failure on ${triage.focus} in ${groupBuy?.name ?? 'campaign'} (details loaded ${fmtDateTime(triage.loadedAt)})`
              : `${triage.openTotal} open import failure(s) in ${groupBuy?.name ?? 'campaign'}${triage.rows.length < triage.openTotal ? ` — the oldest ${triage.rows.length} included` : ''} (details loaded ${fmtDateTime(triage.loadedAt)})`,
            facts: importFailureFacts({ campaign: groupBuy, failures: triage.rows, focusOrder: triage.focus, openTotal: triage.openTotal }),
          }}
          tools={assistantTools}
          scope={{ table: 'group_buys', rowPk: triage.gbId }}
          initialQuestion={triage.focus
            ? `Triage ${triage.focus}: what caused this failure, whose payment is it if a hash is involved, and exactly what should I do so it does not come back on the next pull?`
            : undefined}
          suggestions={triage.focus ? [] : [
            'Triage every open failure: the cause, which side is wrong, and the fix',
            'Which of these will come back on the next pull even if I resolve them?',
            'Which failures are just transient connection errors I can re-pull?',
          ]}
        />
      )}

      <Card>
        <CardContent className="pt-4 space-y-2">
          <div className="flex items-center gap-3 flex-wrap">
            {sfMode ? (
              <Button size="sm" onClick={() => reloadSf()} disabled={sfLoading}>
                <CloudDownload className="w-4 h-4 mr-1" />
                {sfLoading ? 'Loading…' : 'Refresh from storefront'}
              </Button>
            ) : (
              <Button size="sm" onClick={pull} disabled={!canPull || pulling}>
                <CloudDownload className="w-4 h-4 mr-1" />
                {pulling ? 'Pulling…' : 'Pull from ordering app'}
              </Button>
            )}
            {!sfMode && !canPull && (
              <p className="text-sm text-muted-foreground">
                Needs the ordering-app JWT (Settings) and a linked campaign (Products → Ordering app).
              </p>
            )}
            {sfFailed && (
              <p className="text-sm text-rose-400">
                Couldn&apos;t read the storefront&apos;s orders, so nothing is shown or imported. Press Refresh from storefront to try again.
              </p>
            )}
            {pulledMapped && pasteText.trim() === '' && !pulling && !sfLoading && (
              <p className="text-sm text-muted-foreground">
                {pulledMapped.orders.length} orders {sfMode ? 'on the storefront' : 'pulled from the ordering app'}
                {pulledMapped.cancellations.length > 0 ? `, ${pulledMapped.cancellations.length} upstream cancellation(s)` : ''}
                {pulledMapped.errors.length > 0 ? `, ${pulledMapped.errors.length} skipped` : ''}.
                {statusCounts.length > 0 && (
                  <span className="block text-xs mt-0.5">
                    Source statuses: {statusCounts.map(([s, n]) => `${s}: ${n}`).join(', ')}
                  </span>
                )}
              </p>
            )}
          </div>
          {pullError && <p className="text-sm text-rose-400">{pullError}</p>}
        </CardContent>
      </Card>

      {sfMode ? (
        // a storefront campaign takes orders from the storefront only: a pasted
        // row would carry another source, which the database refuses (1790101100)
        <p className="text-xs text-muted-foreground">Paste import is off for a storefront campaign — its orders come only from p2collective.app.</p>
      ) : (
        <Textarea
          placeholder="Or paste order rows here (overrides the pulled set while non-empty)…"
          value={text}
          onChange={e => setText(e.target.value)}
          rows={6}
          className="font-mono text-xs"
        />
      )}

      {(pasteText.trim() !== '' || pulledMapped) && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base">
                Preview — {parsed.orders.length} orders parsed
                {parsed.errors.length > 0 && <span className="text-rose-400">, {parsed.errors.length} rows rejected</span>}
              </CardTitle>
              {groupBuyId != null && (
                <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => setAskOpen(true)}>
                  <Sparkles className="h-3.5 w-3.5 text-cyan-300" /> Explain these results
                </Button>
              )}
            </div>
            {groupBuyId != null && (
              <AskAssistant
                open={askOpen}
                onClose={() => setAskOpen(false)}
                title="Explain this import"
                context={{
                  kind: 'import',
                  label: `import preview for ${groupBuy?.name ?? 'campaign'}: ${parsed.orders.length} orders, ${parsed.errors.length} rejected, ${cancellations.length} cancellations, ${missingUpstream.length} deleted-upstream, ${results.length} results${job.finished ? ' (run finished)' : ''}`,
                  facts: importFacts({
                    campaign: groupBuy,
                    orders: parsed.orders,
                    errors: parsed.errors,
                    cancellations,
                    conflicts: (pasteText.trim() === '' && pulledMapped?.conflicts) || [],
                    missingUpstream,
                    results,
                  }),
                }}
                tools={assistantTools}
                scope={{ table: 'group_buys', rowPk: groupBuyId }}
                suggestions={[
                  'Summarize the red rows and what I need to do for each',
                  'Which orders need a payment rejected, and on which order?',
                  'What does "deleted upstream" mean here, and what does Mark cancelled do?',
                ]}
              />
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {parsed.errors.length > 0 && (
              <div className="rounded border border-rose-400/40 bg-rose-400/10 p-2 text-sm text-rose-300 space-y-1">
                {parsed.errors.map((e, i) => (
                  <div key={i}><span className="font-mono">line {e.line}</span>: {e.reason} — <span className="font-mono text-xs">{e.text}</span></div>
                ))}
              </div>
            )}
            {cancellations.length > 0 && (
              <div className="rounded border border-orange-400/40 bg-orange-400/10 p-2 text-sm text-orange-300 space-y-1">
                <p className="font-semibold">Cancelled{sfMode ? ' on the storefront' : '/refunded upstream'} — importing will update their local status (views already exclude them from demand and revenue):</p>
                {cancellations.map(c => {
                  const res = lastResultFor(results, c.orderNumber);
                  return (
                    <div key={c.orderNumber}>
                      <span className="font-mono">{c.orderNumber}</span> → {c.status} <span className="text-xs">({c.sourceStatus})</span>
                      {res && <span className={`text-xs ml-2 ${res.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{res.message}</span>}
                    </div>
                  );
                })}
              </div>
            )}
            {pulledMapped?.conflicts && pulledMapped.conflicts.length > 0 && pasteText.trim() === '' && (
              <div className="rounded border border-amber-400/40 bg-amber-400/5 p-2 text-sm text-amber-200 space-y-1">
                <p className="font-semibold">One transaction claimed by several orders — this app keeps it on one; the others import short (red row naming the holder) and get a dated admin-note line so reconciliation can reject the wrong claim:</p>
                {pulledMapped.conflicts.map(c => (
                  <div key={c.txHash}><span className="font-mono text-xs">{c.txHash.slice(0, 10)}…{c.txHash.slice(-6)}</span> — {c.orderNumbers.join(', ')}</div>
                ))}
              </div>
            )}
            {missingUpstream.length > 0 && (
              <div className="rounded border border-rose-400/40 bg-rose-400/10 p-2 text-sm text-rose-300 space-y-1">
                <p className="font-semibold">
                  Deleted upstream? — {missingUpstream.length} active local order(s) no longer exist in the ordering app.
                  Review each and mark cancelled if the deletion was intentional (drops it from demand, reconciliation, and P&L):
                </p>
                {missingUpstream.map(m => {
                  const r = deletedResults.get(m.id);
                  return (
                    <div key={m.id} className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono">{m.order_number}</span>
                      <span>{m.contact_name}</span>
                      <span className="text-xs">{fmtUSD(Number(m.total_usd))}</span>
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={r?.busy || r?.ok} onClick={() => markDeletedUpstream(m)}>
                        {r?.busy ? 'Cancelling…' : 'Mark cancelled'}
                      </Button>
                      {r?.message && <span className={`text-xs ${r.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{r.message}</span>}
                    </div>
                  );
                })}
              </div>
            )}
            {skuProblems.size > 0 && (
              <div className="rounded border border-amber-400/40 bg-amber-400/5 p-2 text-sm text-amber-200">
                <p className="font-semibold">Unknown SKUs — add these as campaign products first (Products page):</p>
                {[...skuProblems.entries()].map(([sku, ords]) => (
                  <div key={sku}><span className="font-mono">{sku}</span> — in {ords.length} order(s): {ords.slice(0, 5).join(', ')}{ords.length > 5 ? '…' : ''}</div>
                ))}
              </div>
            )}
            {prePassResults.length > 0 && (
              <div className="rounded border p-2 text-sm space-y-1">
                <p className="font-semibold">Run notes — rows with no order below (skipped rows whose stale claims were released, an abort, or the end-of-run failure auto-resolve summary):</p>
                {prePassResults.map((r, i) => (
                  <div key={i} className={r.ok ? 'text-emerald-300' : 'text-rose-400'}><span className="font-mono">{r.orderNumber}</span> — {r.message}</div>
                ))}
              </div>
            )}
            <div className="border rounded overflow-x-auto max-h-96 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order #</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Rail</TableHead>
                    <TableHead>Items</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead>Tx refs</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parsed.orders.map(o => {
                    const res = lastResultFor(results, o.orderNumber);
                    return (
                      <TableRow key={o.orderNumber}>
                        <TableCell className="font-medium">{o.orderNumber}</TableCell>
                        <TableCell>{o.customerName}</TableCell>
                        <TableCell>{o.paymentRail}</TableCell>
                        <TableCell className="text-xs max-w-[220px] truncate">
                          {o.items.map(i => `${i.sku} (${i.qty})${i.directShip ? ' · direct' : ''}`).join('; ')}
                        </TableCell>
                        <TableCell className="text-right">{fmtUSD(o.total)}</TableCell>
                        <TableCell className="text-center">{o.payments.length}</TableCell>
                        <TableCell>
                          {res && (res.ok
                            ? <span className="text-emerald-300 text-xs flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />{res.message}</span>
                            : <span className="text-rose-400 text-xs flex items-center gap-1"><XCircle className="w-3.5 h-3.5" />{res.message}</span>)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <Button onClick={runImport} disabled={!canImport}>
              {importing
                ? (job.waiting ? 'Waiting…' : `Importing… (${results.filter(r => r.orderNumber !== '—').length}/${job.total})`)
                : `Import ${parsed.orders.length} orders${cancellations.length > 0 ? ` + apply ${cancellations.length} cancellation(s)` : ''}`}
            </Button>
            {/* a run waiting for another import of this campaign (this tab's
                pass, another tab, another operator), or one that never started */}
            {job.forGroupBuyId === groupBuyId && (job.waiting || job.refused) && (
              <p className={`text-sm ${job.refused ? 'text-rose-400' : 'text-muted-foreground'}`}>{job.refused ?? job.waiting}</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
