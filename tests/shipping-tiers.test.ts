import { describe, expect, test } from 'bun:test';
import { checkSteps, describeShipping, parseTiers, sameSteps, toDrafts } from '../src/lib/shippingTiers';

describe('shipping steps (1790106900)', () => {
  test('reads what the database stores, as JSON text or parsed', () => {
    const json = '[{"over_kits": 30, "fee_usd": 20}, {"over_kits": 60, "fee_usd": 30}]';
    expect(parseTiers(json)).toEqual([{ over_kits: 30, fee_usd: 20 }, { over_kits: 60, fee_usd: 30 }]);
    expect(parseTiers(JSON.parse(json))).toEqual(parseTiers(json));
    expect(parseTiers('[]')).toEqual([]);
    expect(parseTiers(null)).toEqual([]);
    expect(parseTiers('not json')).toEqual([]);
  });

  test('a typed list is sorted by kits and rounded to cents before it is sent', () => {
    const r = checkSteps([{ over: '60', fee: '30' }, { over: '30', fee: '20' }]);
    expect(r).toEqual({ ok: true, tiers: [{ over_kits: 30, fee_usd: 20 }, { over_kits: 60, fee_usd: 30 }] });
    expect(checkSteps([{ over: '30.5', fee: '0' }])).toEqual({ ok: true, tiers: [{ over_kits: 30.5, fee_usd: 0 }] });
    expect(checkSteps([])).toEqual({ ok: true, tiers: [] });
  });

  test('a list the database would refuse says why', () => {
    for (const bad of [
      [{ over: '', fee: '20' }],
      [{ over: '0', fee: '20' }],
      [{ over: '30.25', fee: '20' }],
      [{ over: '30', fee: '' }],
      [{ over: '30', fee: '-1' }],
      [{ over: '30', fee: '20.005' }],
      [{ over: '30', fee: '20' }, { over: '30', fee: '25' }],
      Array.from({ length: 11 }, (_, i) => ({ over: String(i + 1), fee: '1' })),
    ]) {
      const r = checkSteps(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    }
  });

  test('unsaved means different from what is stored, whatever order the rows were typed in', () => {
    const stored = parseTiers('[{"over_kits": 30, "fee_usd": 20}, {"over_kits": 60, "fee_usd": 30}]');
    expect(sameSteps(toDrafts(stored), stored)).toBe(true);
    expect(sameSteps([{ over: '60', fee: '30' }, { over: '30', fee: '20.00' }], stored)).toBe(true);
    expect(sameSteps([{ over: '30', fee: '20' }], stored)).toBe(false);
    expect(sameSteps([...toDrafts(stored), { over: '', fee: '' }], stored)).toBe(false);
  });

  test('says what members pay', () => {
    expect(describeShipping(10, [])).toBe('$10 per order');
    expect(describeShipping(10, [{ over_kits: 30, fee_usd: 20 }, { over_kits: 60, fee_usd: 30 }]))
      .toBe('$10 up to 30 kits · $20 over 30 kits · $30 over 60 kits');
    expect(describeShipping(12.5, [{ over_kits: 100, fee_usd: 0 }])).toBe('$12.50 up to 100 kits · free over 100 kits');
  });
});
