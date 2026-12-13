import React, { useEffect, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import previewStorefrontKitRemoval from '@/actions/storefront/previewStorefrontKitRemoval';
import removeStorefrontOrderKits from '@/actions/storefront/removeStorefrontOrderKits';
import listStorefrontKitRemovals from '@/actions/storefront/listStorefrontKitRemovals';
import { useApp } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fmtDateTime, fmtUSD } from '@/lib/fmt';
import { firstRow, rows } from '@/lib/rows';
import { kitRemovalRequest, kitRemovalSummary, type KitRemovalLine } from '@/lib/kitRemoval';

/** One line of the order as the sheet holds it: what the form offers to take off. */
export type RemovableLine = { gbp: number; label: string; qty: number; unitUsd: number };

type Plan = {
  order_number: string | null; version: string | null; kits_value_usd: string | null; returned_usd: string | null;
  can_credit: boolean | null; lines: KitRemovalLine[] | string | null; refusal: string | null;
};
type Removal = {
  id: number; lines: KitRemovalLine[] | string; kits_value_usd: string; returned_usd: string;
  returned_as: 'credit' | 'refund' | 'none'; reason: string; actor: string; created_at: string;
};

const parseLines = (v: KitRemovalLine[] | string | null): KitRemovalLine[] => {
  if (v == null) return [];
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v) as KitRemovalLine[]; } catch { return []; }
};

/**
 * "Take kits off" for a p2collective.app order (1790110700). Ian 2026-12-13:
 * kits added to a paid order are an add-on payment (Add kits, which places
 * one for the member), and kits taken off come back as a refund or as
 * account credit, the organizer's choice; only those kits come off, nothing
 * else is re-priced. storefront.order_kits_remove is the one writer: it
 * changes the member's order on p2collective.app and Ops' copy together and
 * holds every rule, so this panel only asks it. The preview runs the real
 * removal and rolls it back; the confirm sends back the version and amount
 * the preview showed, so a double click or a retry never removes or credits
 * twice. A refund leaves the order overpaid, and `onRecordRefund` opens the
 * sheet's own refund form for that amount (one writer of refunds,
 * addOrderRefund).
 */
