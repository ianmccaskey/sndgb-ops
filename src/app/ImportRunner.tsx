import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutateAction } from '@uibakery/data';
import importUpsertOrder from '@/actions/orders/importUpsertOrder';
import upsertOrderItem from '@/actions/orders/upsertOrderItem';
import deleteOrderItemsNotIn from '@/actions/orders/deleteOrderItemsNotIn';
import importPayments from '@/actions/orders/importPayments';
import noteStorefrontClaimConflict from '@/actions/storefront/noteStorefrontClaimConflict';
import syncStorefrontMemberCredit from '@/actions/storefront/syncStorefrontMemberCredit';
import syncStorefrontRejectedClaims from '@/actions/storefront/syncStorefrontRejectedClaims';
import releaseCancelledStorefrontClaims from '@/actions/storefront/releaseCancelledStorefrontClaims';
import recordStorefrontImportDigests from '@/actions/storefront/recordStorefrontImportDigests';
import cancelStorefrontOrderUnlessMoney from '@/actions/storefront/cancelStorefrontOrderUnlessMoney';
import syncOrderStatus from '@/actions/orders/syncOrderStatus';
import recordImportFailure from '@/actions/orders/recordImportFailure';
import resolveImportFailuresForOrders from '@/actions/orders/resolveImportFailuresForOrders';
import claimOrderImport from '@/actions/orders/claimOrderImport';
import renewOrderImport from '@/actions/orders/renewOrderImport';
import finishOrderImport from '@/actions/orders/finishOrderImport';
import { useApp } from '@/app/AppContext';
import { useAutoRecon } from '@/app/AutoRecon';
import { useAutoAdopt } from '@/app/AutoAdopt';
import { autoReconLine } from '@/components/AutoReconCard';
import {
  runOrderImport, importSourceKey, importTotal, holderText,
  type ImportArgs, type ImportEnv, type ImportHooks, type ImportOutcome, type ImportRowResult,
} from '@/lib/orderImport';
import { Loader2, CheckCircle2, XCircle, X } from 'lucide-react';

/**
 * Runs order imports OUTSIDE the Import page's component tree, so navigating
 * away doesn't kill (or orphan) a run in progress. The Import page hands the
 * validated order set to startImport() and reads progress back from here; the
 * floating ImportProgressWidget (mounted in the app shell) shows the same
 * progress on every other page. The auto-import pass (AutoImportProvider)
 * runs through runQuiet(): the same import (src/lib/orderImport.ts), without
 * the widget.
 *
 * One run at a time in this tab, button or pass: a click while the pass is
 * importing waits for it, and the pass skips a look while anything here is
 * importing. Across tabs and operators the campaign's import lease
 * (claim_order_import, 1790106200) does the same: the button waits up to a
 * minute for another tab's run, then says who holds it.
 */

export { lastResultFor, importSourceKey } from '@/lib/orderImport';
export type { ImportRowResult } from '@/lib/orderImport';

export type ImportJob = {
  running: boolean;
  forGroupBuyId: number | null;
  /** content snapshot of the input this run processed — see importSourceKey */
  sourceKey: string | null;
  total: number;
  results: ImportRowResult[];
  /** set when the run completes; cleared by dismiss() */
  finished: boolean;
  /** while the run waits for another import (this tab's pass, or another tab's run) */
  waiting: string | null;
  /** the run never started: another import of the campaign held it — nothing was written */
  refused: string | null;
};

const IDLE: ImportJob = { running: false, forGroupBuyId: null, sourceKey: null, total: 0, results: [], finished: false, waiting: null, refused: null };

type StartArgs = ImportArgs & { groupBuyId: number };

type RunnerApi = {
  job: ImportJob;
  /** The Import button. Returns false when a button run is already active or waiting. */
  startImport: (args: StartArgs) => boolean;
  /**
   * The auto-import pass: the same import, no widget. Resolves to null
   * (nothing done) while this tab already imports something; the pass
   * looks again on its next round.
   */
  runQuiet: (groupBuyId: number, hooks: ImportHooks) => Promise<ImportOutcome | null>;
  dismiss: () => void;
};

const RunnerCtx = createContext<RunnerApi | null>(null);

export function useImportRunner(): RunnerApi {
  const ctx = useContext(RunnerCtx);
  if (!ctx) throw new Error('useImportRunner must be used within ImportRunnerProvider');
  return ctx;
}

