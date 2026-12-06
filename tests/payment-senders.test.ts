// Where a storefront order's payments came FROM (1790107900), as the order
// sheet groups getOrderPaymentSenders' rows under each Ops payment. Outside
// src/, so UI Bakery never compiles it. Run from the repo root:  bun test tests
import { describe, expect, test } from 'bun:test';
import { parsePaymentSenders } from '../src/lib/paymentSenders';

const EVM = '0xBbBb000000000000000000000000000000000002';
const SOL = 'Memb1111111111111111111111111111111111111';

describe('parsePaymentSenders', () => {
  test('rows group by Ops payment, the guard prefix comes off, flags read as booleans', () => {
    const r = parsePaymentSenders([
      { ops_payment_id: 12, network: 'eth', chain: 'evm', address: `#${EVM}`, saved: true, other_members: 0, member_addresses: 2 },
      { ops_payment_id: '12', network: 'eth', chain: 'evm', address: '#0xcccc000000000000000000000000000000000003', saved: 'f', other_members: '3', member_addresses: '2' },
      { ops_payment_id: 13, network: 'sol', chain: 'sol', address: `#${SOL}`, saved: 't', other_members: null, member_addresses: 2 },
    ]);
    expect(r.memberAddresses).toBe(2);
    expect(r.byPayment.get('12')).toEqual([
      { network: 'eth', chain: 'evm', address: EVM, saved: true, otherMembers: 0 },
      { network: 'eth', chain: 'evm', address: '0xcccc000000000000000000000000000000000003', saved: false, otherMembers: 3 },
    ]);
    expect(r.byPayment.get('13')).toEqual([{ network: 'sol', chain: 'sol', address: SOL, saved: true, otherMembers: 0 }]);
  });

  test('a claim not imported yet still counts the member\'s addresses but sits under no payment', () => {
    const r = parsePaymentSenders([{ ops_payment_id: null, network: 'eth', chain: 'evm', address: `#${EVM}`, saved: false, other_members: 0, member_addresses: 1 }]);
    expect(r.byPayment.size).toBe(0);
    expect(r.memberAddresses).toBe(1);
  });

  test('no rows (base44, pasted, manual order) and malformed rows show nothing', () => {
    expect(parsePaymentSenders([])).toEqual({ byPayment: new Map(), memberAddresses: null });
    const r = parsePaymentSenders([
      { ops_payment_id: 1, network: 'eth', chain: 'btc', address: '#x' },
      { ops_payment_id: 1, network: 'eth', chain: 'evm', address: '#' },
      { ops_payment_id: 1, network: 'eth', chain: 'evm', address: null },
    ]);
    expect(r.byPayment.size).toBe(0);
  });

  test('a no-account order has no member count', () => {
    const r = parsePaymentSenders([{ ops_payment_id: 5, network: 'sol', chain: 'sol', address: `#${SOL}`, saved: false, other_members: 1, member_addresses: null }]);
    expect(r.memberAddresses).toBeNull();
    expect(r.byPayment.get('5')?.[0].otherMembers).toBe(1);
  });
});
