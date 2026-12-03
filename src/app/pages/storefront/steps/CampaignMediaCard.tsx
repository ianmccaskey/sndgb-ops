import React, { useEffect, useRef, useState } from 'react';
import { useLoadAction, useMutateAction } from '@uibakery/data';
import listCampaignMedia from '@/actions/storefront/listCampaignMedia';
import createCampaignMediaTicket from '@/actions/storefront/createCampaignMediaTicket';
import clearCampaignMedia from '@/actions/storefront/clearCampaignMedia';
import { useApp } from '@/app/AppContext';
import { rows } from '@/lib/rows';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ImageIcon, Loader2 } from 'lucide-react';
import { STOREFRONT_ORIGIN, campaignMediaUrl } from './types';

/**
 * The campaign's images on p2collective.app (1790106700; Ian 2026-12-02:
 * an image on the card members see on Home, a banner on the buy's page, and
 * one per product, each a still or a small MP4 loop). Part of step 3
 * (Storefront details); each image saves on its own as soon as it uploads.
 *
 * An upload is a one-time ticket: this page asks the database for one
 * (createCampaignMediaTicket, audited under the operator's name), then sends
 * the file straight to p2collective.app, which checks what the file really
 * is from its bytes, stores it in the media bucket and attaches it through
 * storefront.attach_campaign_media. No secret lives in this app. The size
 * and type checks here only save a pointless upload; the storefront and the
 * database decide.
 */

type Slot = 'card' | 'banner' | 'product';
type MediaRow = {
  group_buy_id: number; slot: Slot; group_buy_product_id: number | null; media_id: number;
  spaces_key: string; mime: string; bytes: string; width: number | null; height: number | null; set_by: string; set_at: string;
};
export type MediaLine = { group_buy_product_id: number; product_name: string; sku_code: string; mass_label?: string | null };

const MB = 1048576;
// no GIF: movement comes only as a video, which the storefront can pause and hold still for reduced motion
const STILLS = ['image/jpeg', 'image/png', 'image/webp'];
const LOOPS = ['video/mp4', 'video/webm'];
const ACCEPT = [...STILLS, ...LOOPS].join(',');
const loopCap = (slot: Slot) => (slot === 'product' ? 4 : 8);

const SLOT: Record<Slot, { title: string; where: string; ratio: string; aspect: string }> = {
  card: { title: 'Card image', where: 'Tops the buy’s card on Home and Group buys.', ratio: '16:9, e.g. 1600 × 900', aspect: 'aspect-video' },
  banner: { title: 'Banner', where: 'Across the top of the buy’s page.', ratio: '3:1, e.g. 2400 × 800', aspect: 'aspect-[3/1]' },
  product: { title: 'Product', where: 'Beside the line on the buy’s page.', ratio: 'square, e.g. 800 × 800', aspect: 'aspect-square' },
};
const limits = (slot: Slot) => `a still JPEG, PNG or WebP up to 2 MB, or an MP4 / WebM loop up to ${loopCap(slot)} MB`;

/** Why this file won't be taken, before it is sent; null = send it (the storefront checks the bytes either way). */
function fileProblem(slot: Slot, file: File): string | null {
  if (file.size <= 0) return 'That file is empty.';
  const type = file.type.toLowerCase();
  if (type === 'video/quicktime') return 'Export the loop as MP4 (H.264) or WebM: MOV files don’t play in every browser.';
  if (type === 'image/gif') return 'Export the animation as an MP4 or WebM loop: a GIF can’t be paused for members who turn motion off.';
  if (type && !STILLS.includes(type) && !LOOPS.includes(type)) return 'Upload a JPEG, PNG or WebP image, or an MP4 or WebM loop.';
  const video = LOOPS.includes(type);
  const cap = video ? loopCap(slot) : 2;
  if (type && file.size > cap * MB) return `Keep ${video ? 'the loop' : 'the image'} under ${cap} MB (this one is ${(file.size / MB).toFixed(1)} MB).`;
  return null;
}

const slotKey = (slot: Slot, lineId: number | null) => (slot === 'product' ? `product:${lineId}` : slot);