export function ImportRunnerProvider({ children }: { children: React.ReactNode }) {
  const { userName } = useApp();
  const [doUpsert] = useMutateAction(importUpsertOrder);
  const [doUpsertItem] = useMutateAction(upsertOrderItem);
  const [doPruneItems] = useMutateAction(deleteOrderItemsNotIn);
  const [doPayments] = useMutateAction(importPayments);
  const [doClaimConflict] = useMutateAction(noteStorefrontClaimConflict);
  const [doMemberCredit] = useMutateAction(syncStorefrontMemberCredit);
  const [doRejectedClaims] = useMutateAction(syncStorefrontRejectedClaims);
  const [doReleaseCancelled] = useMutateAction(releaseCancelledStorefrontClaims);
  const [doSyncStatus] = useMutateAction(syncOrderStatus);
  const [doRecordFailure] = useMutateAction(recordImportFailure);
  const [doAutoResolve] = useMutateAction(resolveImportFailuresForOrders);
  const [doClaimLease] = useMutateAction(claimOrderImport);
  const [doRenewLease] = useMutateAction(renewOrderImport);
  const [doFinishRun] = useMutateAction(finishOrderImport);
  const [doRecordDigests] = useMutateAction(recordStorefrontImportDigests);
  const [doCancelUnlessMoney] = useMutateAction(cancelStorefrontOrderUnlessMoney);
  // the auto-reconcile pass follows every finished run (new hashes just
  // imported pending; stale claims released) — app-level, one at a time
  const autoRecon = useAutoRecon();
  const autoAdopt = useAutoAdopt();

  const [job, setJob] = useState<ImportJob>(IDLE);
  // The loop lives across renders; refs (not state) are the concurrency
  // gate so two rapid clicks can't both pass the running check. `active`
  // is the run in progress (its kind, and a promise that settles when it
  // ends); `buttonPending` is a click waiting for the pass to finish.
  const activeRef = useRef<{ kind: 'button' | 'quiet'; done: Promise<void> } | null>(null);
  const buttonPendingRef = useRef(false);

  // The long-running loop must read the CURRENT user and mutate functions
  // at execution time — a first-render closure would freeze 'Admin'
  // (useUser resolves late) into audit rows.
  const envRef = useRef({ userName, doUpsert, doUpsertItem, doPruneItems, doPayments, doClaimConflict, doMemberCredit, doRejectedClaims, doReleaseCancelled, doSyncStatus, doRecordFailure, doAutoResolve, doClaimLease, doRenewLease, doFinishRun, doRecordDigests, doCancelUnlessMoney, autoRecon, autoAdopt });
  envRef.current = { userName, doUpsert, doUpsertItem, doPruneItems, doPayments, doClaimConflict, doMemberCredit, doRejectedClaims, doReleaseCancelled, doSyncStatus, doRecordFailure, doAutoResolve, doClaimLease, doRenewLease, doFinishRun, doRecordDigests, doCancelUnlessMoney, autoRecon, autoAdopt };

  /** the import's actions, read at every call; `label` marks the pass's audit rows */
  const envFor = useCallback((label?: string) => (): ImportEnv => {
    const e = envRef.current;
    return {
      actor: label ? `${e.userName} (${label})` : e.userName,
      upsertOrder: p => e.doUpsert(p),
      upsertItem: p => e.doUpsertItem(p),
      pruneItems: p => e.doPruneItems(p),
      importPayments: p => e.doPayments(p),
      noteClaimConflict: p => e.doClaimConflict(p),
      syncMemberCredit: p => e.doMemberCredit(p),
      syncRejectedClaims: p => e.doRejectedClaims(p),
      releaseCancelled: p => e.doReleaseCancelled(p),
      syncStatus: p => e.doSyncStatus(p),
      cancelUnlessMoney: p => e.doCancelUnlessMoney(p),
      recordFailure: p => e.doRecordFailure(p),
      autoResolve: p => e.doAutoResolve(p),
      claimLease: p => e.doClaimLease(p),
      renewLease: p => e.doRenewLease(p),
      finishRun: p => e.doFinishRun(p),
      recordDigests: p => e.doRecordDigests(p),
    };
  }, []);

  const begin = (kind: 'button' | 'quiet') => {
    let end: () => void = () => {};
    const done = new Promise<void>(r => { end = r; });
    activeRef.current = { kind, done };
    return () => { activeRef.current = null; end(); };
  };

  const startImport = useCallback((args: StartArgs): boolean => {
    if (activeRef.current?.kind === 'button' || buttonPendingRef.current) return false;
    buttonPendingRef.current = true;
    setJob({
      running: true,
      forGroupBuyId: args.groupBuyId,
      sourceKey: importSourceKey(args),
      // + one row per pre-pass release (rejected claims; cancelled-order hashes)
      total: importTotal(args),
      results: [],
      finished: false,
      waiting: activeRef.current ? 'Waiting for the automatic import running in this tab to finish…' : null,
      refused: null,
    });
    // Fire and forget — the loop keeps running wherever the user navigates.
    void (async () => {
      // a click during the pass's run waits for it: the pass cannot start
      // again while this click is pending
      while (activeRef.current) await activeRef.current.done;
      buttonPendingRef.current = false;
      const end = begin('button');
      let outcome: ImportOutcome | null = null;
      try {
        outcome = await runOrderImport(args.groupBuyId, envFor(), {
          trigger: 'Import button',
          prepare: async () => args,
          // another tab's (or operator's) run of this campaign: wait a
          // minute for it, then say who holds it
          waitForLeaseMs: 60_000,
          onWaiting: h => setJob(j => ({ ...j, waiting: `Waiting for another import of this campaign to finish (${holderText(h)})…` })),
          onProgress: results => setJob(j => ({ ...j, waiting: null, results })),
        });
        const o = outcome;
        setJob(j => ({ ...j, waiting: null, refused: o.refused, results: o.results }));
      } catch { /* per-row errors are already captured in results */ } finally {
        end();
        setJob(j => ({ ...j, running: false, finished: true, waiting: null }));
        if (!outcome?.refused) {
          // then the pass: verify what just imported, re-point what the
          // chain says is elsewhere, fix rails — its own card reports it
          void envRef.current.autoRecon.run(args.groupBuyId, 'after import');
          // and the ordering-app shipments pass: what the other admin marked
          // shipped by hand over there comes down here (no-op for a campaign
          // the ordering app does not run) — its own card reports it
          void envRef.current.autoAdopt.run(args.groupBuyId, 'after import');
        }
      }
    })();
    return true;
  }, [envFor]);

  const runQuiet = useCallback(async (groupBuyId: number, hooks: ImportHooks): Promise<ImportOutcome | null> => {
    if (activeRef.current || buttonPendingRef.current) return null;
    const end = begin('quiet');
    try {
      const outcome = await runOrderImport(groupBuyId, envFor('auto-import'), hooks);
      // what it imported goes through the auto-reconcile pass, as after the button
      if (outcome.wrote) void envRef.current.autoRecon.run(groupBuyId, 'after auto-import');
      return outcome;
    } finally {
      end();
    }
  }, [envFor]);

  const dismiss = useCallback(() => {
    setJob(j => (j.running ? j : IDLE));
  }, []);

  return <RunnerCtx.Provider value={{ job, startImport, runQuiet, dismiss }}>{children}</RunnerCtx.Provider>;
}

