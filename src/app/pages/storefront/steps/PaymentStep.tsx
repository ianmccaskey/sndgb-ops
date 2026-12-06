import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutateAction } from '@uibakery/data';
import addStorefrontPaymentOption from '@/actions/storefront/addStorefrontPaymentOption';
import setStorefrontPaymentOptionActive from '@/actions/storefront/setStorefrontPaymentOptionActive';
import addReceivingWallet from '@/actions/financials/addReceivingWallet';
import { shortAddress } from '@/lib/receivingWallet';
import { isWalletAddress, NETWORK_LABEL, type WalletFamily } from '@/lib/walletRows';
import { useApp } from '@/app/AppContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/Field';
import { RAIL_LABEL, type OptionRow, type WalletRow } from './types';

/**
 * Step 4: the wallets and handles members may pay on. A crypto option is
 * one of our wallets (1790106000), picked, never typed; a wallet this buy
 * needs that does not exist yet is added in place through the same audited
 * function Settings uses (`add_receiving_wallet`). Defaults, retiring and
 * "make default" stay in Settings: wallets are shared by every campaign.
 */
export function PaymentStep({ groupBuyId, hasSettings, options, wallets, reloadOptions, reloadWallets }: {
  groupBuyId: number;
  hasSettings: boolean;
  options: OptionRow[];
  wallets: WalletRow[];
  reloadOptions: () => void;
  reloadWallets: () => void;
}) {
  const { userName, reloadSettings } = useApp();
  const [doAddOpt] = useMutateAction(addStorefrontPaymentOption);
  const [doSetActive] = useMutateAction(setStorefrontPaymentOptionActive);
  const [doAddWallet] = useMutateAction(addReceivingWallet);

  // retiring an option members were told to pay is confirmed, not a bare switch
  const [retireConfirm, setRetireConfirm] = useState<OptionRow | null>(null);

  // new payment option
  const [optRail, setOptRail] = useState('eth');
  const [optToken, setOptToken] = useState('USDC');
  const [optAddress, setOptAddress] = useState('');
  const [optWalletId, setOptWalletId] = useState('');
  const [optLabel, setOptLabel] = useState('');
  const [optMsg, setOptMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [optBusy, setOptBusy] = useState(false);
  const railWallets = wallets.filter(w => w.active && w.address && w.chain === optRail);
  const changeRail = (rail: string) => {
    setOptRail(rail);
    setOptToken(rail === 'cash' ? 'ZELLE' : 'USDC');
    setOptWalletId('');
  };
  useEffect(() => { setOptMsg(null); setRetireConfirm(null); setOptAddress(''); setOptWalletId(''); setOptLabel(''); }, [groupBuyId]);

  const addOption = async () => {
    if (!hasSettings) return;
    setOptMsg(null);
    const cash = optRail === 'cash';
    setOptBusy(true);
    try {
      const res = await doAddOpt({
        group_buy_id: groupBuyId, rail: optRail, token: optToken,
        address: cash ? optAddress : '', wallet_id: cash ? '' : optWalletId,
        label: optLabel, sort: String(options.length),
      }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) {
        setOptMsg({ ok: false, text: cash ? 'Refused: enter the handle members pay (email, phone or @username) and a method.' : 'Refused: pick one of our wallets (the token must be USDC or USDT, or PYUSD on Ethereum or Solana).' });
        return;
      }
      setOptAddress(''); setOptWalletId(''); setOptLabel(''); setOptMsg({ ok: true, text: 'Added.' });
      reloadOptions(); reloadWallets();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to add';
      setOptMsg({ ok: false, text: /unique|duplicate/i.test(msg) ? 'That wallet/handle is already on this campaign (retire and re-add to change its label).' : msg });
    } finally {
      setOptBusy(false);
    }
  };

  const toggleOption = async (o: OptionRow) => {
    setOptMsg(null);
    try {
      const res = await doSetActive({ id: o.id, group_buy_id: groupBuyId, active: String(!o.active) }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) setOptMsg({ ok: false, text: 'Refused: a campaign that is published or shown to testers must keep one active payment option — add the replacement first, or hide the campaign.' });
      reloadOptions(); reloadWallets();
    } catch (e: unknown) {
      setOptMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to update' });
    }
  };

  // ── add a wallet in place ──
  const [nwOpen, setNwOpen] = useState(false);
  const [nwName, setNwName] = useState('');
  const [nwNetwork, setNwNetwork] = useState<WalletFamily>('evm');
  const [nwAddress, setNwAddress] = useState('');
  const [nwMsg, setNwMsg] = useState('');
  const [nwBusy, setNwBusy] = useState(false);
  const openAddWallet = () => {
    setNwNetwork(optRail === 'sol' ? 'sol' : 'evm');
    setNwMsg('');
    setNwOpen(true);
  };
  const addWallet = async () => {
    const name = nwName.trim();
    const address = nwAddress.trim();
    if (!name) { setNwMsg('Give the wallet a name.'); return; }
    if (!isWalletAddress(nwNetwork, address)) { setNwMsg(`That is not a valid ${nwNetwork === 'evm' ? 'ETH / Base' : 'Solana'} address.`); return; }
    setNwMsg(''); setNwBusy(true);
    try {
      const res = await doAddWallet({ name, network: nwNetwork, address, actor: userName }) as { id: number | string; chain: string }[] | null;
      if (!Array.isArray(res) || res.length === 0) throw new Error('Nothing was saved. Reload and try again.');
      // an EVM wallet comes back as two rows (ETH and Base): pick the one on
      // the rail being added, and move a cash rail to the wallet's network
      const rail = res.some(r => r.chain === optRail) ? optRail : res[0].chain;
      const row = res.find(r => r.chain === rail) ?? res[0];
      if (rail !== optRail) { setOptRail(rail); setOptToken('USDC'); }
      setOptWalletId(String(row.id));
      setOptMsg({ ok: true, text: `${name} added${nwNetwork === 'evm' ? ' on ETH and Base' : ' on Solana'} and picked below. Press Add to offer it on this campaign.` });
      setNwOpen(false); setNwName(''); setNwAddress('');
    } catch (e: unknown) {
      setNwMsg(e instanceof Error ? e.message : 'Failed to save the wallet.');
    } finally {
      setNwBusy(false);
      reloadWallets(); reloadSettings();
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Payment options</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Wallets and handles members may pay on. Each order's payment is verified against the wallet it was told to pay, so this buy can use its own wallets rather than the defaults. An option cannot be edited in place — retire it and add the new one, so every order keeps pointing at what it was told to pay. Retired options vanish from unpaid orders and the storefront refuses new claims against them.
        </p>
        {options.length > 0 && (
          <div className="border rounded overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rail</TableHead>
                  <TableHead>Token / method</TableHead>
                  <TableHead>Address / handle</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead className="text-right">Orders</TableHead>
                  <TableHead>Active</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {options.map(o => (
                  <TableRow key={o.id} className={o.active ? '' : 'opacity-60'}>
                    <TableCell>{RAIL_LABEL[o.rail] ?? o.rail}</TableCell>
                    <TableCell className="font-mono text-xs">{o.token}</TableCell>
                    <TableCell className="max-w-[260px]" title={o.address}>
                      {o.wallet_name && <div className="text-xs truncate">{o.wallet_name}</div>}
                      <div className="font-mono text-xs truncate">{o.address}</div>
                    </TableCell>
                    <TableCell>{o.label}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{o.orders_using}</TableCell>
                    <TableCell><Switch checked={o.active} onCheckedChange={() => { if (o.active && Number(o.orders_using) > 0) setRetireConfirm(o); else toggleOption(o); }} aria-label={o.active ? 'Retire' : 'Reinstate'} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {retireConfirm && (
          <div className="rounded border border-amber-400/40 bg-amber-400/5 p-3 text-sm space-y-2">
            <p className="font-semibold text-amber-200">Retire {retireConfirm.label || `${RAIL_LABEL[retireConfirm.rail] ?? retireConfirm.rail} ${retireConfirm.token}`}?</p>
            <p>{retireConfirm.orders_using} order(s) were told to pay this address. Unpaid ones will be shown the remaining options; the storefront refuses new claims against it. Add the replacement first if there is one.</p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => { const o = retireConfirm; setRetireConfirm(null); toggleOption(o); }}>Retire</Button>
              <Button size="sm" variant="outline" onClick={() => setRetireConfirm(null)}>Keep</Button>
            </div>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-[8rem_8rem_1fr_10rem_auto] items-end">
          <div className="space-y-1">
            <Label>Rail</Label>
            <Select value={optRail} onValueChange={changeRail}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="eth">Ethereum</SelectItem>
                <SelectItem value="sol">Solana</SelectItem>
                <SelectItem value="base">Base</SelectItem>
                <SelectItem value="cash">Cash</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="opt-token">{optRail === 'cash' ? 'Method' : 'Token'}</Label>
            {optRail === 'cash' ? (
              <Select value={optToken} onValueChange={setOptToken}>
                <SelectTrigger id="opt-token"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ZELLE">Zelle</SelectItem>
                  <SelectItem value="VENMO">Venmo</SelectItem>
                  <SelectItem value="PAYPAL">PayPal</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <Select value={optToken} onValueChange={setOptToken}>
                <SelectTrigger id="opt-token"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="USDC">USDC</SelectItem>
                  <SelectItem value="USDT">USDT</SelectItem>
                  {/* PYUSD exists on Ethereum and Solana only: nothing counts it on Base (1790108900) */}
                  {optRail !== 'base' && <SelectItem value="PYUSD">PYUSD</SelectItem>}
                </SelectContent>
              </Select>
            )}
          </div>
          {optRail === 'cash' ? (
            <div className="space-y-1">
              <Label htmlFor="opt-address">Handle (email, phone or @name)</Label>
              <Input id="opt-address" value={optAddress} onChange={e => setOptAddress(e.target.value.trim())} className="font-mono" placeholder="pay@…" />
            </div>
          ) : (
            <div className="space-y-1 min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="opt-wallet">Wallet</Label>
                <button type="button" className="text-xs text-cyan-300 hover:underline focus-visible:outline-none focus-visible:underline" onClick={openAddWallet}>Add a wallet…</button>
              </div>
              <Select value={optWalletId} onValueChange={setOptWalletId} disabled={railWallets.length === 0}>
                <SelectTrigger id="opt-wallet" className="min-w-0">
                  <SelectValue placeholder={railWallets.length === 0 ? `No ${RAIL_LABEL[optRail]} wallets yet` : 'Pick one of our wallets'} />
                </SelectTrigger>
                <SelectContent>
                  {railWallets.map(w => (
                    <SelectItem key={w.id} value={String(w.id)}>
                      {w.name}{w.is_default ? ' (default)' : ''} · <span className="font-mono">{shortAddress(w.address!)}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="opt-label">Label (optional)</Label>
            <Input id="opt-label" value={optLabel} onChange={e => setOptLabel(e.target.value)} placeholder="Main wallet" />
          </div>
          <Button onClick={addOption} disabled={optBusy || !hasSettings || !optToken || (optRail === 'cash' ? !optAddress : !optWalletId)}>{optBusy ? 'Adding…' : 'Add'}</Button>
        </div>
        {optRail !== 'cash' && (
          <p className="text-xs text-muted-foreground">
            An ETH wallet is added on Base too, so either rail can use it. Each option asks for one token: to take USDC, USDT and PYUSD on the same wallet, add an option for each (PYUSD on Ethereum or Solana only). Defaults, retiring and every wallet we hold are in{' '}
            <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">Settings → Receiving wallets</Link>.
          </p>
        )}
        {optMsg && <p role="status" className={`text-sm ${optMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{optMsg.text}</p>}
      </CardContent>

      <Dialog open={nwOpen} onOpenChange={o => { if (!nwBusy) setNwOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add a wallet</DialogTitle>
            <DialogDescription>One of our receiving wallets, for any campaign to offer. Its address can never be edited afterwards: a new address is a new wallet.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 grid-cols-2">
              <Field label="Name">
                <Input autoFocus placeholder="e.g. Buy 15 wallet" value={nwName} onChange={e => setNwName(e.target.value)} className="h-9 w-full" />
              </Field>
              <Field label="Network">
                <Select value={nwNetwork} onValueChange={v => setNwNetwork(v as WalletFamily)}>
                  <SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="evm">{NETWORK_LABEL.evm}</SelectItem>
                    <SelectItem value="sol">{NETWORK_LABEL.sol}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <Field label="Address" hint="Paste it; check the first and last characters against the wallet app before adding.">
              <Input value={nwAddress} onChange={e => setNwAddress(e.target.value.trim())} className="h-9 w-full font-mono text-xs" spellCheck={false} />
            </Field>
            {nwMsg && <p role="alert" className="text-sm text-rose-400">{nwMsg}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={addWallet} disabled={nwBusy || !nwName.trim() || !nwAddress.trim()}>{nwBusy ? 'Adding…' : 'Add wallet'}</Button>
              <Button size="sm" variant="outline" onClick={() => setNwOpen(false)} disabled={nwBusy}>Cancel</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
