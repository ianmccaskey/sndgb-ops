/**
 * Storefront orders (p2collective.app, schema `storefront`) → ParsedOrder,
 * the same shape the ordering-app pull and the paste importer produce, so
 * importUpsertOrder / items / payments / cancellations all run unchanged.
 *
 * Differences from the base44 mapper, all deliberate:
 *  - no external id: storefront orders are ours, so every base44-only
 *    control (push changes, rail push, deleted-upstream diff) stays hidden
 *    by the existing `external_id` gates;
 *  - money comes split out already (the storefront prices in integer cents
 *    with the same rules this app uses), so the cash processor gross-up is
 *    passed explicitly instead of being derived from the total residual;
 *  - split-kit fees are NOT folded into the subtotal: this app snapshots
 *    them per line from group_buy_products.split_fee_usd at import, exactly
 *    as it does for base44 orders whose totals also carry the fee;
 *  - a cancelled storefront order arrives as a cancellation (status
 *    'cancelled'), never as an importable order.
 */
import type { ParsedItem, ParsedOrder, ParsedPayment, ParseResult } from '@/lib/parseOrderImport';
import type { B44Cancellation, ClaimRelease, MappedOrders } from '@/lib/mapB44Order';

export type StorefrontOrderRow = {
  id: number | string;
  order_number: string;
  status: 'unpaid' | 'payment_submitted' | 'paid' | 'cancelled' | string;
  payment_rail: 'eth' | 'sol' | 'base' | 'cash' | string;
  contact_name: string;
  contact_email: string | null;
  contact_phone: string | null;
  telegram_username: string | null;
  discord_username: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state_code: string | null;
  postal_code: string | null;
  subtotal_usd: string;
  split_fees_usd: string;
  admin_fee_usd: string;
  shipping_fee_usd: string;
  insurance_usd: string;
  tip_usd: string;
  processor_fee_usd: string;
  total_usd: string;
  placed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  customer_note: string | null;
  updated_at: string | null;
  items: { sku: string | null; qty: string | number; direct_ship: boolean; name: string | null; unit_price_usd?: string | number | null; split_fee_usd?: string | number | null }[] | string;
  payments: { rail: string; method: string; tx_hash: string | null; receipt_ref: string | null; status: string; verified_usd: string | null; verify_error?: string | null }[] | string;
  /** v_storefront_import_rows (1790106200): the row as it stands, the row as
   * last imported clean, and whether the row is due (they differ, a live
   * order has no copy here, or a cancelled order's copy is not cancelled).
   * The mapper only carries source_digest through; the
   * auto-import pass reads import_due. */
  source_digest?: string | null;
  imported_digest?: string | null;
  import_due?: boolean | string | null;
};

/** md5 hex as the view returns it; anything else (a transport re-typing it) is not a digest */
function digestOf(v: unknown): string | undefined {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : undefined;
}

const RAILS = new Set(['eth', 'sol', 'base', 'cash']);

/**
 * A claim the storefront has rejected, in the shape
 * syncStorefrontRejectedClaims consumes: a tx hash (crypto rails) or a
 * receipt reference (cash rails). Both kinds import as pending local
 * payments while live, so both must be released locally once rejected —
 * a receipt is not a global blocker like a hash, but a stale pending one
 * keeps the order looking paid-in-progress and holds the write-off guard.
 */
export type RejectedClaim = { kind: 'tx_hash' | 'receipt'; value: string; reason: string };
function rejectedClaim(p: { tx_hash?: string | null; receipt_ref?: string | null; verify_error?: string | null }): RejectedClaim | null {
  const reason = String(p.verify_error || 'rejected by the storefront');
  if (p.tx_hash) return { kind: 'tx_hash', value: String(p.tx_hash).trim(), reason };
  if (p.receipt_ref) return { kind: 'receipt', value: String(p.receipt_ref).trim(), reason };
  return null;
}

function json<T>(v: T[] | string): T[] {
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v) as T[]; } catch { return []; }
}