/**
 * Floating progress card (bottom-right, all pages except /import — the page
 * itself shows per-order detail). Visible while a run is active and stays as
 * a summary after it finishes until dismissed.
 */
export function ImportProgressWidget() {
  const { job, dismiss } = useImportRunner();
  const auto = useAutoRecon();
  const location = useLocation();
  if (location.pathname === '/import') return null;
  if (!job.running && !job.finished) return null;

  // the '—' row is the end-of-run auto-resolve summary, not an order —
  // counting it would read "601/600" and inflate the ok tally
  const counted = job.results.filter(r => r.orderNumber !== '—');
  const done = counted.length;
  const failed = counted.filter(r => !r.ok).length;
  const pct = job.total > 0 ? Math.round((done / job.total) * 100) : 0;

  return (
    <div className="fixed bottom-4 right-4 z-50 w-72 rounded-lg border bg-background shadow-lg p-3 text-sm">
      <div className="flex items-center gap-2">
        {job.running
          ? <Loader2 className="w-4 h-4 animate-spin text-cyan-300 shrink-0" />
          : failed > 0 || job.refused
            ? <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
            : <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />}
        <span className="font-medium flex-1">
          {job.running
            ? (job.waiting ? 'Import waiting…' : `Importing orders… ${done}/${job.total}`)
            : job.refused ? 'Import did not start' : `Import finished — ${done - failed} ok${failed > 0 ? `, ${failed} failed` : ''}`}
        </span>
        {!job.running && (
          <button type="button" onClick={dismiss} className="text-muted-foreground hover:text-foreground" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      {(job.waiting || job.refused) && (
        <p className={`mt-1.5 text-xs ${job.refused ? 'text-rose-400' : 'text-muted-foreground'}`}>{job.refused ?? job.waiting}</p>
      )}
      <div className="mt-2 h-1.5 rounded bg-muted overflow-hidden">
        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1.5 flex items-center justify-between text-xs text-muted-foreground">
        <span>{failed > 0 ? `${failed} failed so far` : 'no failures'}</span>
        <Link to="/import" className="text-cyan-300 hover:underline">details →</Link>
      </div>
      {!job.running && auto.state.groupBuyId === job.forGroupBuyId && auto.state.trigger === 'after import'
        && (auto.state.running || auto.state.summary || auto.state.error) && (
        <div className="mt-1.5 text-xs text-muted-foreground border-t pt-1.5">
          Auto-reconcile: {auto.state.running ? 'running…' : auto.state.error ? auto.state.error : auto.state.summary ? autoReconLine(auto.state.summary) : ''}
        </div>
      )}
    </div>
  );
}
