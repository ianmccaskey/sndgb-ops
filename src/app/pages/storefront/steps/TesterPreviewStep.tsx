import React, { useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import addStorefrontTester from '@/actions/storefront/addStorefrontTester';
import removeStorefrontTester from '@/actions/storefront/removeStorefrontTester';
import { useApp, type GroupBuyRow } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ExternalLink } from 'lucide-react';
import type { GoToStep, TesterRow, VisibilityControl } from './types';
import { listedOnStorefront, notListedNote, CheckRow, VisibilityConfirm, VisibilityLine, useOpenForOrders } from './visibility';

/**
 * Step 5: the campaign is shown to the tester list only, looked at on
 * p2collective.app, and corrected, before any member sees it (Ian
 * 2026-12-02: "modify anything necessary before releasing it from test
 * mode"). Preview is the third visibility state of 1790106300, never
 * `published`; this page releases a campaign to members only from it.
 */
export function TesterPreviewStep({ groupBuy, hasSettings, lineCount, activeOptionCount, activeRails, testers, testersLoading, reloadTesters, vis, hasOrders, storefrontUrl, unsaved, goTo }: {
  groupBuy: GroupBuyRow;
  hasSettings: boolean;
  lineCount: number;
  activeOptionCount: number;
  activeRails: string[];
  testers: TesterRow[];
  testersLoading: boolean;
  reloadTesters: () => void;
  vis: VisibilityControl;
  hasOrders: boolean;
  storefrontUrl: string;
  unsaved: string[];
  goTo: GoToStep;
}) {
  const { userName } = useApp();
  const [doAddTester] = useMutateAction(addStorefrontTester);
  const [doRemoveTester] = useMutateAction(removeStorefrontTester);
  const openForOrders = useOpenForOrders();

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

  const isOpen = groupBuy.status === 'open';
  const canShow = hasSettings && activeOptionCount > 0 && testers.length > 0;
  const { visibility } = vis;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Testers</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            The members who see a campaign while it is in tester preview. One list for every campaign; being on it changes nothing else about the account. A tester is added by the email they sign in to p2collective.app with.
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
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Preview on p2collective.app</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm"><VisibilityLine visibility={visibility} testers={testers} /></p>

          {visibility === 'hidden' && (
            <>
              <ul className="divide-y border-y">
                <CheckRow ok={lineCount > 0} step="products" goTo={goTo} stepLabel={lineCount > 0 ? 'Change' : 'Add'}>
                  {lineCount > 0 ? `${lineCount} product line${lineCount === 1 ? '' : 's'}` : 'No product lines yet: the testers would see an empty campaign'}
                </CheckRow>
                <CheckRow ok={hasSettings} step="details" goTo={goTo}>{hasSettings ? 'Storefront details saved' : 'Storefront details not saved'}</CheckRow>
                <CheckRow ok={activeOptionCount > 0} step="payment" goTo={goTo} stepLabel={activeOptionCount > 0 ? 'Change' : 'Add'}>
                  {activeOptionCount > 0 ? `${activeOptionCount} active payment option${activeOptionCount === 1 ? '' : 's'}` : 'No active payment option'}
                </CheckRow>
                <CheckRow ok={testers.length > 0}>{testers.length > 0 ? `${testers.length} tester${testers.length === 1 ? '' : 's'} on the list` : 'Nobody is on the tester list (add one above)'}</CheckRow>
                <CheckRow ok={isOpen} advised action={!isOpen ? (
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={openForOrders.busy} onClick={openForOrders.open}>
                    {openForOrders.busy ? 'Opening…' : 'Open for orders'}
                  </Button>
                ) : undefined}>
                  {isOpen ? 'Open for orders: testers can place a test order' : `Status is ${groupBuy.status}: ${notListedNote(groupBuy.status)}nobody can place a test order until it is open. While it is hidden or in preview, open still shows it to no other member.`}
                </CheckRow>
              </ul>
              {openForOrders.error && <p role="alert" className="text-sm text-rose-400">{openForOrders.error}</p>}
              {vis.confirm === 'testers' ? (
                <VisibilityConfirm vis={vis} groupBuy={groupBuy} storefrontUrl={storefrontUrl} activeRails={activeRails} testers={testers} hasOrders={hasOrders} unsaved={unsaved} />
              ) : (
                <div className="flex items-center gap-3 flex-wrap">
                  <Button disabled={!canShow || vis.busy} onClick={() => vis.setConfirm('testers')}>Show to testers only</Button>
                  {!canShow && <span className="text-xs text-muted-foreground">Finish the items above marked to do first.</span>}
                </div>
              )}
            </>
          )}

          {visibility === 'testers' && (
            <>
              <a href={storefrontUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-cyan-300 hover:underline break-all">
                {storefrontUrl} <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
              <div>
                <p className="text-sm font-semibold">Look it over as a tester, and change anything that is not right</p>
                <p className="text-xs text-muted-foreground">Sign in to p2collective.app with a tester&apos;s account and open the link{listedOnStorefront(groupBuy.status) ? ' (it is also listed on Group buys and Home there)' : ''}. Every step stays editable while it is in preview; reload the campaign page there after saving a change.</p>
              </div>
              <ul className="divide-y border-y">
                <CheckRow ok step="campaign" goTo={goTo}>Name, dates and the admin, shipping and cash fees</CheckRow>
                <CheckRow ok step="products" goTo={goTo}>The product lines, their prices, limits and split-kit fees</CheckRow>
                <CheckRow ok step="details" goTo={goTo}>The description and the payment instructions</CheckRow>
                <CheckRow ok step="payment" goTo={goTo}>The wallets and handles offered at checkout</CheckRow>
                <CheckRow ok={isOpen} advised action={!isOpen ? (
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={openForOrders.busy} onClick={openForOrders.open}>
                    {openForOrders.busy ? 'Opening…' : 'Open for orders'}
                  </Button>
                ) : undefined}>
                  {isOpen ? 'Open for orders: a tester can place a test order' : `Status is ${groupBuy.status}: ${notListedNote(groupBuy.status)}a tester cannot place a test order until it is open`}
                </CheckRow>
              </ul>
              {openForOrders.error && <p role="alert" className="text-sm text-rose-400">{openForOrders.error}</p>}
              <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-1">
                <li>A test order is a real order: it takes an order number, imports into Ops and counts in this campaign&apos;s totals. If it should not stand, cancel it before release.</li>
                <li>The order-number code freezes with the first order, test orders included.{hasOrders ? ' This campaign already has orders, so it is frozen.' : ''}</li>
              </ul>
              {vis.confirm === 'hidden' ? (
                <VisibilityConfirm vis={vis} groupBuy={groupBuy} storefrontUrl={storefrontUrl} activeRails={activeRails} testers={testers} hasOrders={hasOrders} unsaved={unsaved} />
              ) : (
                <div className="flex items-center gap-2 flex-wrap">
                  <Button onClick={() => goTo('release')}>Looks right: go to release</Button>
                  <Button variant="outline" disabled={vis.busy} onClick={() => vis.setConfirm('hidden')}>Hide from testers</Button>
                </div>
              )}
            </>
          )}

          {visibility === 'members' && (
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-sm text-muted-foreground">It has been released. Taking it back to testers only, or hiding it, is on the Release step.</span>
              <Button size="sm" variant="outline" onClick={() => goTo('release')}>Open Release</Button>
            </div>
          )}

          {vis.message && <p role="status" className={`text-sm ${vis.message.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{vis.message.text}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