export function StorefrontKitRemoval({ orderId, lines, request, onChanged, onRecordRefund }: {
  orderId: number;
  lines: RemovableLine[];
  /** a line's menu asked to take its kits off: open the form with it filled in */
  request: { gbp: number; seq: number } | null;
  onChanged: () => void;
  onRecordRefund: (amountUsd: number, reason: string) => void;
}) {
  const { userName, groupBuyId } = useApp();
  const autoImport = useAutoImport();
  const [rawRemovals, , , reloadRemovals] = useLoadAction(listStorefrontKitRemovals, [], { order_id: orderId }, { enabled: true });
  const [doPreview] = useMutateAction(previewStorefrontKitRemoval);
  const [doRemove] = useMutateAction(removeStorefrontOrderKits);
  const [open, setOpen] = useState(false);
  const [take, setTake] = useState<Record<number, string>>({});
  // the plan and the exact request that produced it: the confirm sends that request, never the fields as they are now
  const [plan, setPlan] = useState<(Plan & { request: string }) | null>(null);
  const [returnAs, setReturnAs] = useState<'' | 'credit' | 'refund'>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // one request at a time, taken synchronously: a double click never sends a second confirm
  const inFlight = useRef(false);
  // bumped by every edit of the fields: a preview that answers after one is dropped (Codex round 1)
  const editSeq = useRef(0);

  const reset = () => { editSeq.current += 1; setTake({}); setPlan(null); setReturnAs(''); setReason(''); setMsg(null); };
  useEffect(() => { reset(); setOpen(false); }, [orderId]);
  useEffect(() => {
    if (!request) return;
    const line = lines.find(l => l.gbp === request.gbp);
    reset();
    setTake(line ? { [line.gbp]: String(line.qty) } : {});
    setOpen(true);
  }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const removals = rows<Removal>(rawRemovals);
  const built = kitRemovalRequest(lines, take);
  const returned = plan && plan.refusal == null ? Number(plan.returned_usd || 0) : 0;
  const planLines = parseLines(plan?.lines ?? null);

  const edit = (gbp: number, v: string) => { editSeq.current += 1; setTake(t => ({ ...t, [gbp]: v })); setPlan(null); setMsg(null); };

  const check = async () => {
    if (inFlight.current) return;
    if (built.error) { setMsg({ ok: false, text: built.error }); return; }
    inFlight.current = true; setBusy(true); setMsg(null); setPlan(null);
    const seq = editSeq.current;
    const request = JSON.stringify(built.lines);
    try {
      const p = firstRow<Plan>(await doPreview({ order_id: orderId, lines: request, actor: userName }) as unknown[]);
      // the fields changed while it was out: this answer is for other kits
      if (seq !== editSeq.current) return;
      if (!p) setMsg({ ok: false, text: 'No answer came back. Try again.' });
      else if (p.refusal) setMsg({ ok: false, text: p.refusal });
      else { setPlan({ ...p, request }); setReturnAs(''); }
    } catch (e: unknown) {
      if (seq !== editSeq.current) return;
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The check failed. Try again.' });
    } finally {
      inFlight.current = false; setBusy(false);
    }
  };

  const confirm = async () => {
    if (inFlight.current || !plan || plan.refusal != null) return;
    if (returned > 0 && !returnAs) { setMsg({ ok: false, text: `Say whether the ${fmtUSD(returned)} comes back as a refund or as account credit.` }); return; }
    if (!reason.trim()) { setMsg({ ok: false, text: 'Say why the kits come off (audited).' }); return; }
    inFlight.current = true; setBusy(true); setMsg(null);
    try {
      const r = firstRow<{ order_number: string; kits_value_usd: string; returned_usd: string; returned_as: string }>(await doRemove({
        order_id: orderId, lines: plan.request, return_as: returned > 0 ? returnAs : '',
        expected_version: plan.version ?? '', expected_return_usd: String(plan.returned_usd ?? '0'),
        reason: reason.trim(), actor: userName,
      }) as unknown[]);
      if (!r) { setMsg({ ok: false, text: 'No answer came back. Reload the order to see whether the kits came off before trying again.' }); return; }
      const back = Number(r.returned_usd);
      setMsg({
        ok: true,
        text: `${fmtUSD(r.kits_value_usd)} of kits came off ${r.order_number}, on p2collective.app too. `
          + (r.returned_as === 'credit' ? `${fmtUSD(back)} went to the member's account credit (they're emailed).`
            : r.returned_as === 'refund' ? `Record the ${fmtUSD(back)} refund below once it is sent.`
              : 'Nothing had been paid for them, so nothing comes back.'),
      });
      const why = `Kits taken off: ${kitRemovalSummary(planLines)}`;
      setTake({}); setPlan(null); setReturnAs(''); setReason(''); setOpen(false);
      reloadRemovals();
      onChanged();
      if (r.returned_as === 'refund') onRecordRefund(back, why);
      if (groupBuyId != null) autoImport.runNow(groupBuyId, 'Kits taken off in Ops');
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The kits could not be taken off.' });
      setPlan(null);
    } finally {
      inFlight.current = false; setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded border border-sky-400/30 bg-sky-400/5 p-2 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase">Take kits off</span>
        {!open && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { reset(); setOpen(true); }}>Take kits off…</Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Changes the member's order on p2collective.app and here together. Only those kits come off: shipping, the organizer fee and the other kits stay as paid.
      </p>

      {open && (
        <div className="space-y-1.5">
          {lines.map(l => (
            <div key={l.gbp} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate">{l.label} · has {l.qty} @ {fmtUSD(l.unitUsd)}</span>
              <span className="flex items-center gap-1 shrink-0">
                <span className="text-muted-foreground">take off</span>
                <Input inputMode="decimal" value={take[l.gbp] ?? ''} onChange={e => edit(l.gbp, e.target.value)} disabled={busy} placeholder="0" className="h-7 w-16 text-xs" aria-label={`Kits of ${l.label} to take off`} />
              </span>
            </div>
          ))}
          {!plan && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="h-7 text-xs" disabled={busy || built.lines.length === 0} onClick={check}>{busy ? 'Checking…' : 'Check'}</Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => { reset(); setOpen(false); }}>Cancel</Button>
            </div>
          )}
          {plan && plan.refusal == null && (
            <div className="rounded border border-white/10 p-2 space-y-1.5 text-xs">
              <p>
                {kitRemovalSummary(planLines)} comes off: {fmtUSD(plan.kits_value_usd)}.{' '}
                {returned > 0
                  ? <>The member paid {fmtUSD(returned)} for {planLines.length === 1 && planLines[0].qty === 1 ? 'it' : 'them'}. How does it come back?</>
                  : <>Nothing was paid for {planLines.length === 1 && planLines[0].qty === 1 ? 'it' : 'them'}, so nothing comes back.</>}
              </p>
              {returned > 0 && (
                <div className="flex flex-wrap gap-3" role="radiogroup" aria-label="How the money comes back">
                  <label className="flex items-center gap-1.5">
                    <input type="radio" name={`kit-return-${orderId}`} checked={returnAs === 'refund'} onChange={() => setReturnAs('refund')} />
                    Refund {fmtUSD(returned)}
                  </label>
                  <label className={`flex items-center gap-1.5 ${plan.can_credit ? '' : 'opacity-50'}`} title={plan.can_credit ? '' : 'This order has no p2collective.app account to hold credit'}>
                    <input type="radio" name={`kit-return-${orderId}`} checked={returnAs === 'credit'} disabled={!plan.can_credit} onChange={() => setReturnAs('credit')} />
                    {fmtUSD(returned)} to their account credit
                  </label>
                </div>
              )}
              {returnAs === 'refund' && <p className="text-[11px] text-muted-foreground">The refund form opens next for you to record it once it is sent.</p>}
              {returnAs === 'credit' && <p className="text-[11px] text-muted-foreground">Spent on their next group-buy payment or in the P² shop; they're emailed that it was added.</p>}
              <Input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} placeholder="Why the kits come off (audited)" className="h-8 text-xs" />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" className="h-7 text-xs" disabled={busy || (returned > 0 && !returnAs) || !reason.trim()} onClick={confirm}>
                  {busy ? 'Taking off…' : `Take ${fmtUSD(plan.kits_value_usd)} off ${plan.order_number ?? 'the order'}`}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setPlan(null)}>Back</Button>
              </div>
            </div>
          )}
        </div>
      )}
      {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}

      {removals.length > 0 && (
        <ul className="space-y-1 pt-1 text-[11px] text-muted-foreground">
          {removals.map(r => (
            <li key={r.id}>
              <span className="text-foreground">{kitRemovalSummary(parseLines(r.lines))}</span> off, −{fmtUSD(r.kits_value_usd)}
              {r.returned_as === 'credit' ? ` · ${fmtUSD(r.returned_usd)} to account credit`
                : r.returned_as === 'refund' ? ` · ${fmtUSD(r.returned_usd)} to refund` : ' · nothing paid for them'}
              {' · '}{fmtDateTime(r.created_at)} · {r.actor} — {r.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
