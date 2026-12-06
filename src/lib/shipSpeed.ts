/**
 * The shipping speed a member paid for (storefront.orders.ship_speed,
 * migration 1790107100), as Fulfillment, the Ship dialog and the order sheet
 * flag it. p2collective.app prices it and the database decides what may be
 * stored; this module only names a speed and says whether a Shippo rate is
 * the label that was paid for.
 *
 * The speeds ARE Shippo service-level tokens, so a rate is matched by its
 * `servicelevel.token`. A faster UPS service counts as meeting a slower one
 * (Next Day Air satisfies a 2nd Day Air order; the A.M. and Saver variants
 * count as their family). Anything else (Ground, USPS, a 3 Day Select) is
 * not what the member paid for.
 */

export type ShipSpeed = 'standard' | 'ups_second_day_air' | 'ups_next_day_air';

const LABEL: Record<Exclude<ShipSpeed, 'standard'>, string> = {
  ups_second_day_air: 'UPS 2nd Day Air',
  ups_next_day_air: 'UPS Next Day Air',
};

const NEXT_DAY = ['ups_next_day_air', 'ups_next_day_air_early_am', 'ups_next_day_air_saver'];
const SECOND_DAY = ['ups_second_day_air', 'ups_second_day_air_am'];

/** The stored value as a speed; anything unknown or missing reads as standard. */
export function shipSpeedOf(v: unknown): ShipSpeed {
  return v === 'ups_second_day_air' || v === 'ups_next_day_air' ? v : 'standard';
}

export const isExpedited = (v: unknown): boolean => shipSpeedOf(v) !== 'standard';

/** "UPS Next Day Air", or null for standard shipping. */
export function shipSpeedLabel(v: unknown): string | null {
  const s = shipSpeedOf(v);
  return s === 'standard' ? null : LABEL[s];
}

/**
 * The speed a box must ship at when it carries several orders (1790109100):
 * the fastest any of them paid for, since one label serves them all.
 */
export function fastestShipSpeed(speeds: readonly unknown[]): ShipSpeed {
  const s = speeds.map(shipSpeedOf);
  if (s.includes('ups_next_day_air')) return 'ups_next_day_air';
  if (s.includes('ups_second_day_air')) return 'ups_second_day_air';
  return 'standard';
}

/** Whether a rate with this Shippo service-level token is the label the order paid for (always true for standard). */
export function rateMeetsSpeed(token: string | null | undefined, v: unknown): boolean {
  const s = shipSpeedOf(v);
  if (s === 'standard') return true;
  const t = String(token || '').toLowerCase();
  return s === 'ups_next_day_air' ? NEXT_DAY.includes(t) : NEXT_DAY.includes(t) || SECOND_DAY.includes(t);
}
