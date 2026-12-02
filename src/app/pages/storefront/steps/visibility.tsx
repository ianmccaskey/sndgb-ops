import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutateAction } from '@uibakery/data';
import updateGroupBuy from '@/actions/groupBuys/updateGroupBuy';
import { useApp, type GroupBuyRow } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Check, Circle, TriangleAlert } from 'lucide-react';
import type { Visibility } from '@/lib/campaignReadiness';
import { RAIL_LABEL, type GoToStep, type TesterRow, type VisibilityControl } from './types';
import type { StepKey } from '@/lib/campaignReadiness';

/** One line saying who sees the campaign now. */
export function VisibilityLine({ visibility, testers }: { visibility: Visibility; testers: TesterRow[] }) {
  if (visibility === 'members') return <span className="text-emerald-300">Published: every signed-in member sees it.</span>;
  if (visibility === 'testers') {
    return (
      <span className="text-amber-200">
        In tester preview: {testers.length === 0 ? 'nobody is on the tester list, so nobody sees it' : `only ${testers.map(t => t.email).join(', ')} can see it`}. Hidden from every other member.
      </span>
    );
  }
  return <span className="text-muted-foreground">Hidden: nobody sees it on p2collective.app.</span>;
}

/**
 * The confirm panel for a change of who sees the campaign. The write behind
 * its button is setStorefrontCampaignVisibility → set_campaign_visibility(),
 * the only writer of `published` and `tester_preview` (1790106300).
 */
export function VisibilityConfirm({ vis, groupBuy, storefrontUrl, activeRails, testers, hasOrders, unsaved }: {
  vis: VisibilityControl;
  groupBuy: GroupBuyRow;
  storefrontUrl: string;
  activeRails: string[];
  testers: TesterRow[];
  hasOrders: boolean;
  /** labels of steps holding edits that are not saved: what is shown is what is SAVED */
  unsaved: string[];
}) {
  const next = vis.confirm;
  if (!next) return null;
  const notOpen = groupBuy.status !== 'open';
  return (
    <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
      {next === 'members' && (
        <>
          <p className="font-semibold text-amber-200">Publish {groupBuy.name} to every member?</p>
          <p>
            It appears at <span className="font-mono text-xs break-all">{storefrontUrl}</span> for every signed-in member, paying on {activeRails.map(r => RAIL_LABEL[r] ?? r).join(', ')}.
            {' '}Campaign status is <span className="font-mono">{groupBuy.status}</span>{notOpen ? ': only an open campaign takes orders' : ''}.
            {hasOrders ? ' Orders placed while testing stay in this campaign: they keep their numbers and count toward its totals.' : ''}
          </p>
        </>
      )}
      {next === 'testers' && (
        <>
          <p className="font-semibold text-amber-200">Show {groupBuy.name} to testers only?</p>
          <p>
            {testers.map(t => t.email).join(', ')} will see it at <span className="font-mono text-xs break-all">{storefrontUrl}</span> and can order; no other member sees it anywhere.
            {vis.visibility === 'members' ? ' It is published now: members lose sight of it at once, and anyone part-way through an order is refused. Orders already placed stay visible and payable to whoever placed them.' : ''}
            {' '}Orders placed while testing are real: they take order numbers, import into Ops and count in this campaign{notOpen ? `. Campaign status is ${groupBuy.status}: only an open campaign takes orders` : ''}.
          </p>
        </>
      )}
      {next === 'hidden' && (
        <>
          <p className="font-semibold text-amber-200">Hide {groupBuy.name} from everyone?</p>
          <p>Nobody sees it on p2collective.app, testers included. Orders already placed stay visible and payable to whoever placed them.</p>
        </>
      )}
      {unsaved.length > 0 && next !== 'hidden' && (
        <p className="text-amber-200">
          {unsaved.join(' and ')} {unsaved.length === 1 ? 'has' : 'have'} unsaved changes. Only what is saved is shown.
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={vis.busy} onClick={() => vis.apply(next)}>
          {vis.busy ? 'Working…' : next === 'members' ? 'Publish to members' : next === 'testers' ? 'Show to testers only' : 'Hide'}
        </Button>
        <Button size="sm" variant="outline" disabled={vis.busy} onClick={() => vis.setConfirm(null)}>Cancel</Button>
      </div>
    </div>
  );
}

/**
 * "Open for orders": sets the campaign's status to `open` and nothing else
 * (updateGroupBuy writes the whole row, so the stored values ride along).
 * Leaving `open` is the confirmed save on the Campaign step.
 */
export function useOpenForOrders() {
  const { groupBuy, reloadGroupBuys } = useApp();
  const [doUpdateGb] = useMutateAction(updateGroupBuy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async () => {
    if (!groupBuy || groupBuy.status === 'open') return;
    setBusy(true); setError('');
    try {
      await doUpdateGb({
        id: groupBuy.id, name: groupBuy.name, status: 'open',
        starts_on: groupBuy.starts_on ? String(groupBuy.starts_on).slice(0, 10) : '',
        ends_on: groupBuy.ends_on ? String(groupBuy.ends_on).slice(0, 10) : '',
        admin_fee_usd: Number(groupBuy.admin_fee_usd), shipping_fee_usd: Number(groupBuy.shipping_fee_usd),
        cash_processor_fee_pct: Number(groupBuy.cash_processor_fee_pct), reconcile_tolerance_usd: Number(groupBuy.reconcile_tolerance_usd),
        notes: groupBuy.notes || '',
      });
      reloadGroupBuys();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not open the campaign for orders.');
    } finally {
      setBusy(false);
    }
  };
  return { open, busy, error };
}

/** A checklist row: done, still to do, or worth a look, with where it is fixed. */
export function CheckRow({ ok, advised, children, step, stepLabel, href, hrefLabel, goTo, action }: {
  ok: boolean;
  /** not required: shown as a caution, not a to-do */
  advised?: boolean;
  children: React.ReactNode;
  step?: StepKey;
  stepLabel?: string;
  href?: string;
  hrefLabel?: string;
  goTo?: GoToStep;
  action?: React.ReactNode;
}) {
  return (
    <li className="flex items-start gap-2 py-1.5">
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        {ok ? <Check className="h-4 w-4 text-emerald-300" /> : advised ? <TriangleAlert className="h-4 w-4 text-amber-300" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
      </span>
      <span className={`min-w-0 grow text-sm ${ok ? 'text-muted-foreground' : ''}`}>
        <span className="sr-only">{ok ? 'Done: ' : advised ? 'Check: ' : 'To do: '}</span>{children}
      </span>
      <span className="shrink-0 flex items-center gap-2">
        {action}
        {!action && step && goTo && (
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => goTo(step)}>{stepLabel ?? (ok ? 'Change' : 'Fix')}</Button>
        )}
        {!action && !step && href && !ok && (
          <Link to={href} className="text-xs text-cyan-300 hover:underline whitespace-nowrap">{hrefLabel ?? 'Open'} →</Link>
        )}
      </span>
    </li>
  );
}