function mapOne(r: StorefrontOrderRow, index: number, errors: ParseResult['errors']): ParsedOrder | null {
  const orderNumber = String(r.order_number || '').trim();
  if (!orderNumber) {
    errors.push({ line: index + 1, text: String(r.id), reason: 'Missing order number' });
    return null;
  }
  const customerName = String(r.contact_name || '').replace(/\s+/g, ' ').trim();
  if (!customerName) {
    errors.push({ line: index + 1, text: orderNumber, reason: 'Missing customer name' });
    return null;
  }
  if (!RAILS.has(r.payment_rail)) {
    errors.push({ line: index + 1, text: orderNumber, reason: `Unknown payment rail '${r.payment_rail}'` });
    return null;
  }

  const items: ParsedItem[] = [];
  for (const it of json(r.items)) {
    const sku = String(it.sku || '').trim();
    const qtyText = String(it.qty ?? '');
    const qty = Number(qtyText);
    if (!sku) {
      errors.push({ line: index + 1, text: orderNumber, reason: `Line '${it.name || '?'}' has no catalog SKU — the campaign product is missing its product row` });
      return null;
    }
    if (!Number.isFinite(qty) || qty <= 0 || !/^\d+(?:\.\d{1,2})?$/.test(qtyText)) {
      errors.push({ line: index + 1, text: orderNumber, reason: `Unusable quantity ${qtyText} for '${sku}'` });
      return null;
    }
    // the member's order-time prices travel with the line so a later campaign
    // price or split-fee edit never rewrites what they were charged
    const unitPriceUsd = Number(it.unit_price_usd);
    const splitFeeUsd = Number(it.split_fee_usd);
    items.push({
      sku, qty, directShip: !!it.direct_ship,
      unitPriceUsd: Number.isFinite(unitPriceUsd) && it.unit_price_usd != null ? unitPriceUsd : undefined,
      splitFeeUsd: Number.isFinite(splitFeeUsd) && it.split_fee_usd != null ? splitFeeUsd : undefined,
    });
  }
  if (items.length === 0) {
    errors.push({ line: index + 1, text: orderNumber, reason: 'No line items — skipped (importing would erase any existing items for this order)' });
    return null;
  }

  // Each claim carries its own rail/method (a member may have paid on a rail
  // other than the order's — a corrected claim, a NEAR settlement): it is
  // imported on THAT network, never the order header's. A hash that does not
  // fit its rail is an identity failure, not something to guess at.
  const payments: ParsedPayment[] = [];
  for (const p of json(r.payments)) {
    const rail = String(p.rail || '');
    const method = String(p.method || '');
    // a claim the storefront has since REJECTED (failed on-chain, wrong
    // wallet, never found) is not evidence. Its local copy is released by
    // the pull's pre-pass from MappedOrders.releases, collected for every
    // row — including rows this validator skips — never from here.
    if (p.status === 'rejected') continue;
    if (p.tx_hash) {
      const hash = String(p.tx_hash).trim();
      const fits = rail === 'sol' ? /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash) : (rail === 'eth' || rail === 'base') && /^0x[0-9a-fA-F]{64}$/.test(hash);
      if (!fits) {
        errors.push({ line: index + 1, text: orderNumber, reason: `Payment claim ${hash.slice(0, 12)}… does not fit its rail '${rail || '?'}'` });
        return null;
      }
      payments.push({ kind: 'tx_hash', value: hash, method: rail as ParsedPayment['method'] });
    } else if (p.receipt_ref) {
      const m = (['zelle', 'venmo', 'paypal'].includes(method) ? method : 'other') as ParsedPayment['method'];
      payments.push({ kind: 'receipt', value: String(p.receipt_ref).trim(), method: m });
    }
  }

  // The order's RAIL here is a reconciliation key: v_rail_reconciliation
  // groups billed AND received money by it, and the rail cards compare that
  // to the wallet on that chain. The storefront header rail is only the
  // option the member picked at checkout; a claim can sit on another rail
  // (the EVM address paid on Base, a NEAR settlement, a corrected claim).
  // So the header follows the money: confirmed claims (verified / mismatch)
  // decide, else the pending ones. One rail → it becomes the order rail
  // (noted in raw for the import row); several → this order cannot be
  // allocated to one wallet, and the runner shows it red. With no live claim
  // the header rail is sent, and the database writes the rail of the order's
  // verified Ops payment in its place when it has one
  // (public.storefront_order_rail, 1790110400).
  const headerRail = String(r.payment_rail || '');
  const live = json(r.payments).filter(p => p.status !== 'rejected' && (p.tx_hash || p.receipt_ref));
  const confirmed = live.filter(p => p.status === 'verified' || p.status === 'mismatch');
  const claimRails = [...new Set((confirmed.length > 0 ? confirmed : live).map(p => String(p.rail || '')).filter(x => RAILS.has(x)))];
  let paymentRail = headerRail as ParsedOrder['paymentRail'];
  const railNotes: Record<string, string> = {};
  if (claimRails.length === 1 && claimRails[0] !== headerRail) {
    paymentRail = claimRails[0] as ParsedOrder['paymentRail'];
    railNotes.header_rail = headerRail;
    railNotes.rail_from_claims = claimRails[0];
  } else if (claimRails.length > 1) {
    railNotes.rail_conflict = claimRails.join(', ');
  }

  const placedMs = r.placed_at ? Date.parse(r.placed_at) : NaN;
  const n = (v: string | null | undefined) => Number(v ?? 0) || 0;

  return {
    orderNumber,
    externalId: null,
    customerName,
    status: r.status || null,
    email: String(r.contact_email || '').toLowerCase() || null,
    phone: String(r.contact_phone || '').trim() || null,
    discord: String(r.discord_username || '').trim() || null,
    groupBuyName: null,
    paymentRail,
    addressLine1: String(r.address_line1 || '').trim() || null,
    addressLine2: String(r.address_line2 || '').trim() || null,
    city: String(r.city || '').trim() || null,
    stateCode: String(r.state_code || '').trim().toUpperCase() || null,
    postalCode: String(r.postal_code || '').trim() || null,
    subtotal: n(r.subtotal_usd),
    tip: n(r.tip_usd),
    adminFee: n(r.admin_fee_usd),
    shippingFee: n(r.shipping_fee_usd),
    shippingInsurance: n(r.insurance_usd),
    processorFee: n(r.processor_fee_usd),
    total: n(r.total_usd),
    placedAt: isNaN(placedMs) ? null : new Date(placedMs).toISOString(),
    items,
    payments,
    customerNote: String(r.customer_note || '') || null,
    adminNote: null,
    receivedAmount: null,
    raw: {
      source: 'storefront',
      storefront_order_id: String(r.id),
      storefront_status: String(r.status || ''),
      telegram_username: String(r.telegram_username || ''),
      split_fees_usd: String(r.split_fees_usd ?? ''),
      updated_at: String(r.updated_at || ''),
      ...railNotes,
    },
    ...(digestOf(r.source_digest) ? { sourceDigest: digestOf(r.source_digest) } : {}),
  };
}

