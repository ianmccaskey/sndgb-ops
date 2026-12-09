import React, { useEffect, useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import getStorefrontDirectShip from '@/actions/storefront/getStorefrontDirectShip';
import setStorefrontDirectShip from '@/actions/storefront/setStorefrontDirectShip';
import { useApp } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { firstRow } from '@/lib/rows';

type State = {
  orders: string | null; ships_direct: boolean; offered: boolean; more_direct: boolean;
  over_kits: number | string | null; line_over_kits: number | string | null;
  direct_kits: string | null; to_direct: string | null; to_us: string | null;
};

/**
 * The order sheet's "Direct ship" for a p2collective.app order (1790109800).
 * Direct ship is the choice of the whole order to one address, every payment
 * of it together: this reads the storefront's state (getStorefrontDirectShip)
 * and switches it either way through setStorefrontDirectShip, which writes the
 * storefront's lines and Ops' copy at once and never re-prices. The database
 * holds every rule and says why a switch is refused; the button shows that
 * sentence instead of offering it. Per-line toggles stay for other orders.
 */
export function StorefrontDirectShip({ orderId, onSaved }: { orderId: number; onSaved: () => void }) {
  const { userName, groupBuyId } = useApp();
  const autoImport = useAutoImport();
  const [doRead] = useMutateAction(getStorefrontDirectShip);
  const [doSet] = useMutateAction(setStorefrontDirectShip);
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      setState(firstRow<State>(await doRead({ order_id: orderId }) as unknown[]) ?? null);
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The direct-ship state could not be read.' });
    }
  };
  useEffect(() => { setState(null); setMsg(null); setReason(''); load(); }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state || !state.offered) return msg ? <p className="text-xs text-rose-400">{msg.text}</p> : null;

  // a line that could go direct still ships from us (or nothing ships direct yet): offer direct; anything direct: offer back
  const canDirect = state.more_direct;
  const canBack = state.ships_direct;
  const size = state.over_kits != null
    ? `more than ${Number(state.over_kits)} kits from one vendor`
    : state.line_over_kits != null ? `more than ${Number(state.line_over_kits)} kits of a product` : null;
  const several = (state.orders ?? '').includes(',');

  const run = async (toDirect: boolean) => {
    setBusy(true); setMsg(null);
    try {
      const row = firstRow<{ switched_orders: string; switched: boolean }>(await doSet({
        order_id: orderId, direct: toDirect ? 'true' : 'false', actor: userName, reason: reason.trim(),
      }) as unknown[]);
      if (!row) { setMsg({ ok: false, text: 'No answer came back. Reload the order to see whether it switched.' }); return; }
      setMsg({ ok: true, text: !row.switched ? 'It already shipped that way, so nothing changed.'
        : toDirect ? `${row.switched_orders} now ship${several ? '' : 's'} direct from the vendor. The member sees it on their order page.`
          : `${row.switched_orders} now ship${several ? '' : 's'} from us.` });
      setReason('');
      await load();
      onSaved();
      if (groupBuyId != null) autoImport.runNow(groupBuyId, 'Direct ship switched from Ops');
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The order could not be switched.' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded border border-violet-400/30 bg-violet-400/5 p-2 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase">Direct ship</span>
        <span className={`text-xs ${state.ships_direct ? 'text-violet-300' : 'text-muted-foreground'}`}>
          {state.ships_direct ? (state.more_direct ? 'Vendor ships part of it direct' : 'Vendor ships it direct') : 'Ships from us'}
          {several ? ` · together with ${state.orders}` : ''}
        </span>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {state.direct_kits ? `Vendor-ships-direct kits${several ? ' across these payments' : ''}: ${state.direct_kits}.` : ''}
        {size ? ` This buy allows it for ${size}.` : ''} Switching never changes what the member paid.
      </p>
      {canDirect && state.to_direct && <p className="text-xs text-amber-300">{state.to_direct}</p>}
      {canBack && state.to_us && <p className="text-xs text-amber-300">{state.to_us}</p>}
      {((canDirect && !state.to_direct) || (canBack && !state.to_us)) && (
        <div className="flex flex-wrap items-center gap-2">
          <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder="Reason (optional)" className="h-8 flex-1 min-w-[10rem] text-xs" />
          {canDirect && !state.to_direct && (
            <Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => run(true)}>
              {busy ? 'Switching…' : canBack ? 'Ship the rest direct too' : 'Ship direct from the vendor'}
            </Button>
          )}
          {canBack && !state.to_us && (
            <Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={() => run(false)}>
              {busy ? 'Switching…' : 'Ship from us instead'}
            </Button>
          )}
        </div>
      )}
      {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}
    </div>
  );
}
