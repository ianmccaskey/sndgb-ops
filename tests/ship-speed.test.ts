import { describe, expect, test } from 'bun:test';
import { fastestShipSpeed, isExpedited, rateMeetsSpeed, shipSpeedLabel, shipSpeedOf } from '../src/lib/shipSpeed';

describe('expedited shipping (1790107100)', () => {
  test('reads the stored speed; anything unknown or missing is standard', () => {
    expect(shipSpeedOf('ups_next_day_air')).toBe('ups_next_day_air');
    expect(shipSpeedOf('ups_second_day_air')).toBe('ups_second_day_air');
    expect(shipSpeedOf('standard')).toBe('standard');
    expect(shipSpeedOf(null)).toBe('standard');
    expect(shipSpeedOf(undefined)).toBe('standard');
    expect(shipSpeedOf('fedex_priority_overnight')).toBe('standard');
    expect(isExpedited('ups_next_day_air')).toBe(true);
    expect(isExpedited('standard')).toBe(false);
  });

  test('names the paid-for UPS service, and nothing for standard', () => {
    expect(shipSpeedLabel('ups_second_day_air')).toBe('UPS 2nd Day Air');
    expect(shipSpeedLabel('ups_next_day_air')).toBe('UPS Next Day Air');
    expect(shipSpeedLabel('standard')).toBeNull();
  });

  test('a Next Day Air order takes only a next-day UPS label', () => {
    for (const t of ['ups_next_day_air', 'ups_next_day_air_early_am', 'ups_next_day_air_saver', 'UPS_NEXT_DAY_AIR']) {
      expect(rateMeetsSpeed(t, 'ups_next_day_air')).toBe(true);
    }
    for (const t of ['ups_second_day_air', 'ups_second_day_air_am', 'ups_3_day_select', 'ups_ground', 'usps_priority_express', '', null, undefined]) {
      expect(rateMeetsSpeed(t, 'ups_next_day_air')).toBe(false);
    }
  });

  test('a 2nd Day Air order takes a 2nd-day or faster UPS label', () => {
    for (const t of ['ups_second_day_air', 'ups_second_day_air_am', 'ups_next_day_air', 'ups_next_day_air_saver']) {
      expect(rateMeetsSpeed(t, 'ups_second_day_air')).toBe(true);
    }
    for (const t of ['ups_3_day_select', 'ups_ground', 'ups_ground_saver', 'usps_priority', 'fedex_2_day']) {
      expect(rateMeetsSpeed(t, 'ups_second_day_air')).toBe(false);
    }
  });

  test('a standard order takes any label', () => {
    expect(rateMeetsSpeed('ups_ground', 'standard')).toBe(true);
    expect(rateMeetsSpeed('usps_priority', null)).toBe(true);
  });

  test('a box carrying several orders ships at the fastest any of them paid for (1790109100)', () => {
    expect(fastestShipSpeed(['standard', 'ups_second_day_air', null])).toBe('ups_second_day_air');
    expect(fastestShipSpeed(['ups_second_day_air', 'ups_next_day_air', 'standard'])).toBe('ups_next_day_air');
    expect(fastestShipSpeed(['standard', undefined, 'bogus'])).toBe('standard');
    expect(fastestShipSpeed([])).toBe('standard');
  });
});
