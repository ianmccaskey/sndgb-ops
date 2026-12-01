import React, { useEffect, useMemo, useRef } from 'react';
import { useLoadAction } from '@uibakery/data';
import getOrderImportState from '@/actions/orders/getOrderImportState';
import { useAutoImport } from '@/app/AutoImport';
import { useImportRunner } from '@/app/ImportRunner';
import { firstRow } from '@/lib/rows';
import { fmtDateTime } from '@/lib/fmt';
import type { NeedsYouItem } from '@/lib/orderImport';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from 'lucide-react';

/**
 * A storefront campaign's import, as Campaign Setup and the Import page
 * show it: the import running now, the last import that wrote anything
 * (button or pass), and what waits — the orders not imported yet (Campaign
 * Setup passes its live count) and the auto-import pass's "needs you" list
 * from its last full look. Read from order_import_state (1790106200), so it
 * is the same in every tab and for every operator.
 */

type StateRow = {
  imported_at: string | null;
  imported_by: string | null;
  imported_trigger: string | null;
  import_summary: unknown;
  checked_at: string | null;
  needs_you: unknown;
  looked_at: string | null;
  running_by: string | null;
  running_trigger: string | null;
  running_since: string | null;
};

type Summary = { imported?: number; failed?: number; held?: number; cancelled?: number; released?: number };

/** jsonb the gateway may hand back parsed or as text */
function json<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fallback; }
}

function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (isNaN(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function summaryLine(s: Summary): string {
  const parts: string[] = [];
  if (s.imported) parts.push(`${s.imported} order${s.imported === 1 ? '' : 's'} imported`);
  if (s.cancelled) parts.push(`${s.cancelled} cancelled`);
  if (s.released) parts.push(`${s.released} rejected claim${s.released === 1 ? '' : 's'} released`);
  if (s.failed) parts.push(`${s.failed} failed`);
  if (s.held) parts.push(`${s.held} left for you`);
  return parts.length > 0 ? parts.join(' · ') : 'no change';
}

export function AutoImportStatus({ groupBuyId, notImported }: {
  groupBuyId: number;
  /** live storefront orders with no copy here (Campaign Setup's stats); omitted on the Import page */
  notImported?: number;
}) {
  const auto = useAutoImport();
  const { job } = useImportRunner();
  const [raw, loading, loadError, reload] = useLoadAction(getOrderImportState, [], { group_buy_id: groupBuyId });
  // every look from this tab and every finished button run may have moved
  // it (the hook's own load covers the first render and a campaign switch)
  const seen = useRef({ version: auto.state.version, finished: job.finished });
  useEffect(() => {
    if (seen.current.version === auto.state.version && seen.current.finished === job.finished) return;
    seen.current = { version: auto.state.version, finished: job.finished };
    reload();
  }, [auto.state.version, job.finished]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = firstRow<StateRow>(raw);
  const needsYou = useMemo(() => json<NeedsYouItem[]>(st?.needs_you, []).filter(n => n && typeof n === 'object'), [st?.needs_you]);
  const summary = useMemo(() => json<Summary>(st?.import_summary, {}), [st?.import_summary]);
  const busyHere = auto.state.running && (auto.state.current === groupBuyId || auto.state.current == null);

  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <p className="text-xs text-muted-foreground max-w-prose">
          Ops imports this campaign&apos;s new and changed orders on its own: on the server every 2 minutes, whether or not anyone has Ops open, and from every open Ops tab, through the same import as the Import button. Hashes it imports are verified on-chain right after. Anything it can&apos;t import safely waits for you below.
        </p>
        <Button size="sm" variant="outline" className="h-7 text-xs gap-1 shrink-0" disabled={auto.state.running} onClick={() => auto.runNow(groupBuyId, 'Check now')}>
          {busyHere ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {busyHere ? 'Checking…' : 'Check now'}
        </Button>
      </div>
      {loadError != null && !loading && (
        <p className="text-xs text-amber-300">Couldn&apos;t read this campaign&apos;s import state — what waits may not be shown.</p>
      )}
      {st?.running_by && (
        <p className="text-xs text-cyan-300 flex items-center gap-1">
          <Loader2 className="h-3 w-3 animate-spin" /> Importing now — {st.running_trigger} by {st.running_by}{st.running_since ? `, since ${fmtDateTime(st.running_since)}` : ''}.
        </p>
      )}
      <p>
        <span className="text-muted-foreground">Last import:</span>{' '}
        {st?.imported_at
          ? <>{summaryLine(summary)} <span className="text-muted-foreground">· {fmtDateTime(st.imported_at)} ({ago(st.imported_at)}) · {st.imported_by}{st.imported_trigger ? `, ${st.imported_trigger}` : ''}</span></>
          : <span className="text-muted-foreground">nothing imported yet</span>}
      </p>
      {notImported != null && notImported > 0 && (
        <p className="text-amber-300">
          {notImported} live order{notImported === 1 ? '' : 's'} not imported yet{needsYou.length === 0 ? ' — the next look imports them' : ''}.
        </p>
      )}
      {needsYou.length > 0 ? (
        <div className="rounded border border-amber-400/40 bg-amber-400/5 p-2 space-y-1">
          <p className="text-xs font-semibold uppercase text-amber-300">
            Needs you ({needsYou.length}){st?.checked_at ? <span className="font-normal normal-case text-muted-foreground"> · as of {fmtDateTime(st.checked_at)}</span> : null}
          </p>
          <ul className="space-y-1">
            {needsYou.map((n, i) => (
              <li key={`${n.orderNumber}-${i}`} className="text-xs">
                <span className="font-mono">{n.orderNumber}</span> — <span className="text-amber-200">{n.reason}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted-foreground">Nothing listed here was written. Once it is settled, the next look imports it (or import it yourself on Import).</p>
        </div>
      ) : (notImported == null || notImported === 0) && st?.checked_at ? (
        <p className="text-xs text-emerald-300">Nothing waiting · checked {ago(st.checked_at)}.</p>
      ) : null}
      {st?.looked_at && (
        <p className="text-[11px] text-muted-foreground">Last looked at the storefront {ago(st.looked_at)}.</p>
      )}
    </div>
  );
}
