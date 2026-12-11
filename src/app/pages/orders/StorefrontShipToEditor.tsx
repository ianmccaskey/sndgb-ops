import React, { useState } from 'react';
import { useMutateAction } from '@uibakery/data';
import getStorefrontShipTo from '@/actions/storefront/getStorefrontShipTo';
import correctStorefrontShipTo from '@/actions/storefront/correctStorefrontShipTo';
import { useApp } from '@/app/AppContext';
import { useAutoImport } from '@/app/AutoImport';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { dbText, firstRow } from '@/lib/rows';

type ShipToRow = {
  contact_name: string | null; contact_phone: string | null;
  address_line1: string | null; address_line2: string | null; city: string | null; state_code: string | null; postal_code: string | null;
  version: string; blocked: string | null; has_direct_lines: boolean | null;
  /** every payment of the order the correction moves together, oldest first: "2026-E2-031, 2026-E2-057" */
  orders: string | null;
};

type Form = { name: string; phone: string; street1: string; street2: string; city: string; state: string; zip: string; reason: string };

/**
 * The order sheet's "Correct ship-to" for a p2collective.app order
 * (1790109300). A member changes the ship-to of their order themselves on
 * p2collective.app until a box exists for it (1790110500); this is the
 * organizers' way in, by the same rule (storefront.order_ship_to_set), and
 * every payment of an order paid in parts changes together. The form loads the ship-to the
 * STOREFRONT holds now (getStorefrontShipTo: Ops' copy may lag it by one
 * import) with its version and, when it can't be corrected, the database's
 * sentence why; saving writes the storefront order and Ops' copy together
 * through correct_storefront_ship_to, compare-and-set on that version, with a
 * reason. The database refuses a move into or out of Alaska, Hawaii or a US
 * territory (it re-prices the order) and holds every other rule.
 */
export function StorefrontShipToEditor({ orderId, onSaved }: { orderId: number; onSaved: () => void }) {
  const { userName, groupBuyId } = useApp();
  const autoImport = useAutoImport();
  const [doRead] = useMutateAction(getStorefrontShipTo);
  const [doCorrect] = useMutateAction(correctStorefrontShipTo);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<ShipToRow | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    setBusy(true); setMsg(null);
    try {
      const row = firstRow<ShipToRow>(await doRead({ order_id: orderId }) as unknown[]);
      if (!row) { setMsg({ ok: false, text: 'This order\'s p2collective.app order was not found. Reload the order and try again.' }); return; }
      setLoaded(row);
      setForm({
        name: row.contact_name ?? '', phone: dbText(row.contact_phone),
        street1: dbText(row.address_line1), street2: dbText(row.address_line2),
        city: row.city ?? '', state: row.state_code ?? '', zip: dbText(row.postal_code), reason: '',
      });
      setOpen(true);
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The ship-to could not be read.' });
    } finally {
      setBusy(false);
    }
  };

  const close = () => { setOpen(false); setLoaded(null); setForm(null); };

  const save = async () => {
    if (!loaded || !form) return;
    if (!form.reason.trim()) { setMsg({ ok: false, text: 'Say why the ship-to is being corrected.' }); return; }
    setBusy(true); setMsg(null);
    try {
      const row = firstRow<{ order_number: string; changed: boolean }>(await doCorrect({
        order_id: orderId, expected_version: loaded.version,
        name: form.name, phone: form.phone, street1: form.street1, street2: form.street2,
        city: form.city, state: form.state, zip: form.zip, reason: form.reason, actor: userName,
      }) as unknown[]);
      if (!row) { setMsg({ ok: false, text: 'No answer came back. Reload the order to see whether the ship-to changed.' }); return; }
      close();
      if (!row.changed) { setMsg({ ok: true, text: 'Nothing differed from the ship-to it has, so nothing was changed.' }); return; }
      const together = (loaded.orders ?? '').split(', ').filter(Boolean);
      setMsg({ ok: true, text: `Ship-to corrected on p2collective.app and here${together.length > 1 ? ` for every payment of the order (${together.join(', ')})` : ''}. The member sees it on their order page now.` });
      onSaved();
      if (groupBuyId != null) autoImport.runNow(groupBuyId, 'Ship-to corrected from Ops');
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'The ship-to could not be corrected.' });
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(f => (f ? { ...f, [k]: k === 'state' ? e.target.value.toUpperCase() : e.target.value } : f));

  if (!open || !loaded || !form) {
    return (
      <div className="mt-1 space-y-1">
        <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={busy} onClick={load}>
          {busy ? 'Reading…' : 'Correct ship-to…'}
        </Button>
        {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}
      </div>
    );
  }

  if (loaded.blocked) {
    return (
      <div className="mt-1.5 rounded border border-amber-400/40 p-2 space-y-1.5">
        <p className="text-xs text-amber-200">{loaded.blocked}</p>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={close}>Close</Button>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 mt-1.5 rounded border p-2">
      <p className="text-[11px] text-muted-foreground">
        What p2collective.app holds now. Saving changes it there (the member sees it on their order page) and here.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Input placeholder="Recipient name" value={form.name} onChange={set('name')} maxLength={80} className="h-8 text-xs flex-1 min-w-[140px]" />
        <Input placeholder="Phone · optional" inputMode="tel" value={form.phone} onChange={set('phone')} maxLength={32} className="h-8 text-xs w-36" />
      </div>
      <Input placeholder="Street" value={form.street1} onChange={set('street1')} maxLength={120} className="h-8 text-xs" />
      <Input placeholder="Apt / suite · optional" value={form.street2} onChange={set('street2')} maxLength={120} className="h-8 text-xs" />
      <div className="flex flex-wrap gap-1.5">
        <Input placeholder="City" value={form.city} onChange={set('city')} maxLength={80} className="h-8 text-xs flex-1 min-w-[120px]" />
        <Input placeholder="State" maxLength={2} value={form.state} onChange={set('state')} className="h-8 text-xs w-16" />
        <Input placeholder="ZIP" inputMode="numeric" value={form.zip} onChange={set('zip')} maxLength={10} className="h-8 text-xs w-28" />
      </div>
      <Input placeholder="Why (required, kept in the order's history)" value={form.reason} onChange={set('reason')} maxLength={500} className="h-8 text-xs" />
      <div className="flex gap-1.5">
        <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save ship-to'}</Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={close}>Cancel</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {(loaded.orders ?? '').includes(', ')
          ? `Every payment of this order changes together (${loaded.orders}); the member's other orders keep their ship-to.`
          : "This order only; the member's other orders keep their ship-to."}
        {' '}US only, and within the same shipping region: a move into or out of Alaska, Hawaii or a US territory changes what the order pays, so it is refused.
        {loaded.has_direct_lines ? ' A vendor ships part of this order direct: send them the new address too.' : ''}
      </p>
      {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-300' : 'text-rose-400'}`}>{msg.text}</p>}
    </div>
  );
}