export function CampaignMediaCard({ groupBuyId, hasSettings, lines }: { groupBuyId: number; hasSettings: boolean; lines: MediaLine[] }) {
  const { userName } = useApp();
  const [rawMedia, mediaLoading, , reloadMedia] = useLoadAction(listCampaignMedia, [], { group_buy_id: groupBuyId }, { enabled: hasSettings });
  // rows a campaign switch left in flight belong to the other campaign: dropped
  const media = rows<MediaRow>(rawMedia).filter(m => Number(m.group_buy_id) === groupBuyId);
  const [doTicket] = useMutateAction(createCampaignMediaTicket);
  const [doClear] = useMutateAction(clearCampaignMedia);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ key: string; ok: boolean; text: string } | null>(null);
  // a message belongs to the campaign it was about
  useEffect(() => { setMsg(null); }, [groupBuyId]);

  const find = (slot: Slot, lineId: number | null) =>
    media.find(m => m.slot === slot && (slot !== 'product' || Number(m.group_buy_product_id) === lineId)) ?? null;

  const upload = async (slot: Slot, lineId: number | null, file: File) => {
    const key = slotKey(slot, lineId);
    const problem = fileProblem(slot, file);
    if (problem) { setMsg({ key, ok: false, text: problem }); return; }
    setBusy(key); setMsg(null);
    try {
      const res = await doTicket({ group_buy_id: groupBuyId, slot, group_buy_product_id: lineId ?? '', actor: userName }) as { ticket?: string }[] | null;
      const ticket = Array.isArray(res) ? res[0]?.ticket : undefined;
      if (!ticket) throw new Error('No upload ticket came back. Reload the page and try again.');
      let answer: Response;
      try {
        answer = await fetch(`${STOREFRONT_ORIGIN}/api/ops/campaign-media`, {
          method: 'POST',
          headers: { 'x-upload-ticket': ticket, 'content-type': 'application/octet-stream' },
          body: file,
        });
      } catch {
        throw new Error('p2collective.app could not be reached. Check the connection and try again.');
      }
      const body = await answer.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!answer.ok || !body?.ok) throw new Error(body?.error ?? `p2collective.app refused the file (${answer.status}). Try again.`);
      setMsg({ key, ok: true, text: 'Saved. Members see it within a few seconds.' });
    } catch (e: unknown) {
      setMsg({ key, ok: false, text: e instanceof Error ? e.message : 'The upload failed. Try again.' });
    } finally {
      setBusy(null);
      reloadMedia();
    }
  };

  const remove = async (slot: Slot, lineId: number | null, name: string) => {
    if (!window.confirm(`Remove the ${name}? Members stop seeing it at once.`)) return;
    const key = slotKey(slot, lineId);
    setBusy(key); setMsg(null);
    try {
      const res = await doClear({ group_buy_id: groupBuyId, slot, group_buy_product_id: lineId ?? '', actor: userName }) as { changed?: boolean }[] | null;
      setMsg({ key, ok: true, text: Array.isArray(res) && res[0]?.changed ? 'Removed.' : 'Already removed.' });
    } catch (e: unknown) {
      setMsg({ key, ok: false, text: e instanceof Error ? e.message : 'Failed to remove it.' });
    } finally {
      setBusy(null);
      reloadMedia();
    }
  };

  const slotProps = (slot: Slot, lineId: number | null, name: string) => {
    const key = slotKey(slot, lineId);
    return {
      slot, row: find(slot, lineId), busy: busy === key, locked: busy != null && busy !== key,
      message: msg?.key === key ? msg : null,
      onFile: (f: File) => upload(slot, lineId, f),
      onRemove: () => remove(slot, lineId, name),
    };
  };

  return (
    <Card className="mt-4">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Images</CardTitle>
        <p className="text-sm text-muted-foreground">What members see for this buy on p2collective.app: a still image or a short silent loop for each. Every image saves as soon as it uploads; none is required.</p>
      </CardHeader>
      <CardContent className="space-y-6">
        {!hasSettings ? (
          <p className="text-sm text-muted-foreground">Save the storefront details above first: images attach to the campaign’s storefront page.</p>
        ) : (
          <>
            {mediaLoading && media.length === 0 && <p className="text-sm text-muted-foreground">Loading…</p>}
            <div className="grid gap-6 md:grid-cols-2">
              <WideSlot {...slotProps('card', null, 'card image')} />
              <WideSlot {...slotProps('banner', null, 'banner')} />
            </div>
            <div>
              <h3 className="text-sm font-medium">Products</h3>
              <p className="text-xs text-muted-foreground">{SLOT.product.where} {SLOT.product.ratio} · {limits('product')}.</p>
              {lines.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">No product lines yet (step 2).</p>
              ) : (
                <ul className="mt-2 divide-y divide-border border-y border-border">
                  {lines.map(l => (
                    <ProductSlot key={l.group_buy_product_id} line={l} {...slotProps('product', Number(l.group_buy_product_id), `image of ${l.product_name}`)} />
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

type SlotProps = {
  slot: Slot; row: MediaRow | null; busy: boolean; locked: boolean;
  message: { ok: boolean; text: string } | null;
  onFile: (f: File) => void; onRemove: () => void;
};

function Preview({ row, className }: { row: MediaRow | null; className: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!row) {
    return (
      <div className={`${className} flex items-center justify-center rounded-md border border-dashed border-border bg-muted/20 text-muted-foreground`}>
        <ImageIcon className="h-5 w-5" aria-hidden />
      </div>
    );
  }
  const src = campaignMediaUrl(row.spaces_key);
  if (failed === src) {
    return <div className={`${className} flex items-center justify-center rounded-md border border-border bg-muted/20 p-2 text-center text-xs text-muted-foreground`}>Can’t show it here</div>;
  }
  return row.mime.startsWith('video/') ? (
    <video src={src} muted loop autoPlay playsInline preload="metadata" aria-hidden onError={() => setFailed(src)} className={`${className} rounded-md border border-border bg-black object-cover`} />
  ) : (
    <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} className={`${className} rounded-md border border-border bg-black object-cover`} />
  );
}

function Controls({ row, busy, locked, onFile, onRemove, size }: SlotProps & { size: 'sm' | 'default' }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        ref={input} type="file" accept={ACCEPT} className="hidden"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }}
      />
      <Button type="button" size={size} variant={row ? 'outline' : 'default'} disabled={busy || locked} onClick={() => input.current?.click()}>
        {busy ? <><Loader2 className="animate-spin" /> Working…</> : row ? 'Replace…' : 'Upload…'}
      </Button>
      {row && <Button type="button" size={size} variant="ghost" disabled={busy || locked} onClick={onRemove}>Remove</Button>}
    </div>
  );
}

function Details({ row }: { row: MediaRow | null }) {
  if (!row) return null;
  const kind = row.mime.startsWith('video/') ? 'Loop' : 'Image';
  const dims = row.width && row.height ? ` · ${row.width} × ${row.height}` : '';
  return <p className="text-xs text-muted-foreground">{kind} · {(Number(row.bytes) / MB).toFixed(1)} MB{dims} · {row.set_by}</p>;
}

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  if (!message) return null;
  return <p role="status" className={`text-sm ${message.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{message.text}</p>;
}

function WideSlot(p: SlotProps) {
  const s = SLOT[p.slot];
  return (
    <div className="space-y-2">
      <div>
        <h3 className="text-sm font-medium">{s.title}</h3>
        <p className="text-xs text-muted-foreground">{s.where} {s.ratio} · {limits(p.slot)}.</p>
      </div>
      <Preview row={p.row} className={`w-full ${s.aspect}`} />
      <Details row={p.row} />
      <Controls {...p} size="sm" />
      <Message message={p.message} />
    </div>
  );
}

function ProductSlot({ line, ...p }: SlotProps & { line: MediaLine }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <Preview row={p.row} className="h-14 w-14 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm">
          <span className="font-mono text-xs text-muted-foreground">{line.sku_code}</span>{' '}
          {line.product_name}{line.mass_label ? <span className="text-muted-foreground"> {line.mass_label}</span> : null}
        </p>
        <Details row={p.row} />
        <Message message={p.message} />
      </div>
      <Controls {...p} size="sm" />
    </li>
  );
}
