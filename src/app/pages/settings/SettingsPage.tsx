import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutateAction, useLoadAction } from '@uibakery/data';
import saveSetting from '@/actions/settings/saveSetting';
import updateGroupBuy from '@/actions/groupBuys/updateGroupBuy';
import createGroupBuy from '@/actions/groupBuys/createGroupBuy';
import saveProfitSplit from '@/actions/financials/saveProfitSplit';
import deleteProfitSplit from '@/actions/financials/deleteProfitSplit';
import getPnl from '@/actions/financials/getPnl';
import listWallets from '@/actions/financials/listWallets';
import addReceivingWallet from '@/actions/financials/addReceivingWallet';
import setDefaultWallet from '@/actions/financials/setDefaultWallet';
import setWalletActive from '@/actions/financials/setWalletActive';
import setWalletAddress from '@/actions/financials/setWalletAddress';
import { groupWallets, isWalletAddress, NETWORK_LABEL, type WalletFamily, type WalletGroup } from '@/lib/walletRows';
import { useApp } from '@/app/AppContext';
import { rows, firstRow } from '@/lib/rows';
import { testShippoConnection } from '@/lib/shippo';
import { useShippoHttp } from '@/lib/useShippoHttp';
import { testAssistantConnection } from '@/lib/assistant';
import { useAssistantHttp } from '@/lib/useAssistantHttp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Settings as SettingsIcon } from 'lucide-react';

type WalletRow = {
  id: number; name: string; chain: string; address: string | null; active: boolean;
  is_default: boolean | null; option_count: string | null; active_option_count: string | null;
};
const CHAIN_LABEL: Record<string, string> = { eth: 'ETH', base: 'Base', sol: 'Solana' };
type PnlRow = {
  splits: { party: string; pct: string }[] | null;
  adjustments: { beneficiary: string; value_usd: string; count: string }[] | null;
};

function Field({ label, value, onChange, type = 'text', placeholder }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className="h-9" />
    </div>
  );
}

