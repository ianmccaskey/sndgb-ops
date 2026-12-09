import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listArrivalScanPlan from '@/actions/recon/listArrivalScanPlan';
import listArrivalOrderCandidates from '@/actions/recon/listArrivalOrderCandidates';
import checkWalletArrivals from '@/actions/recon/checkWalletArrivals';
import listArrivalSenderHistory from '@/actions/recon/listArrivalSenderHistory';
import markWalletArrivalHandled from '@/actions/recon/markWalletArrivalHandled';
import unmarkWalletArrivalHandled from '@/actions/recon/unmarkWalletArrivalHandled';
import addPaymentHash from '@/actions/payments/addPaymentHash';
import { rows } from '@/lib/rows';
import { fmtDate, fmtDateTime, fmtUSD } from '@/lib/fmt';
import { addressExplorerUrl } from '@/lib/explorer';
import { shortAddress, isWalletNetwork } from '@/lib/receivingWallet';
import { getEvmTx, listEvmInbound } from '@/lib/moralis';
import { getSolTx, listSolInbound } from '@/lib/helius';
import {
  arrivalOrderHints, arrivalSummary, gainsText, LIST_FLOOR, networkName, scanWalletArrivals, senderQueries,
} from '@/lib/walletArrivals';
import type { Arrival, ArrivalScan, KnownHash, OwingOrder, ReadOutcome, ScanWallet } from '@/lib/walletArrivals';
import type { NetTransfer } from '@/lib/txNet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TxHash } from '@/components/TxHash';

/*
 * Reconciliation's "No hash" tab (1790110000): money that landed in this
 * buy's wallets that no payment, storefront claim or recorded swap holds.
 * The scan is src/lib/walletArrivals.ts; this file wires it to the
 * providers and the actions and draws it. Nothing here records a payment on
 * its own: "Add hash" is the order sheet's own addPaymentHash (pending, then
 * verified on-chain by the auto-reconcile pass), "Mark handled" keeps a
 * reason. Nothing here reaches the assistant.
 */

type PlanRow = {
  network: string; address: string; tokens: string | null; active: boolean | string | null;
  since: string; ours: unknown; wallet_name: string | null; other_campaigns: string | null;
};
type OwingRow = { order_id: number | string; order_number: string; payment_rail: string | null; remaining_usd: string | number; placed_at: string | null };
type SenderRow = { chain: string; address: string; campaign_orders: string | null; members: string | number | null };

const senderKey = (chain: string, address: string) => `${chain}:${chain === 'evm' ? address.toLowerCase() : address}`;
const arrivalKey = (a: Pick<Arrival, 'network' | 'hash'>) => `${a.network}:${a.hash}`;

function parseOurs(v: unknown): string[] {
  let x: unknown = v;
  if (typeof v === 'string') { try { x = JSON.parse(v); } catch { return []; } }
  return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim()) : [];
}

export type WalletArrivalsState = {
  /** false: the campaign names no wallets of its own (base44, or no crypto options) */
  hasWallets: boolean;
  planLoading: boolean;
  scanning: boolean;
  scannedAt: string | null;
  error: string | null;
  result: ArrivalScan | null;
  /** arrivals no one has handled yet */
  open: Arrival[];
  handled: Arrival[];
  senders: Map<string, SenderRow>;
  owing: OwingOrder[];
  /** `deep` reads up to 100 pages of each wallet's history instead of 20 */
  scan: (deep?: boolean) => Promise<void>;
  setHandled: (a: Arrival, handled: Arrival['handled']) => void;
  reloadOwing: () => void;
};

/**
 * The scan for one campaign, run once when the page opens on it (after the
 * plan's read of THIS campaign settles) and again on demand. What a scan has
 * read in full is kept for the page's life, so a second scan goes on from
 * where a capped first one stopped.
 */