export function mapStorefrontOrders(rowsIn: StorefrontOrderRow[]): MappedOrders {
  const result: MappedOrders = { orders: [], errors: [], cancellations: [] };
  // Claims the storefront has REJECTED, from EVERY row — live, cancelled, or
  // about to be skipped by validation below (a row with a bad SKU today may
  // have had its hash imported on an earlier pull). The runner releases the
  // local copies BEFORE any payment imports; collecting them here, outside
  // mapOne, is what makes a skipped row's stale hash still get released.
  const releases: ClaimRelease[] = [];
  for (const r of rowsIn) {
    const orderNumber = String(r.order_number || '').trim();
    const rejected = json(r.payments)
      .filter(p => p.status === 'rejected')
      .map(rejectedClaim)
      .filter((c): c is RejectedClaim => c !== null);
    if (orderNumber && rejected.length > 0) releases.push({ orderNumber, rejected });
  }
  if (releases.length > 0) result.releases = releases;
  rowsIn.forEach((r, i) => {
    if (r.status === 'cancelled') {
      const orderNumber = String(r.order_number || '').trim();
      if (orderNumber) {
        // claims still LIVE on the cancelled order ride along: an earlier
        // import may have landed one here, where it blocks a live claimant
        const liveClaims = json(r.payments)
          .filter(p => p.status !== 'rejected' && p.tx_hash)
          .map(p => ({ hash: String(p.tx_hash).trim() }));
        const c: B44Cancellation = {
          orderNumber, status: 'cancelled', source: 'storefront',
          sourceStatus: r.cancel_reason ? `cancelled — ${r.cancel_reason}` : 'cancelled',
          ...(liveClaims.length > 0 ? { liveClaims } : {}),
          storefrontOrderId: String(r.id),
          ...(digestOf(r.source_digest) ? { sourceDigest: digestOf(r.source_digest) } : {}),
        };
        result.cancellations.push(c);
      }
      return;
    }
    const mapped = mapOne(r, i, result.errors);
    if (mapped) result.orders.push(mapped);
  });

  // The storefront lets two orders claim one tx hash (a shared wallet gives
  // neither member proof); this app holds a hash on ONE order and skips the
  // rest at import. Make the duplicate visible: in the preview, and on each
  // involved order as an admin-note line the runner writes.
  // The index is built from EVERY pulled row's live claims, never from the
  // orders mapOne produced: a live row the validator skipped (bad SKU, bad
  // qty) still claims its hash, and a CANCELLED order's live claim may
  // already sit here from an earlier pull, blocking the live claimant from
  // an order the views exclude. Each is named, marked, so the conflict is
  // seen from the order that imports.
  const byHash = new Map<string, string[]>();
  const canon = (h: string) => (/^0x[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : h);
  const importable = new Set(result.orders.map(o => o.orderNumber));
  for (const r of rowsIn) {
    const num = String(r.order_number || '').trim();
    if (!num) continue;
    const tag = r.status === 'cancelled' ? ' (cancelled)' : importable.has(num) ? '' : ' (skipped by validation)';
    for (const p of json(r.payments)) {
      if (!p.tx_hash || p.status === 'rejected') continue;
      const key = canon(String(p.tx_hash).trim());
      const claimants = byHash.get(key) || [];
      if (!claimants.includes(`${num}${tag}`)) byHash.set(key, [...claimants, `${num}${tag}`]);
    }
  }
  // only conflicts that touch at least one LIVE row matter (two cancelled
  // orders sharing a hash is history, not a reconciliation problem)
  const conflicts = [...byHash.entries()]
    .filter(([, nums]) => nums.length > 1 && nums.some(n => !n.endsWith('(cancelled)')))
    .map(([txHash, orderNumbers]) => ({ txHash, orderNumbers }));
  if (conflicts.length > 0) {
    result.conflicts = conflicts;
    for (const o of result.orders) {
      const mine = conflicts.filter(c => c.orderNumbers.includes(o.orderNumber)).map(c => ({ txHash: c.txHash, others: c.orderNumbers.filter(n => n !== o.orderNumber) }));
      if (mine.length > 0) o.raw.claim_conflicts = JSON.stringify(mine);
    }
  }
  return result;
}
