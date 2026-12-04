import React, { useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import createOpsOrderCancelTicket from '@/actions/storefront/createOpsOrderCancelTicket';
import { useApp } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { sendStorefrontOrderTicket, ticketOf } from './storefrontOrderTicket';

/**
 * The order sheet's line for a storefront order the organizers placed from
 * Ops (Orders → Add order, 1790107300): who placed it, and whether it is in
 * the member's account or has none. An order with NO account can't be
 * cancelled on p2collective.app by anyone, so while it is unpaid there this
 * offers "Cancel on p2collective.app": a one-time cancelling ticket the
 * storefront acts on under the member cancel's own locks and gate (refused
 * once a payment is in or Ops has matched it). The import then cancels the
 * copy here, or holds it under "needs you" when this app already holds money
 * for it. A member's order, one placed for them here included, is theirs to
 * cancel on the app.
 */
export function StorefrontPlacedNote({ placedBy, noAccount, storefrontOrderId, storefrontStatus, accountNow }: {
  placedBy: string;
  noAccount: boolean;
  storefrontOrderId: number | null;
  storefrontStatus: string | null;
  /** an account uses this no-account order's email now (the customer signed up after it was placed) */
  accountNow: boolean;
}) {
  const { userName, groupBuyId } = useApp();
  const autoImport = useAutoImport();
  const [doTicket] = useMutateAction(createOpsOrderCancelTicket);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const cancel = async () => {
    if (storefrontOrderId == null) return;
    setBusy(true); setMsg(null);
    try {
      let ticket: string | null;
      try {
        ticket = ticketOf(await doTicket({ order_id: storefrontOrderId, reason: reason.trim(), actor: userName }) as unknown);
      } catch (e: unknown) {
        setMsg({ ok: false, text: e instanceof Error ? e.message : 'The cancel request could not be made.' });
        return;
      }
      if (!ticket) { setMsg({ ok: false, text: 'No cancel request came back. Reload and try again.' }); return; }
      const answer = await sendStorefrontOrderTicket(ticket);
      if (!answer.ok) { setMsg({ ok: false, text: answer.settled ? answer.error : `${answer.error} Reload the order to see whether it was cancelled before trying again.` }); return; }
      setAsking(false);
      setMsg({ ok: true, text: 'Cancelled on p2collective.app. The import cancels it here within a minute or two.' });
      if (groupBuyId != null) autoImport.runNow(groupBuyId, 'Order cancelled from Ops');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="text-xs space-y-1">
      <p className="text-cyan-200">
        Placed on p2collective.app from Ops by {placedBy}
        {noAccount ? ' with no account: nobody sees it on the app and no email goes out.' : ', in the member\'s account: it shows in their Orders there.'}
      </p>
      {noAccount && accountNow && (
        <p className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-amber-200">
          A p2collective.app account uses this order's email now: the customer signed up after it was placed. {storefrontStatus === 'unpaid'
            ? 'Cancel it here and place it again from Orders → Add order, so it shows in their account.'
            : 'It already has a payment, so it stays as it is; place any further order in their account.'}
        </p>
      )}
      {noAccount && storefrontStatus === 'unpaid' && !msg?.ok && (
        asking ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input value={reason} onChange={e => setReason(e.target.value)} placeholder="Why (optional)" maxLength={300} className="h-7 text-xs flex-1 min-w-[10rem]" />
            <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel the order'}</Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setAsking(false)}>Keep it</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setAsking(true); setMsg(null); }}>Cancel on p2collective.app…</Button>
        )
      )}
      {msg && <p className={msg.ok ? 'text-emerald-300' : 'text-rose-400'}>{msg.text}</p>}
    </div>
  );
}
