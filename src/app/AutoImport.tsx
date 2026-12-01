import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import listStorefrontImportDue from '@/actions/storefront/listStorefrontImportDue';
import listStorefrontOrders from '@/actions/storefront/listStorefrontOrders';
import screenStorefrontImport from '@/actions/storefront/screenStorefrontImport';
import { useApp } from '@/app/AppContext';
import { useImportRunner } from '@/app/ImportRunner';
import { AUTO_IMPORT_EVERY_MS, runAutoImport, type AutoImportCampaign } from '@/lib/autoImport';

/**
 * App-level home of the auto-import pass (src/lib/autoImport.ts), mounted
 * inside ImportRunnerProvider: it looks once when Ops opens and every
 * AUTO_IMPORT_EVERY_MS while any page is open, and imports every storefront
 * campaign with something new through the runner's quiet run — the same
 * import as the Import button, under the same per-campaign lease, so two
 * tabs or two operators never import one campaign at once. Campaign Setup
 * asks for a look when it opens and on "Check now". The server runs the
 * same pass every 2 minutes (server/pass.ts) under the same lease, so this
 * tab's look mostly finds nothing due; it stays for "Check now" and as the
 * fallback if the server stops.
 *
 * One look at a time in this tab; a request that arrives during a look is
 * kept (one, the latest) and runs right after it. Every write is audited
 * under "<operator> (auto-import)".
 */

export type AutoImportState = {
  running: boolean;
  /** the campaign being imported right now */
  current: number | null;
  trigger: string | null;
  lastLookAt: string | null;
  /** each campaign's last look from this tab */
  byCampaign: Record<number, AutoImportCampaign>;
  error: string | null;
  /** bumps after every look — pages re-read the campaign's import state on it */
  version: number;
};

type Api = {
  state: AutoImportState;
  /** look now (one campaign, or every storefront campaign) */
  runNow: (only?: number | null, trigger?: string) => void;
};

const IDLE: AutoImportState = { running: false, current: null, trigger: null, lastLookAt: null, byCampaign: {}, error: null, version: 0 };
const Ctx = createContext<Api | null>(null);

export function useAutoImport(): Api {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAutoImport must be used within AutoImportProvider');
  return ctx;
}

export function AutoImportProvider({ children }: { children: React.ReactNode }) {
  const { userEmail } = useApp();
  const runner = useImportRunner();
  const [doDue] = useMutateAction(listStorefrontImportDue);
  const [doRows] = useMutateAction(listStorefrontOrders);
  const [doScreen] = useMutateAction(screenStorefrontImport);
  const [state, setState] = useState<AutoImportState>(IDLE);
  const activeRef = useRef(false);
  const pendingRef = useRef<{ only: number | null; trigger: string } | null>(null);
  const envRef = useRef({ runner, doDue, doRows, doScreen });
  envRef.current = { runner, doDue, doRows, doScreen };
  const lookRef = useRef<(only: number | null, trigger: string) => Promise<void>>(async () => {});

  const look = useCallback(async (only: number | null, trigger: string) => {
    if (activeRef.current) {
      // keep the request (one): two different asks become a whole look
      const prev = pendingRef.current;
      pendingRef.current = { only: prev && prev.only !== only ? null : only, trigger };
      return;
    }
    activeRef.current = true;
    setState(s => ({ ...s, running: true, current: null, trigger, error: null }));
    try {
      const env = envRef.current;
      const done = await runAutoImport({
        listDue: () => env.doDue({}),
        listRows: gb => env.doRows({ group_buy_id: gb }),
        screen: p => env.doScreen(p),
        runImport: (gb, hooks) => envRef.current.runner.runQuiet(gb, hooks),
        onCampaign: gb => setState(s => ({ ...s, current: gb })),
      }, { trigger, only });
      setState(s => {
        const byCampaign = { ...s.byCampaign };
        for (const c of done) byCampaign[c.groupBuyId] = c;
        return { ...s, running: false, current: null, lastLookAt: new Date().toISOString(), byCampaign, error: null, version: s.version + 1 };
      });
    } catch (e: unknown) {
      setState(s => ({ ...s, running: false, current: null, error: e instanceof Error ? e.message : 'The automatic import could not look at the storefront', version: s.version + 1 }));
    } finally {
      activeRef.current = false;
      const next = pendingRef.current;
      pendingRef.current = null;
      if (next) void lookRef.current(next.only, `${next.trigger}, queued`);
    }
  }, []);
  lookRef.current = look;

  // the first look once the operator's name has resolved (it names the
  // audit rows), or after 20 s regardless; then every few minutes
  const startedRef = useRef(false);
  useEffect(() => {
    const start = () => {
      if (startedRef.current) return;
      startedRef.current = true;
      void lookRef.current(null, 'Ops opened');
    };
    if (userEmail) { start(); return; }
    const t = setTimeout(start, 20_000);
    return () => clearTimeout(t);
  }, [userEmail]);
  useEffect(() => {
    const id = setInterval(() => { void lookRef.current(null, 'every 3 minutes'); }, AUTO_IMPORT_EVERY_MS);
    return () => clearInterval(id);
  }, []);

  const runNow = useCallback((only?: number | null, trigger?: string) => {
    void lookRef.current(only ?? null, trigger ?? 'Check now');
  }, []);

  const value = useMemo(() => ({ state, runNow }), [state, runNow]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
