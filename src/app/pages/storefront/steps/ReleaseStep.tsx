import React from 'react';
import type { GroupBuyRow } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ExternalLink } from 'lucide-react';
import type { LaunchCheck } from '@/lib/campaignReadiness';
import type { GoToStep, TesterRow, VisibilityControl } from './types';
import { CheckRow, VisibilityConfirm, VisibilityLine, useOpenForOrders } from './visibility';

/**
 * Step 6: release to every member. Offered only from tester preview: a
 * hidden campaign is previewed first (step 5). That is this page's route;
 * set_campaign_visibility() is unchanged and still decides every refusal.
 */
export function ReleaseStep({ groupBuy, checks, activeRails, testers, vis, hasOrders, storefrontUrl, unsaved, goTo }: {
  groupBuy: GroupBuyRow;
  checks: LaunchCheck[];
  activeRails: string[];
  testers: TesterRow[];
  vis: VisibilityControl;
  hasOrders: boolean;
  storefrontUrl: string;
  unsaved: string[];
  goTo: GoToStep;
}) {
  const openForOrders = useOpenForOrders();
  const { visibility } = vis;
  const required = checks.filter(c => c.level === 'required');
  const advised = checks.filter(c => c.level === 'advised');
  // status is not the database's condition for publishing (a published
  // campaign that is not open is visible and takes no orders), so it never
  // disables the button; the list and the confirm panel both say it
  const blocking = required.filter(c => !c.ok && c.key !== 'status');
  const openButton = groupBuy.status !== 'open' ? (
    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={openForOrders.busy} onClick={openForOrders.open}>
      {openForOrders.busy ? 'Opening…' : 'Open for orders'}
    </Button>
  ) : undefined;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center justify-between gap-3 flex-wrap">
          <span>Release to members</span>
          {visibility !== 'hidden' && (
            <a href={storefrontUrl} target="_blank" rel="noreferrer" className="text-xs font-normal text-cyan-300 hover:underline flex items-center gap-1 break-all">
              {storefrontUrl} <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm"><VisibilityLine visibility={visibility} testers={testers} /></p>

        {visibility === 'hidden' ? (
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm text-muted-foreground">A campaign is released from tester preview: show it to the testers and look it over first.</span>
            <Button size="sm" onClick={() => goTo('preview')}>Open Tester preview</Button>
          </div>
        ) : (
          <>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Needed</p>
              <ul className="divide-y border-y mt-1">
                {required.map(c => (
                  <CheckRow key={c.key} ok={c.ok} advised={c.key === 'status'} step={c.key === 'status' ? undefined : c.step} goTo={goTo}
                    action={c.key === 'status' ? openButton : undefined}>
                    {c.text}
                  </CheckRow>
                ))}
              </ul>
              {openForOrders.error && <p role="alert" className="text-sm text-rose-400 mt-1">{openForOrders.error}</p>}
            </div>
            {advised.length > 0 && (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Worth checking (none of these blocks the release)</p>
                <ul className="divide-y border-y mt-1">
                  {advised.map(c => (
                    <CheckRow key={c.key} ok={c.ok} advised step={c.step} goTo={goTo} href={c.href} hrefLabel={c.hrefLabel}>{c.text}</CheckRow>
                  ))}
                </ul>
              </div>
            )}

            {vis.confirm ? (
              <VisibilityConfirm vis={vis} groupBuy={groupBuy} storefrontUrl={storefrontUrl} activeRails={activeRails} testers={testers} hasOrders={hasOrders} unsaved={unsaved} />
            ) : visibility === 'testers' ? (
              <div className="flex items-center gap-2 flex-wrap">
                <Button disabled={blocking.length > 0 || vis.busy} onClick={() => vis.setConfirm('members')}>Publish to members</Button>
                <Button variant="outline" disabled={vis.busy} onClick={() => vis.setConfirm('hidden')}>Hide from testers</Button>
                {blocking.length > 0 && <span className="text-xs text-muted-foreground">Finish the items marked to do first.</span>}
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                <Button variant="outline" disabled={vis.busy || testers.length === 0} onClick={() => vis.setConfirm('testers')}>Back to testers only</Button>
                <Button variant="outline" disabled={vis.busy} onClick={() => vis.setConfirm('hidden')}>Unpublish</Button>
                {testers.length === 0 && <span className="text-xs text-muted-foreground">Add a tester on the Tester preview step to take it back to testers only.</span>}
              </div>
            )}
          </>
        )}

        {vis.message && <p role="status" className={`text-sm ${vis.message.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{vis.message.text}</p>}
      </CardContent>
    </Card>
  );
}