export function useWalletArrivals(groupBuyId: number | null, settings: Record<string, string>): WalletArrivalsState {
  const enabled = groupBuyId != null;
  const [rawPlan, planLoading, planError] = useLoadAction(listArrivalScanPlan, [], { group_buy_id: groupBuyId }, { enabled });
  const [rawOwing, , , reloadOwing] = useLoadAction(listArrivalOrderCandidates, [], { group_buy_id: groupBuyId }, { enabled });
  const [doCheck] = useMutateAction(checkWalletArrivals);
  const [doSenders] = useMutateAction(listArrivalSenderHistory);

  const plan = rows<PlanRow>(rawPlan);
  const wallets: ScanWallet[] = useMemo(() => plan
    .filter(p => isWalletNetwork(p.network) && p.address && p.since)
    .map(p => ({
      network: p.network as ScanWallet['network'],
      address: p.address,
      since: new Date(p.since).toISOString(),
      ours: parseOurs(p.ours),
      walletName: p.wallet_name,
      tokens: p.tokens,
      otherCampaigns: p.other_campaigns,
    })), [rawPlan]); // eslint-disable-line react-hooks/exhaustive-deps
  const owing: OwingOrder[] = useMemo(() => rows<OwingRow>(rawOwing).map(o => ({
    order_id: Number(o.order_id), order_number: o.order_number, payment_rail: o.payment_rail,
    remaining_usd: Number(o.remaining_usd), placed_at: o.placed_at,
  })), [rawOwing]);

  const [scanning, setScanning] = useState(false);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ArrivalScan | null>(null);
  const [senders, setSenders] = useState<Map<string, SenderRow>>(new Map());
  const cache = useRef(new Map<string, ReadOutcome>());
  // the campaign the page shows now, the campaign a scan is running for, and
  // a number per scan: only the latest scan of the shown campaign writes state
  const scanFor = useRef<number | null>(null);
  const busyFor = useRef<number | null>(null);
  const scanSeq = useRef(0);

  // a new campaign starts clean: another buy's arrivals are never shown under this one
  useEffect(() => {
    setResult(null); setSenders(new Map()); setError(null); setScannedAt(null);
  }, [groupBuyId]);

  const scan = async (deep = false) => {
    const pages = deep ? 100 : 20;
    if (groupBuyId == null || busyFor.current === groupBuyId) return;
    if (wallets.length === 0) return;
    const needsEvm = wallets.some(w => w.network !== 'sol');
    const needsSol = wallets.some(w => w.network === 'sol');
    if ((needsEvm && !settings.moralis_api_key) || (needsSol && !settings.helius_api_key)) {
      setError(`Set the ${[needsEvm && !settings.moralis_api_key ? 'Moralis' : '', needsSol && !settings.helius_api_key ? 'Helius' : ''].filter(Boolean).join(' and ')} API key in Settings first.`);
      return;
    }
    busyFor.current = groupBuyId;
    const forCampaign = groupBuyId;
    const seq = ++scanSeq.current;
    setScanning(true); setError(null);
    try {
      const res = await scanWalletArrivals(wallets, {
        listInbound: w => (w.network === 'sol'
          ? listSolInbound(settings.helius_api_key, w.address, w.since, pages)
          : listEvmInbound(settings.moralis_api_key, w.network, w.address, w.since, pages)),
        checkKnown: async items => rows<KnownHash>(await doCheck({ items })),
        readTx: async (network, hash) => {
          const tx = network === 'sol' ? await getSolTx(settings.helius_api_key, hash) : await getEvmTx(settings.moralis_api_key, network, hash);
          return { transfers: tx.transfers as NetTransfer[], signers: tx.signers };
        },
      }, cache.current);
      const queries = senderQueries(res.arrivals);
      const history = new Map<string, SenderRow>();
      if (queries.length) {
        for (const r of rows<SenderRow>(await doSenders({ group_buy_id: forCampaign, senders: queries }))) {
          history.set(senderKey(r.chain, r.address), r);
        }
      }
      if (scanFor.current !== forCampaign || seq !== scanSeq.current) return; // the page moved on meanwhile
      setResult(res);
      setSenders(history);
      setScannedAt(new Date().toISOString());
    } catch (e) {
      if (scanFor.current === forCampaign && seq === scanSeq.current) setError(e instanceof Error ? e.message : 'The scan failed.');
    } finally {
      if (busyFor.current === forCampaign) busyFor.current = null;
      if (seq === scanSeq.current) setScanning(false);
    }
  };

  // Once per campaign: after a read of THIS campaign's plan was seen loading
  // and settled without an error (the while-loading [] is not "no wallets").
  const planReadFor = useRef<number | null>(null);
  const autoRanFor = useRef<number | null>(null);
  useEffect(() => {
    scanFor.current = groupBuyId;
    if (planLoading) { planReadFor.current = groupBuyId; return; }
    if (!enabled || groupBuyId == null || planError || planReadFor.current !== groupBuyId) return;
    if (autoRanFor.current === groupBuyId) return;
    autoRanFor.current = groupBuyId;
    if (wallets.length > 0) void scan();
  }, [enabled, groupBuyId, rawPlan, planLoading, planError]); // eslint-disable-line react-hooks/exhaustive-deps

  const setHandled = (a: Arrival, handled: Arrival['handled']) => {
    setResult(r => r && {
      ...r,
      arrivals: r.arrivals.map(x => (arrivalKey(x) === arrivalKey(a) && x.wallet.address === a.wallet.address ? { ...x, handled } : x)),
    });
  };

  const all = result?.arrivals ?? [];
  return {
    hasWallets: wallets.length > 0,
    planLoading,
    scanning,
    scannedAt,
    error,
    result,
    open: all.filter(a => !a.handled),
    handled: all.filter(a => a.handled),
    senders,
    owing,
    scan,
    setHandled,
    reloadOwing,
  };
}