export function SettingsPage() {
  const { groupBuys, groupBuy, groupBuyId, setGroupBuyId, settings, reloadSettings, reloadGroupBuys, userName } = useApp();
  const location = useLocation();
  const [doSaveSetting] = useMutateAction(saveSetting);
  const [doUpdateGb] = useMutateAction(updateGroupBuy);
  const [doCreateGb] = useMutateAction(createGroupBuy);
  const [doSaveSplit] = useMutateAction(saveProfitSplit);
  const [doDeleteSplit] = useMutateAction(deleteProfitSplit);
  const [doSetWalletAddress] = useMutateAction(setWalletAddress);
  const [doAddWallet] = useMutateAction(addReceivingWallet);
  const [doSetDefaultWallet] = useMutateAction(setDefaultWallet);
  const [doSetWalletActive] = useMutateAction(setWalletActive);

  const [rawWallets, , , reloadWallets] = useLoadAction(listWallets, [], {});
  const wallets = rows<WalletRow>(rawWallets);
  const [rawPnl, pnlLoading, , reloadPnl] = useLoadAction(getPnl, [], { group_buy_id: groupBuyId }, { enabled: groupBuyId != null });
  const splits = firstRow<PnlRow>(rawPnl)?.splits || [];

  // API keys / addresses
  const [moralisKey, setMoralisKey] = useState('');
  const [heliusKey, setHeliusKey] = useState('');
  const [keysMsg, setKeysMsg] = useState('');

  // ordering app (base44)
  const [b44AppId, setB44AppId] = useState('');
  const [b44Token, setB44Token] = useState('');
  const [b44Msg, setB44Msg] = useState('');

  // shippo (package tracking + transfer labels)
  const [shippoKey, setShippoKey] = useState('');
  const [shippoMsg, setShippoMsg] = useState('');
  const [shippoTesting, setShippoTesting] = useState(false);
  const [boxTare, setBoxTare] = useState('');
  const shippoHttp = useShippoHttp();

  // campaign form
  const [gbName, setGbName] = useState('');
  const [gbStatus, setGbStatus] = useState('draft');
  const [gbStart, setGbStart] = useState('');
  const [gbEnd, setGbEnd] = useState('');
  const [gbAdminFee, setGbAdminFee] = useState('10');
  const [gbShipFee, setGbShipFee] = useState('10');
  const [gbCashPct, setGbCashPct] = useState('4.5');
  const [gbTolerance, setGbTolerance] = useState('1');
  const [gbMsg, setGbMsg] = useState('');

  // new campaign
  const [newName, setNewName] = useState('');
  const [newAdminFee, setNewAdminFee] = useState('10');
  const [newShipFee, setNewShipFee] = useState('10');
  const [newCashPct, setNewCashPct] = useState('4.5');
  const [newMsg, setNewMsg] = useState('');
  const [createdName, setCreatedName] = useState('');
  // The campaign list reloads asynchronously after a create; selecting the
  // new id before the list holds it would be undone by the context's
  // "default to the most recent" effect. Select once the list has it.
  const [pendingSelect, setPendingSelect] = useState<number | null>(null);
  useEffect(() => {
    if (pendingSelect != null && groupBuys.some(g => Number(g.id) === pendingSelect)) {
      setGroupBuyId(pendingSelect);
      setPendingSelect(null);
    }
  }, [groupBuys, pendingSelect, setGroupBuyId]);
  // "+ New campaign…" in the header switcher lands here with ?new=1
  const newNameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (new URLSearchParams(location.search).get('new') === '1') newNameRef.current?.focus();
  }, [location.search]);
  // Leaving "open" ends ordering for members: confirmed inline, never a bare save.
  const [confirmStatus, setConfirmStatus] = useState(false);

  // splits
  const [splitEdits, setSplitEdits] = useState<Record<string, string>>({});
  const [splitMsg, setSplitMsg] = useState('');
  const [splitSaving, setSplitSaving] = useState(false);
  const [removingParty, setRemovingParty] = useState<string | null>(null);
  const [newParty, setNewParty] = useState('');

  // in-progress edits belong to the campaign they were typed on — switching
  // campaigns must not carry them over (Save writes to the CURRENT groupBuyId)
  useEffect(() => { setSplitEdits({}); setNewParty(''); setSplitMsg(''); }, [groupBuyId]);

  const splitParties = Array.from(new Set([...splits.map(s => s.party), ...Object.keys(splitEdits)]));
  const splitVal = (p: string) => splitEdits[p] ?? String(Number(splits.find(s => s.party === p)?.pct ?? 0));
  const splitTotal = splitParties.reduce((t, p) => t + Number(splitVal(p) || 0), 0);
  const splitAdjustments = firstRow<PnlRow>(rawPnl)?.adjustments || [];

  const removeParty = async (party: string) => {
    setSplitMsg('');
    if (!splits.some(s => s.party === party)) {
      // never saved — purely local
      setSplitEdits(m => { const n = { ...m }; delete n[party]; return n; });
      return;
    }
    const adj = splitAdjustments.find(a => a.beneficiary === party);
    if (adj && Number(adj.count) > 0) {
      setSplitMsg(`${party} has ${adj.count} adjustment${Number(adj.count) === 1 ? '' : 's'} attributed to them in this campaign — remove those on Products → Admin adjustments first, or set them to 0% instead (0% always works).`);
      return;
    }
    const pct = Number(splitVal(party)) || 0;
    if (!window.confirm(`Remove ${party} (currently ${pct}%) from this campaign's profit split? Only this campaign is affected${pct > 0 ? `; the split will total ${+(splitTotal - pct).toFixed(2)}% until you re-save` : ''}.`)) return;
    setRemovingParty(party);
    try {
      const res = await doDeleteSplit({ group_buy_id: groupBuyId, party }) as unknown[] | null;
      if (!(Array.isArray(res) ? res.length > 0 : !!res)) {
        setSplitMsg(`${party} was not removed — the row is already gone, or adjustments were just attributed to them. Reloading to show the current state.`);
      } else {
        setSplitMsg(`Removed ${party}.`);
      }
      setSplitEdits(m => { const n = { ...m }; delete n[party]; return n; });
      reloadPnl();
    } catch (e: unknown) {
      setSplitMsg(e instanceof Error ? e.message : `Failed to remove ${party}`);
    } finally {
      setRemovingParty(null);
    }
  };

  // receiving wallets (1790106000): defaults edited in place, buy wallets
  // added / made default / retired through the audited wallet functions
  const [walletEdits, setWalletEdits] = useState<Record<number, string>>({});
  const [walletMsg, setWalletMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [confirmDefault, setConfirmDefault] = useState<string | null>(null);
  const [nwName, setNwName] = useState('');
  const [nwNetwork, setNwNetwork] = useState<WalletFamily>('evm');
  const [nwAddress, setNwAddress] = useState('');
  const { defaults: defaultWallets, buys: buyWallets } = groupWallets(wallets);

  useEffect(() => {
    setMoralisKey(settings.moralis_api_key || '');
    setHeliusKey(settings.helius_api_key || '');
  }, [settings.moralis_api_key, settings.helius_api_key]);

  useEffect(() => {
    setB44AppId(settings.base44_app_id || '');
    setB44Token(settings.base44_token || '');
  }, [settings.base44_app_id, settings.base44_token]);

  useEffect(() => {
    setShippoKey(settings.shippo_api_key || '');
    setBoxTare(settings.default_box_tare_oz || '');
  }, [settings.shippo_api_key, settings.default_box_tare_oz]);

  const saveShippo = async () => {
    setShippoMsg('');
    if (boxTare.trim() !== '' && !/^\d+(?:\.\d{1,2})?$/.test(boxTare.trim())) {
      setShippoMsg('Box tare must be a positive number in oz (max 2 decimals), or blank.');
      return;
    }
    try {
      await doSaveSetting({ key: 'shippo_api_key', value: shippoKey.trim() });
      await doSaveSetting({ key: 'default_box_tare_oz', value: boxTare.trim() });
      reloadSettings();
      setShippoMsg('Saved.');
    } catch (e: unknown) {
      setShippoMsg(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  // GET + POST probes through the FULL chain (datasource → backend →
  // Shippo → key) so a missing or drifted "Shippo API" datasource fails
  // fast here instead of mid-purchase on the Receiving page. Tests the
  // PERSISTED key — the one Receiving/Transfers actually run with — not
  // whatever sits unsaved in the field.
  // One tiny request through the FULL chain (datasource → backend →
  // Anthropic) so a missing or drifted "Anthropic API" datasource fails
  // fast here, not when an operator first clicks Ask. There is no key to
  // test from this app: it lives on the datasource.
  const assistantHttp = useAssistantHttp();
  const [assistantMsg, setAssistantMsg] = useState('');
  const [assistantTesting, setAssistantTesting] = useState(false);
  const testAssistant = async () => {
    setAssistantTesting(true); setAssistantMsg('Testing…');
    try {
      const r = await testAssistantConnection(assistantHttp);
      setAssistantMsg((r.ok ? '✓ ' : '✗ ') + r.message);
    } finally {
      setAssistantTesting(false);
    }
  };

  const testShippo = async () => {
    const saved = (settings.shippo_api_key || '').trim();
    if (!saved) { setShippoMsg('Save the token first — the test verifies the SAVED key the app runs with.'); return; }
    setShippoTesting(true); setShippoMsg('Testing…');
    try {
      const r = await testShippoConnection(shippoHttp, saved);
      const unsavedNote = shippoKey.trim() !== saved ? ' (NOTE: the field above has unsaved changes — this tested the SAVED key.)' : '';
      setShippoMsg((r.ok ? '✓ ' : '✗ ') + r.message + unsavedNote);
    } finally {
      setShippoTesting(false);
    }
  };

  useEffect(() => {
    if (groupBuy) {
      setGbName(groupBuy.name);
      setGbStatus(groupBuy.status);
      setGbStart(groupBuy.starts_on ? String(groupBuy.starts_on).slice(0, 10) : '');
      setGbEnd(groupBuy.ends_on ? String(groupBuy.ends_on).slice(0, 10) : '');
      setGbAdminFee(String(Number(groupBuy.admin_fee_usd)));
      setGbShipFee(String(Number(groupBuy.shipping_fee_usd)));
      setGbCashPct(String(Number(groupBuy.cash_processor_fee_pct)));
      setGbTolerance(String(Number(groupBuy.reconcile_tolerance_usd)));
    }
  }, [groupBuy?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveKeys = async () => {
    setKeysMsg('');
    try {
      await doSaveSetting({ key: 'moralis_api_key', value: moralisKey.trim() });
      await doSaveSetting({ key: 'helius_api_key', value: heliusKey.trim() });
      reloadSettings();
      setKeysMsg('Saved.');
    } catch (e: unknown) {
      setKeysMsg(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  const saveB44 = async () => {
    setB44Msg('');
    try {
      await doSaveSetting({ key: 'base44_app_id', value: b44AppId.trim() });
      await doSaveSetting({ key: 'base44_token', value: b44Token.trim() });
      reloadSettings();
      setB44Msg('Saved.');
    } catch (e: unknown) {
      setB44Msg(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  // every wallet write goes through one audited database function; the
  // Settings wallet keys follow the default wallet by trigger, never from here
  const runWalletWrite = async (write: () => Promise<unknown>, done: string) => {
    setWalletBusy(true); setWalletMsg(null);
    try {
      const res = await write() as unknown[] | null;
      if (!Array.isArray(res) || res.length === 0) throw new Error('Nothing was saved. Reload and try again.');
      setWalletMsg({ ok: true, text: done });
      return true;
    } catch (e: unknown) {
      setWalletMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to save the wallet.' });
      return false;
    } finally {
      setWalletBusy(false);
      reloadWallets(); reloadSettings();
    }
  };

  // only a default with no address yet gets one here (1790106000)
  const saveWalletAddress = async (w: WalletRow) => {
    const address = (walletEdits[w.id] ?? '').trim();
    const ok = await runWalletWrite(() => doSetWalletAddress({ wallet_id: w.id, address, actor: userName }), `${w.name} saved.`);
    if (ok) setWalletEdits(m => { const n = { ...m }; delete n[w.id]; return n; });
  };

  const addWallet = async () => {
    const name = nwName.trim();
    const address = nwAddress.trim();
    if (!name) { setWalletMsg({ ok: false, text: 'Give the wallet a name.' }); return; }
    if (!isWalletAddress(nwNetwork, address)) {
      setWalletMsg({ ok: false, text: `That is not a valid ${nwNetwork === 'evm' ? 'ETH / Base' : 'Solana'} address.` });
      return;
    }
    const ok = await runWalletWrite(() => doAddWallet({ name, network: nwNetwork, address, actor: userName }),
      `${name} added${nwNetwork === 'evm' ? ' on ETH and Base' : ' on Solana'}. Pick it in Campaign Setup → Payment options.`);
    if (ok) { setNwName(''); setNwAddress(''); }
  };

  const makeDefault = async (g: WalletGroup<WalletRow>) => {
    const ok = await runWalletWrite(() => doSetDefaultWallet({ wallet_id: g.rows[0].id, actor: userName }),
      `${g.name} is now the default: base44, pasted and manual orders are checked against it.`);
    if (ok) setConfirmDefault(null);
  };

  const setGroupActive = (g: WalletGroup<WalletRow>, active: boolean) =>
    runWalletWrite(() => doSetWalletActive({ wallet_id: g.rows[0].id, active, actor: userName }),
      active ? `${g.name} is active again.` : `${g.name} retired: it no longer counts in wallet coverage or the Planner.`);

  const saveCampaign = async (confirmed = false) => {
    if (!groupBuy) return;
    setGbMsg('');
    const leavingOpen = groupBuy.status === 'open' && gbStatus !== 'open';
    if (leavingOpen && !confirmed) { setConfirmStatus(true); return; }
    setConfirmStatus(false);
    try {
      await doUpdateGb({
        id: groupBuy.id, name: gbName, status: gbStatus, starts_on: gbStart, ends_on: gbEnd,
        admin_fee_usd: Number(gbAdminFee), shipping_fee_usd: Number(gbShipFee),
        cash_processor_fee_pct: Number(gbCashPct), reconcile_tolerance_usd: Number(gbTolerance),
        notes: groupBuy.notes || '',
      });
      reloadGroupBuys();
      setGbMsg('Saved.');
    } catch (e: unknown) {
      setGbMsg(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  const createCampaign = async () => {
    const name = newName.trim();
    if (!name) { setNewMsg('Name required.'); return; }
    // Number('') is 0: a cleared fee field must be an error, never a silent
    // zero-fee campaign. Explicit "0" is allowed when a fee really is zero.
    const raw = [newAdminFee, newShipFee, newCashPct].map(v => v.trim());
    if (raw.some(v => v === '')) { setNewMsg('Enter all three fees — type 0 only if a fee really is zero.'); return; }
    const [admin, ship, cash] = raw.map(Number);
    if (![admin, ship, cash].every(n => Number.isFinite(n) && n >= 0)) { setNewMsg('Fees must be numbers (0 or more).'); return; }
    setNewMsg(''); setCreatedName('');
    try {
      const res = await doCreateGb({ name, starts_on: '', ends_on: '', admin_fee_usd: admin, shipping_fee_usd: ship, cash_processor_fee_pct: cash }) as { id: number | string }[] | null;
      const newId = Array.isArray(res) && res[0] ? Number(res[0].id) : null;
      setNewName('');
      reloadGroupBuys();
      if (newId != null) { setPendingSelect(newId); setCreatedName(name); }
      else setNewMsg('Created — select it from the campaign picker.');
    } catch (e: unknown) {
      setNewMsg(e instanceof Error ? e.message : 'Failed to create');
    }
  };

  const addParty = () => {
    const name = newParty.trim();
    if (!name) return;
    // 'paige' vs 'Paige' would become two DB rows — treat names
    // case-insensitively and keep the casing that already exists
    if (!splitParties.some(p => p.toLowerCase() === name.toLowerCase())) {
      setSplitEdits(m => ({ ...m, [name]: '' }));
    }
    setNewParty('');
    setSplitMsg('');
  };

  const saveSplits = async () => {
    setSplitMsg('');
    let total = 0;
    const values: { party: string; pct: number }[] = [];
    for (const p of splitParties) {
      const raw = splitVal(p);
      // a freshly added person left blank should not silently become
      // a permanent 0% row
      if (!splits.some(s => s.party === p) && raw.trim() === '') {
        setSplitMsg(`Set a percentage for ${p}, or remove them.`); return;
      }
      const pct = Number(raw);
      if (Number.isNaN(pct)) { setSplitMsg(`${p}'s percentage isn't a number.`); return; }
      // 0% rows are still written — skipping them would leave a zeroed
      // party's OLD percentage alive in the DB and the stored splits over 100
      values.push({ party: p, pct }); total += pct;
    }
    if (Math.abs(total - 100) > 0.01) { setSplitMsg(`Splits must total 100% (currently ${+total.toFixed(2)}%).`); return; }
    setSplitSaving(true);
    try {
      for (const v of values) {
        await doSaveSplit({ group_buy_id: groupBuyId, party: v.party, pct: v.pct });
      }
      reloadPnl();
      setSplitMsg('Saved.');
    } catch (e: unknown) {
      setSplitMsg(e instanceof Error ? e.message : 'Failed to save splits');
    } finally {
      setSplitSaving(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2 text-gradient">
          <SettingsIcon className="h-6 w-6 text-cyan-300" /> Settings
        </h1>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">New campaign</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-[1fr_8rem_8rem_8rem_auto] gap-2 items-end">
            <div className="space-y-1 col-span-2 sm:col-span-1">
              <Label className="text-xs">Name</Label>
              <Input ref={newNameRef} placeholder="e.g. Mixed Buy #6" value={newName} onChange={e => setNewName(e.target.value)} className="h-9"
                onKeyDown={e => { if (e.key === 'Enter') createCampaign(); }} />
            </div>
            <Field label="Admin fee $ / order" value={newAdminFee} onChange={setNewAdminFee} />
            <Field label="Shipping fee $ / order" value={newShipFee} onChange={setNewShipFee} />
            <Field label="Cash processor fee %" value={newCashPct} onChange={setNewCashPct} />
            <Button size="sm" className="h-9" onClick={createCampaign} disabled={!newName.trim() || !newAdminFee.trim() || !newShipFee.trim() || !newCashPct.trim()}>Create campaign</Button>
          </div>
          {createdName && (
            <p className="text-sm text-emerald-300">
              Created and selected: <span className="font-medium">{createdName}</span>. Next: <Link to="/storefront" className="text-cyan-300 hover:underline">Campaign Setup →</Link>
            </p>
          )}
          {newMsg && <p className="text-sm text-amber-300">{newMsg}</p>}
          <p className="text-xs text-muted-foreground">A new campaign starts as a draft on no ordering platform. Fees can be changed below once it is selected.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Campaign — {groupBuy?.name}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="Name" value={gbName} onChange={setGbName} />
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select value={gbStatus} onValueChange={setGbStatus}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {['draft', 'open', 'closed', 'ordering', 'fulfillment', 'complete'].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Field label="Starts" value={gbStart} onChange={setGbStart} type="date" />
            <Field label="Ends" value={gbEnd} onChange={setGbEnd} type="date" />
            <Field label="Admin fee $ / order" value={gbAdminFee} onChange={setGbAdminFee} />
            <Field label="Shipping fee $ / order" value={gbShipFee} onChange={setGbShipFee} />
            <Field label="Cash processor fee %" value={gbCashPct} onChange={setGbCashPct} />
            <Field label="Recon tolerance $" value={gbTolerance} onChange={setGbTolerance} />
          </div>
          {gbMsg && <p className="text-sm text-muted-foreground">{gbMsg}</p>}
          {confirmStatus ? (
            <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
              <p className="font-semibold text-amber-200">Set {groupBuy?.name} to "{gbStatus}"?</p>
              <p>It is open now. Leaving "open" means members can no longer place orders{groupBuy?.storefront_published ? ' (it stays visible on the storefront as a published campaign)' : ''}. Fees and dates save with it.</p>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => saveCampaign(true)}>Yes, set {gbStatus}</Button>
                <Button size="sm" variant="outline" onClick={() => { setConfirmStatus(false); setGbStatus(groupBuy?.status ?? gbStatus); }}>Cancel</Button>
              </div>
            </div>
          ) : (
            <Button size="sm" onClick={() => saveCampaign()}>Save campaign</Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Profit split (this campaign)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {pnlLoading && splitParties.length === 0 ? (
            <p className="text-sm text-muted-foreground">Loading splits…</p>
          ) : splitParties.length === 0 ? (
            <p className="text-sm text-muted-foreground">No one shares this campaign's profit yet — add each person below, then set the percentages.</p>
          ) : (
            <div className="flex flex-wrap gap-3 items-end">
              {splitParties.map(party => {
                const unsaved = !splits.some(s => s.party === party);
                const removeLabel = unsaved ? `Remove ${party} (not saved yet)` : `Remove ${party} from this campaign's split`;
                return (
                  <div key={party} className={`space-y-1 ${removingParty === party ? 'opacity-50' : ''}`}>
                    <Label className="text-xs">{party} %{unsaved && <span className="text-amber-300"> · unsaved</span>}</Label>
                    <div className="flex items-center gap-1">
                      <Input
                        inputMode="decimal" placeholder="0"
                        value={splitVal(party)}
                        onChange={e => setSplitEdits(m => ({ ...m, [party]: e.target.value }))}
                        className="h-9 w-24"
                      />
                      <button className="h-9 w-9 -m-1 flex items-center justify-center shrink-0 text-xs opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:outline-none rounded disabled:opacity-30"
                        title={removeLabel} aria-label={removeLabel} disabled={removingParty !== null}
                        onClick={() => removeParty(party)}>✕</button>
                    </div>
                  </div>
                );
              })}
              <p className="text-xs text-muted-foreground pb-2.5">
                Total: <span className={Math.abs(splitTotal - 100) <= 0.01 ? 'text-emerald-300 font-medium' : 'text-amber-300 font-medium'}>
                  {Number.isNaN(splitTotal) ? '?' : +splitTotal.toFixed(2)}</span> of 100
              </p>
            </div>
          )}
          <div className="flex gap-2 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Add person</Label>
              <Input placeholder="e.g. Paige" value={newParty} onChange={e => setNewParty(e.target.value)} className="h-9 w-40"
                onKeyDown={e => { if (e.key === 'Enter') addParty(); }} />
            </div>
            <Button size="sm" variant="outline" className="h-9" disabled={!newParty.trim()} onClick={addParty}>Add</Button>
          </div>
          {splitMsg && <p className={`text-sm ${splitMsg === 'Saved.' || splitMsg.startsWith('Removed ') ? 'text-muted-foreground' : 'text-amber-300'}`}>{splitMsg}</p>}
          <Button size="sm" disabled={splitSaving} onClick={saveSplits}>{splitSaving ? 'Saving…' : 'Save splits'}</Button>
          <p className="text-xs text-muted-foreground">Percentages must total 100. ✕ removes a person from this campaign; anyone with adjustments attributed to them must be 0% instead. New people save on Save splits.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Ordering app (base44)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="App ID (from the base44 editor URL)" value={b44AppId} onChange={setB44AppId} placeholder="69157b827c06411f4ed6bf0f" />
            <Field label="API JWT" value={b44Token} onChange={setB44Token} type="password" />
          </div>
          {b44Msg && <p className="text-sm text-muted-foreground">{b44Msg}</p>}
          <Button size="sm" onClick={saveB44}>Save ordering app</Button>
          <p className="text-xs text-muted-foreground">
            Used by Products → Ordering app to pull each campaign's product list. Leave App ID blank to use the default.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Shippo (package tracking & transfer labels)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Shippo API token" value={shippoKey} onChange={setShippoKey} type="password" placeholder="shippo_live_… or shippo_test_…" />
            <Field label="Default box tare (oz)" value={boxTare} onChange={setBoxTare} placeholder="e.g. 6" />
          </div>
          <p className="text-xs text-muted-foreground -mt-1">
            Tare = empty box + packaging weight, added to the shipping modal's auto-calculated weight (product weights come from the Products page). Always adjustable per shipment.
          </p>
          {shippoKey.trim().toLowerCase().startsWith('shippo_test') && (
            <p className="text-xs rounded border border-amber-400/40 bg-amber-400/5 text-amber-200 p-2">
              TEST token — tracking data on the Receiving page will be simulated and auto-receive is disabled; labels purchased are test labels.
            </p>
          )}
          {shippoMsg && <p className="text-sm text-muted-foreground break-all">{shippoMsg}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={saveShippo}>Save Shippo token</Button>
            <Button size="sm" variant="outline" disabled={shippoTesting} onClick={testShippo}>{shippoTesting ? 'Testing…' : 'Test Shippo connection'}</Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Powers inbound package tracking and transfer label purchases on the Receiving page. Enable UPS in your Shippo dashboard (Carriers) to see UPS rates.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Assistant (Claude)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            "Ask" on the order sheet, "Explain these results" on Import and "Draft tracking email" in the ship dialog are read-only: the assistant explains reconciliation states, red import rows and an order's audited history, and drafts notes and emails you still review and submit. It has no way to change data itself. On the order sheet it can also propose a crypto payment fix as a card under its answer — nothing changes until you click Apply, which runs the same audited control as the sheet under your name.
          </p>
          <p className="text-xs text-muted-foreground">
            The API key is a header stored on the workspace's <span className="font-mono">Anthropic API</span> HTTP datasource — nothing in this app holds it (see <span className="font-mono">src/actions/assistant/DATASOURCE.md</span>). Member contact details are never sent and emails, phone numbers and handles inside notes are scrubbed (a name you typed into a note still travels with the note); every question is logged to the audit trail under your name.
          </p>
          {assistantMsg && <p className="text-sm text-muted-foreground break-all">{assistantMsg}</p>}
          <Button size="sm" variant="outline" disabled={assistantTesting} onClick={testAssistant}>{assistantTesting ? 'Testing…' : 'Test assistant connection'}</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Chain APIs & receiving wallets</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Moralis API key (ETH + BASE)" value={moralisKey} onChange={setMoralisKey} type="password" />
            <Field label="Helius API key (SOL)" value={heliusKey} onChange={setHeliusKey} type="password" />
          </div>
          {keysMsg && <p className="text-sm text-muted-foreground">{keysMsg}</p>}
          <Button size="sm" onClick={saveKeys}>Save keys</Button>
          <div className="space-y-5 pt-3 border-t">
            <section className="space-y-2" aria-labelledby="default-wallets-h">
              <div>
                <h3 id="default-wallets-h" className="text-sm font-medium">Default wallets</h3>
                <p className="text-xs text-muted-foreground">
                  base44, pasted and manual orders are checked against these, and so is any buy without its own wallet on that network.
                  A payment that did not land in the wallet its order was told to pay is never verified.
                  A wallet keeps its address, because its balance history and payments belong to it. To move a default, add the new wallet below and make it the default.
                </p>
              </div>
              {defaultWallets.map(w => (
                w.address ? (
                  <div key={w.id} className="space-y-0.5">
                    <div className="text-xs text-muted-foreground">{w.name} · {CHAIN_LABEL[w.chain] ?? w.chain}</div>
                    <div className="font-mono text-xs break-all">{w.address}</div>
                  </div>
                ) : (
                  // a fresh setup: the default has no address yet, set it once
                  <div key={w.id} className="flex items-end gap-2">
                    <div className="flex-1 space-y-1">
                      <Label htmlFor={`wallet-${w.id}`} className="text-xs">{w.name} · {CHAIN_LABEL[w.chain] ?? w.chain} (no address yet)</Label>
                      <Input
                        id={`wallet-${w.id}`}
                        value={walletEdits[w.id] ?? ''}
                        onChange={e => setWalletEdits(m => ({ ...m, [w.id]: e.target.value }))}
                        placeholder={w.chain === 'sol' ? 'Solana address' : '0x…'}
                        className="h-9 font-mono text-xs"
                      />
                    </div>
                    <Button size="sm" variant="outline" onClick={() => saveWalletAddress(w)}
                      disabled={walletBusy || !(walletEdits[w.id] ?? '').trim()}>Set</Button>
                  </div>
                )
              ))}
            </section>

            <section className="space-y-2" aria-labelledby="buy-wallets-h">
              <div>
                <h3 id="buy-wallets-h" className="text-sm font-medium">Buy wallets</h3>
                <p className="text-xs text-muted-foreground">
                  A buy's own wallets. Pick one in Campaign Setup → Payment options and that buy's payments are checked against it.
                  They count in wallet coverage, the Planner and the buy's rail cards, and vendor payments and refunds can be sent from them.
                  Retire one only once it is empty: a retired wallet drops out of coverage.
                </p>
              </div>
              {buyWallets.length === 0 && <p className="text-xs text-muted-foreground">None yet. Add one below.</p>}
              {buyWallets.map(g => (
                <div key={g.key} className="rounded-md border px-3 py-2 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className={`min-w-0 flex-1 ${g.active ? '' : 'text-muted-foreground'}`}>
                      <div className="text-sm font-medium">
                        {g.name}{' '}
                        <span className="text-xs font-normal text-muted-foreground">
                          {NETWORK_LABEL[g.family]}{g.active ? '' : ' · retired'}
                        </span>
                      </div>
                      <div className="font-mono text-xs text-muted-foreground break-all">{g.address}</div>
                      {g.optionCount > 0 && (
                        <div className="text-[11px] text-muted-foreground">
                          {g.activeOptionCount > 0 ? `Offered by ${g.activeOptionCount} active payment option${g.activeOptionCount === 1 ? '' : 's'}` : 'No active payment option'}
                          {g.optionCount > g.activeOptionCount ? ` · ${g.optionCount - g.activeOptionCount} retired` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      {g.active && confirmDefault !== g.key && (
                        <Button size="sm" variant="outline" disabled={walletBusy} onClick={() => { setWalletMsg(null); setConfirmDefault(g.key); }}>Make default</Button>
                      )}
                      {g.active ? (
                        <Button size="sm" variant="ghost" disabled={walletBusy || g.activeOptionCount > 0}
                          title={g.activeOptionCount > 0 ? 'Retire its payment options in Campaign Setup first' : undefined}
                          onClick={() => setGroupActive(g, false)}>Retire</Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={walletBusy} onClick={() => setGroupActive(g, true)}>Reactivate</Button>
                      )}
                    </div>
                  </div>
                  {g.active && g.activeOptionCount > 0 && (
                    <p className="text-[11px] text-muted-foreground">To retire it, retire its payment options in Campaign Setup first.</p>
                  )}
                  {confirmDefault === g.key && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs space-y-2">
                      <p>
                        base44, pasted and manual orders will be checked against {g.name} on {g.family === 'evm' ? 'ETH and Base' : 'Solana'} instead of the current default.
                        A payment still pending to the old default will no longer verify. Rail cards of buys checked against the default show both wallets from now on, since their money may sit in either.
                        Buys that point at their own wallets are not affected.
                      </p>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={walletBusy} onClick={() => makeDefault(g)}>Make it the default</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDefault(null)}>Cancel</Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </section>

            <section className="space-y-2 rounded-md border p-3" aria-labelledby="add-wallet-h">
              <h3 id="add-wallet-h" className="text-sm font-medium">Add wallet</h3>
              <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
                <Field label="Name" value={nwName} onChange={setNwName} placeholder="e.g. Buy 14" />
                <div className="space-y-1">
                  <Label className="text-xs">Network</Label>
                  <Select value={nwNetwork} onValueChange={v => setNwNetwork(v as WalletFamily)}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="evm">ETH + Base</SelectItem>
                      <SelectItem value="sol">Solana</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="new-wallet-address" className="text-xs">Address</Label>
                <Input id="new-wallet-address" value={nwAddress} onChange={e => setNwAddress(e.target.value)}
                  placeholder={nwNetwork === 'sol' ? 'Solana address' : '0x…'} className="h-9 font-mono text-xs" />
              </div>
              <p className="text-xs text-muted-foreground">
                {nwNetwork === 'evm'
                  ? 'One address is the same account on ETH and Base, so it is added on both.'
                  : 'Added on Solana.'}{' '}
                Add only a wallet we control: money moving between our own wallets is never counted as a member's payment.
              </p>
              <Button size="sm" onClick={addWallet} disabled={walletBusy}>Add wallet</Button>
            </section>

            {walletMsg && (
              <p role="status" className={`text-sm ${walletMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{walletMsg.text}</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
