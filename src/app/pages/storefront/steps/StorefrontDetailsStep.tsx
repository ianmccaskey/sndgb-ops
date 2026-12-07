import React, { useEffect, useRef, useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import upsertStorefrontCampaign from '@/actions/storefront/upsertStorefrontCampaign';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { CampaignSettingsRow } from './types';

/**
 * Step 3: what p2collective.app shows and numbers for this campaign: the
 * code that prefixes order numbers, the member-facing copy, the NEAR rail
 * and the insurance rate. Saving never changes who sees the campaign (the
 * action has no such input) and carries the version the page loaded, so a
 * row that moved on since is refused instead of overwritten.
 */

const CODE_RE = /^[A-Z0-9]{2,8}$/;
const insOf = (cs: CampaignSettingsRow | null) => (cs ? String(Number(cs.insurance_rate_pct)) : '1.27');
// a saved row without a NEAR rail is "Not offered" (never shown, or saved back, as Base); a new row starts on Base
const nearOf = (cs: CampaignSettingsRow | null) => (cs ? cs.near_default_rail ?? 'none' : 'base');

export function StorefrontDetailsStep({ groupBuyId, cs, csLoading, hasOrders, base44Linked, onSaved, onDirty }: {
  groupBuyId: number;
  cs: CampaignSettingsRow | null;
  csLoading: boolean;
  hasOrders: boolean;
  base44Linked: boolean;
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [doUpsert] = useMutateAction(upsertStorefrontCampaign);

  // form mirrors the stored row; re-seeded when the campaign or its row changes
  const [code, setCode] = useState('');
  const [descriptionMd, setDescriptionMd] = useState('');
  const [paymentInstructionsMd, setPaymentInstructionsMd] = useState('');
  const [nearDefaultRail, setNearDefaultRail] = useState('base');
  const [insuranceRatePct, setInsuranceRatePct] = useState('1.27');
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // A different campaign re-seeds the whole form; on the SAME campaign only
  // a field whose stored value changed is re-seeded, and a row that is
  // merely being re-read (null while loading) changes nothing, so an edit
  // typed here and not yet saved survives a write made elsewhere on the page.
  const seeded = useRef<{ id: number; v: Record<string, string> } | null>(null);
  useEffect(() => {
    const sameCampaign = seeded.current?.id === groupBuyId;
    if (!cs && csLoading && sameCampaign) return;
    const stored: Record<string, string> = {
      code: cs?.code ?? '', desc: cs?.description_md ?? '', pay: cs?.payment_instructions_md ?? '',
      near: nearOf(cs), ins: insOf(cs),
    };
    const setters: Record<string, (v: string) => void> = {
      code: setCode, desc: setDescriptionMd, pay: setPaymentInstructionsMd, near: setNearDefaultRail, ins: setInsuranceRatePct,
    };
    const prev = sameCampaign ? seeded.current!.v : null;
    for (const k of Object.keys(stored)) if (!prev || prev[k] !== stored[k]) setters[k](stored[k]);
    seeded.current = { id: groupBuyId, v: stored };
  }, [groupBuyId, csLoading, cs?.group_buy_id, cs?.code, cs?.description_md, cs?.payment_instructions_md, cs?.near_default_rail, cs?.insurance_rate_pct]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSaveMsg(null); }, [groupBuyId]);

  const codeOk = CODE_RE.test(code.trim().toUpperCase());
  // an untouched form for a campaign with no row yet is not "unsaved work"
  const dirty = cs
    ? code !== cs.code || descriptionMd !== (cs.description_md ?? '') || paymentInstructionsMd !== (cs.payment_instructions_md ?? '')
      || nearDefaultRail !== nearOf(cs) || insuranceRatePct !== insOf(cs)
    : code !== '' || descriptionMd !== '' || paymentInstructionsMd !== '';
  useEffect(() => { onDirty(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaveMsg(null);
    if (!codeOk) { setSaveMsg({ ok: false, text: 'Code must be 2–8 letters or digits (it prefixes every order number, e.g. 2026-MB6-014).' }); return; }
    setSaving(true);
    try {
      const res = await doUpsert({
        group_buy_id: groupBuyId,
        code: code.trim().toUpperCase(),
        expected_version: cs?.version ?? '',
        description_md: descriptionMd,
        payment_instructions_md: paymentInstructionsMd,
        near_default_rail: nearDefaultRail === 'none' ? '' : nearDefaultRail,
        insurance_rate_pct: insuranceRatePct.trim(),
      }) as unknown[] | null;
      const touched = Array.isArray(res) ? res.length > 0 : !!res;
      if (!touched) {
        setSaveMsg({ ok: false, text: base44Linked
          ? 'Refused: this campaign runs through the base44 ordering app. The storefront is for new campaigns: create the next buy from the campaign picker (+ New campaign…).'
          : hasOrders && cs && cs.code !== code.trim().toUpperCase()
            ? 'Refused: the code cannot change once orders carry it.'
            : cs
              ? 'Refused: these details changed since you loaded them (another admin or tab). Reload the page and reapply your edits.'
              : 'Refused: check the code (2–8 letters or digits), or reload — the campaign may have been set up elsewhere.' });
      } else {
        setSaveMsg({ ok: true, text: cs ? 'Saved.' : 'Saved. Next: payment options.' });
        onSaved();
      }
    } catch (e: unknown) {
      setSaveMsg({ ok: false, text: e instanceof Error ? e.message : 'Failed to save' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Storefront details</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {csLoading && !cs && <p className="text-sm text-muted-foreground">Loading…</p>}
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <div className="space-y-1">
            <Label htmlFor="sf-code">Code</Label>
            <Input id="sf-code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} maxLength={8} placeholder="e.g. MB6" className="font-mono" disabled={hasOrders} />
            <p className="text-xs text-muted-foreground">{hasOrders ? 'Frozen — orders carry it.' : 'Prefixes order numbers: 2026-CODE-001. It freezes with the first order.'}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sf-desc">Description (members see this under the campaign name)</Label>
            <Textarea id="sf-desc" value={descriptionMd} onChange={e => setDescriptionMd(e.target.value)} rows={3} />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="sf-pay">Payment instructions (shown on the campaign page above the lines)</Label>
          <Textarea id="sf-pay" value={paymentInstructionsMd} onChange={e => setPaymentInstructionsMd(e.target.value)} rows={3} placeholder="USDC, USDT or PYUSD on Ethereum or Solana; USDC or USDT on Base. Cash by Zelle, Venmo or PayPal adds the processor fee." />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>NEAR Intents settles to</Label>
            <Select value={nearDefaultRail} onValueChange={setNearDefaultRail}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="eth">Ethereum USDC</SelectItem>
                <SelectItem value="sol">Solana USDC</SelectItem>
                <SelectItem value="base">Base USDC</SelectItem>
                <SelectItem value="none">Not offered</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Members get &quot;Bitcoin, ETH or another coin&quot; at checkout only while the buy has an active USDC payment option on this network. The swap pays into that option&apos;s wallet, so an order already placed on another wallet can&apos;t switch to it.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sf-ins">Insurance rate (% of kits)</Label>
            <Input id="sf-ins" value={insuranceRatePct} onChange={e => setInsuranceRatePct(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" className="font-mono" />
            <p className="text-xs text-muted-foreground">Shippo is $1.27 per $100.</p>
          </div>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <Button onClick={save} disabled={saving || !codeOk || (!!cs && !dirty)}>{saving ? 'Saving…' : cs ? 'Save' : 'Save storefront details'}</Button>
          {cs && dirty && <span className="text-xs text-amber-300">Unsaved changes</span>}
          {saveMsg && !(saveMsg.ok && dirty) && <span role="status" className={`text-sm ${saveMsg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{saveMsg.text}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