/** The tab's body. */
export function WalletArrivalsPanel({ state, isStorefront, toleranceUsd, userName, onOpenOrder, onHashAdded }: {
  state: WalletArrivalsState;
  isStorefront: boolean;
  toleranceUsd: number;
  userName: string;
  onOpenOrder: (orderId: number) => void;
  /** a hash was added to an order: reload the lists and run the on-chain check */
  onHashAdded: () => void;
}) {
  const [showHandled, setShowHandled] = useState(false);
  const r = state.result;

  if (!state.hasWallets) {
    return (
      <p className="text-sm text-muted-foreground">
        {state.planLoading
          ? 'Reading which wallets this buy takes payments in…'
          : isStorefront
            ? 'This buy has no crypto payment options yet, so there is no wallet of its own to scan.'
            : 'This buy\'s orders pay the Settings wallets, which every base44 buy shares, so money there cannot be told apart by buy. Nothing is scanned here.'}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Transfers into this buy&apos;s wallets that no payment, storefront claim or recorded swap holds: money a member sent without
        pasting its hash. Add the hash to the order it pays (it is checked on-chain like any other), or mark it handled with a reason.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void state.scan()} disabled={state.scanning}>
          {state.scanning ? 'Scanning…' : r ? 'Scan again' : 'Scan wallets'}
        </Button>
        {r && !state.scanning && r.wallets.some(n => !n.complete && !n.error) && (
          <Button size="sm" variant="outline" onClick={() => void state.scan(true)}>Read further back</Button>
        )}
        {state.scannedAt && !state.scanning && (
          <span className="text-xs text-muted-foreground">Scanned {fmtDateTime(state.scannedAt)}</span>
        )}
      </div>
      {state.error && <p className="text-sm text-rose-400">{state.error}</p>}

      {r && (
        <ul className="text-xs text-muted-foreground space-y-0.5">
          {r.wallets.map(n => (
            <li key={`${n.wallet.network}:${n.wallet.address}`}>
              {networkName(n.wallet.network)} · {n.wallet.walletName || shortAddress(n.wallet.address)}
              {' '}<span className="font-mono">{shortAddress(n.wallet.address)}</span>
              {' '}since {fmtDate(n.wallet.since)}
              {n.error
                ? <span className="text-rose-400"> — not read: {n.error}</span>
                : !n.complete && <span className="text-amber-300"> — read back to {fmtDateTime(n.reachedAt)} only; older transfers were not read (Read further back)</span>}
              {n.wallet.otherCampaigns && (
                <span className="text-amber-300"> — also takes payments for {n.wallet.otherCampaigns}, so an arrival here may be for that buy</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {r && state.open.length === 0 && r.unread.length === 0 && (
        <p className="text-sm text-emerald-300">Nothing waiting: every transfer into these wallets is on a payment, a claim or a recorded swap{state.handled.length ? ', or marked handled' : ''}.</p>
      )}

      {state.open.map(a => (
        <ArrivalCard
          key={`${arrivalKey(a)}@${a.wallet.address}`}
          arrival={a} state={state} toleranceUsd={toleranceUsd} userName={userName}
          onOpenOrder={onOpenOrder} onHashAdded={onHashAdded}
        />
      ))}

      {r && (r.held > 0 || r.ourMoves > 0 || r.dust > 0) && (
        <p className="text-xs text-muted-foreground">
          {r.held > 0 && <>{r.held} other transfer{r.held === 1 ? '' : 's'} already on a payment, claim or recorded swap. </>}
          {r.ourMoves > 0 && <>{r.ourMoves} move{r.ourMoves === 1 ? '' : 's'} of our own money (signed or sent by a wallet of ours, or passing straight through) not listed. </>}
          {r.dust > 0 && <>{r.dust} transfer{r.dust === 1 ? '' : 's'} under {fmtUSD(LIST_FLOOR.stable)} not listed: dust, usually spam from look-alike addresses. Never copy an address from your wallet history.</>}
        </p>
      )}

      {r && r.unread.length > 0 && (
        <div className="border border-amber-400/30 rounded-lg p-3 space-y-1">
          <p className="text-sm text-amber-300">{r.unread.length} transfer{r.unread.length === 1 ? '' : 's'} could not be read in full this time:</p>
          <ul className="text-xs space-y-1">
            {r.unread.map(u => (
              <li key={`${u.network}:${u.hash}`} className="flex flex-wrap items-center gap-2">
                <span>{u.hint} on {networkName(u.network)} · {fmtDateTime(u.at)}</span>
                <TxHash method={u.network} hash={u.hash} />
                <span className="text-muted-foreground">{u.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {state.handled.length > 0 && (
        <div className="space-y-2">
          <button type="button" className="text-sm text-cyan-300 hover:underline" onClick={() => setShowHandled(v => !v)}>
            {showHandled ? 'Hide' : 'Show'} handled ({state.handled.length})
          </button>
          {showHandled && state.handled.map(a => (
            <HandledRow key={`${arrivalKey(a)}@${a.wallet.address}`} arrival={a} state={state} userName={userName} />
          ))}
        </div>
      )}
    </div>
  );
}

function SenderLine({ arrival, state }: { arrival: Arrival; state: WalletArrivalsState }) {
  const chain = arrival.network === 'sol' ? 'sol' : 'evm';
  if (arrival.senders.length === 0) {
    return <div className="text-sm text-muted-foreground">Sender not named in the transaction.</div>;
  }
  return (
    <div className="text-sm space-y-0.5">
      {arrival.senders.map(s => {
        const h = state.senders.get(senderKey(chain, s));
        const members = Number(h?.members ?? 0);
        const url = addressExplorerUrl(arrival.network, s);
        return (
          <div key={s}>
            From{' '}
            {url
              ? <a href={url} target="_blank" rel="noreferrer" className="font-mono text-cyan-300 hover:underline" title={s}>{shortAddress(s)}</a>
              : <span className="font-mono" title={s}>{shortAddress(s)}</span>}
            <span className="text-muted-foreground">
              {h?.campaign_orders ? ` · paid ${h.campaign_orders} in this buy before` : ' · no payment from it in this buy before'}
              {members > 1 ? ` · ${members} members have paid from it (a shared exchange wallet?)` : members === 1 && !h?.campaign_orders ? ' · one member has paid from it in another buy' : ''}
            </span>
          </div>
        );
      })}
      {!arrival.sendersSure && (
        <div className="text-xs text-muted-foreground">Not every transfer in it names its sender, so this may not be the whole story.</div>
      )}
    </div>
  );
}

function ArrivalCard({ arrival: a, state, toleranceUsd, userName, onOpenOrder, onHashAdded }: {
  arrival: Arrival; state: WalletArrivalsState; toleranceUsd: number; userName: string;
  onOpenOrder: (orderId: number) => void; onHashAdded: () => void;
}) {
  const [doAddHash] = useMutateAction(addPaymentHash);
  const [doMark] = useMutateAction(markWalletArrivalHandled);
  const hints = useMemo(() => arrivalOrderHints(a, state.owing, toleranceUsd), [a, state.owing, toleranceUsd]);
  const family = a.network === 'sol' ? 'sol' : 'evm';
  const choices = useMemo(() => {
    const hinted = new Set(hints.map(h => h.order.order_id));
    const same = state.owing.filter(o => (o.payment_rail === 'sol' ? 'sol' : o.payment_rail === 'eth' || o.payment_rail === 'base' ? 'evm' : null) === family && !hinted.has(o.order_id));
    return [...hints.map(h => h.order), ...same];
  }, [hints, state.owing, family]);
  const [orderId, setOrderId] = useState<string>(hints[0]?.exact ? String(hints[0].order.order_id) : '');
  // the owing orders may load after the card: preselect a match once, never over a pick
  const preselected = useRef(orderId !== '');
  useEffect(() => {
    if (preselected.current || !hints[0]?.exact) return;
    preselected.current = true;
    setOrderId(String(hints[0].order.order_id));
  }, [hints]);
  const [marking, setMarking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const picked = choices.find(o => String(o.order_id) === orderId) ?? null;

  const addHash = async () => {
    if (!picked) return;
    setBusy(true); setMsg(null);
    try {
      const res = await doAddHash({ order_id: picked.order_id, method: a.network, tx_hash: a.hash, actor: userName }) as { inserted: string }[] | { inserted: string };
      const inserted = Number(Array.isArray(res) ? res[0]?.inserted : res?.inserted);
      if (inserted) {
        setMsg({ ok: true, text: `Added to ${picked.order_number} as a pending payment; the on-chain check runs now.` });
        onHashAdded();
        // the hash is on a payment now: a fresh scan takes it off this list
        void state.scan();
      } else {
        setMsg({ ok: false, text: 'Not added: that hash is already on a payment, or was rejected on this very order.' });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to add the hash.' });
    } finally {
      setBusy(false);
    }
  };

  const markHandled = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = rows<{ reason: string; handled_by: string; handled_at: string; already: boolean | string }>(
        await doMark({ network: a.network, tx_hash: a.hash, reason, summary: arrivalSummary(a), actor: userName }));
      const row = res[0];
      if (!row) { setMsg({ ok: false, text: 'Not marked: the database did not answer. Try again.' }); return; }
      state.setHandled(a, { reason: row.reason, summary: arrivalSummary(a), by: row.handled_by, at: row.handled_at });
      setMarking(false); setReason('');
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to mark it handled.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border rounded-lg p-3 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-semibold text-base">
          {gainsText(a.gains)}
          <span className="text-xs text-muted-foreground font-normal"> on {networkName(a.network)} · {a.wallet.walletName || shortAddress(a.wallet.address)}</span>
        </div>
        <div className="text-xs text-muted-foreground flex items-center gap-2">
          <span>{fmtDateTime(a.at)}</span>
          <TxHash method={a.network} hash={a.hash} />
        </div>
      </div>
      <SenderLine arrival={a} state={state} />
      {a.nativeAmount != null && a.stableUsd === 0 && (
        <p className="text-xs text-amber-300">Paid in {a.nativeSymbol}: once it is on the order, set an override for what it was worth.</p>
      )}
      {a.rejectedOn && (
        <p className="text-xs text-amber-300">This hash was rejected on {a.rejectedOn}, so no order holds this money.</p>
      )}
      {hints.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Likely order:</span>
          {hints.map(h => (
            <button
              key={h.order.order_id} type="button"
              onClick={() => onOpenOrder(h.order.order_id)}
              className={`rounded border px-2 py-0.5 hover:bg-muted/60 ${h.exact ? 'border-emerald-400/50 text-emerald-300' : 'border-amber-400/40 text-amber-300'}`}
              title="Open the order"
            >
              {h.order.order_number} owes {fmtUSD(h.order.remaining_usd)}
              {Math.abs(h.diff) >= 0.01 && <span className="text-muted-foreground"> · {fmtUSD(Math.abs(h.diff))} {h.diff < 0 ? 'short' : 'over'}</span>}
            </button>
          ))}
        </div>
      )}
      {a.stableUsd > 0 && hints.length === 0 && (
        <p className="text-xs text-muted-foreground">No order in this buy still owes about {fmtUSD(a.stableUsd)}.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Select value={orderId} onValueChange={setOrderId}>
          <SelectTrigger className="h-8 w-64"><SelectValue placeholder={choices.length ? 'Pick the order it pays' : 'No order still owing'} /></SelectTrigger>
          <SelectContent>
            {choices.map(o => (
              <SelectItem key={o.order_id} value={String(o.order_id)}>
                {o.order_number} · owes {fmtUSD(o.remaining_usd)}{hints.some(h => h.order.order_id === o.order_id) ? ' · likely' : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={addHash} disabled={!picked || busy}>
          {picked ? `Add hash to ${picked.order_number}` : 'Add hash to order'}
        </Button>
        {!marking && (
          <Button size="sm" variant="ghost" onClick={() => { setMarking(true); setMsg(null); }} disabled={busy}>Mark handled</Button>
        )}
      </div>
      {marking && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={reason} onChange={e => setReason(e.target.value)} maxLength={500}
            placeholder="Why it needs nothing more: a tip, our own top-up, a refund already sent"
            className="h-8 flex-1 min-w-[16rem]"
          />
          <Button size="sm" variant="outline" onClick={markHandled} disabled={busy || reason.trim() === ''}>Save</Button>
          <Button size="sm" variant="ghost" onClick={() => { setMarking(false); setReason(''); }} disabled={busy}>Cancel</Button>
        </div>
      )}
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}
    </div>
  );
}

function HandledRow({ arrival: a, state, userName }: { arrival: Arrival; state: WalletArrivalsState; userName: string }) {
  const [doUnmark] = useMutateAction(unmarkWalletArrivalHandled);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const putBack = async () => {
    setBusy(true); setErr('');
    try {
      await doUnmark({ network: a.network, tx_hash: a.hash, actor: userName });
      state.setHandled(a, null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to put it back.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border rounded-lg p-2.5 text-sm flex flex-wrap items-center justify-between gap-2">
      <div className="space-y-0.5">
        <div>
          {gainsText(a.gains)} <span className="text-muted-foreground">on {networkName(a.network)} · {fmtDateTime(a.at)}</span>{' '}
          <TxHash method={a.network} hash={a.hash} />
        </div>
        <div className="text-xs text-muted-foreground">
          Handled by {a.handled?.by} {a.handled?.at ? `on ${fmtDateTime(a.handled.at)}` : ''}: {a.handled?.reason}
        </div>
        {err && <div className="text-xs text-rose-400">{err}</div>}
      </div>
      <Button size="sm" variant="ghost" onClick={putBack} disabled={busy}>Put back</Button>
    </div>
  );
}
