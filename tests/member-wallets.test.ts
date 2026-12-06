// A storefront member's saved pay-from wallets (1790107500) as the order
// sheet shows them, and whether a verified hash came from one. Outside src/,
// so UI Bakery never compiles it. Run from the repo root:  bun test tests
import { describe, expect, test } from 'bun:test';
import { familyOf, parseMemberWallets, payerSentence } from '../src/lib/memberWallets';
import { payersOf } from '../src/lib/verifyPayment';
import type { NetTransfer } from '../src/lib/txNet';

const OURS = '0xAAaa000000000000000000000000000000000001';
const MEMBER = '0xBbBb000000000000000000000000000000000002';
const RELAYER = '0xcccc000000000000000000000000000000000003';
const SOL_OURS = 'Ours1111111111111111111111111111111111111';
const SOL_MEMBER = 'Memb1111111111111111111111111111111111111';

const t = (from: string | null, to: string, amount = 100, token = 'USDC'): NetTransfer => ({ token, amount, to, from });

describe('payersOf: who paid into the receiving wallet', () => {
  test('the senders of transfers INTO the wallet, then the signers, once each, EVM without case', () => {
    const transfers = [t(MEMBER.toLowerCase(), OURS.toLowerCase()), t(OURS, RELAYER, 5), t(MEMBER, OURS, 20)];
    expect(payersOf(transfers, 'eth', OURS, [RELAYER, MEMBER.toUpperCase().replace('0X', '0x')])).toEqual([MEMBER.toLowerCase(), RELAYER]);
  });
  test('never the receiving wallet itself, and a transfer out of it names no payer', () => {
    expect(payersOf([t(OURS, OURS), t(OURS, MEMBER)], 'base', OURS, [OURS])).toEqual([]);
  });
  test('Solana addresses compare exactly', () => {
    expect(payersOf([t(SOL_MEMBER, SOL_OURS)], 'sol', SOL_OURS, [SOL_MEMBER.toLowerCase()])).toEqual([SOL_MEMBER, SOL_MEMBER.toLowerCase()]);
  });
});

describe('parseMemberWallets: the action rows', () => {
  test('no row = no storefront account behind the order', () => {
    expect(parseMemberWallets([])).toBeNull();
  });
  test('one row with chain NULL = an account that saved none', () => {
    expect(parseMemberWallets([{ has_account: true, chain: null, address: null, now_ours: false, also_saved_by: '0' }])).toEqual({ wallets: [] });
  });
  test('wallets with their flags', () => {
    expect(parseMemberWallets([
      { has_account: true, chain: 'evm', address: MEMBER, now_ours: false, also_saved_by: '1' },
      { has_account: true, chain: 'sol', address: SOL_MEMBER, now_ours: true, also_saved_by: 0 },
    ])).toEqual({ wallets: [
      { chain: 'evm', address: MEMBER, nowOurs: false, alsoSavedBy: 1 },
      { chain: 'sol', address: SOL_MEMBER, nowOurs: true, alsoSavedBy: 0 },
    ] });
  });
});

describe('payerSentence: evidence for the operator, never a verdict', () => {
  const member = parseMemberWallets([
    { chain: 'evm', address: MEMBER, now_ours: false, also_saved_by: 0 },
    { chain: 'sol', address: SOL_MEMBER, now_ours: false, also_saved_by: 2 },
  ]);
  test('one EVM wallet answers for Ethereum and Base', () => {
    expect(familyOf('eth')).toBe('evm');
    expect(familyOf('base')).toBe('evm');
    expect(familyOf('sol')).toBe('sol');
    expect(familyOf('cash')).toBeNull();
    expect(payerSentence('base', [MEMBER.toLowerCase()], member)).toStartWith("Sent from the member's saved Ethereum / Base wallet");
  });
  test('another sender is named, with the exchange caveat', () => {
    const s = payerSentence('eth', [RELAYER], member) ?? '';
    expect(s).toStartWith("Not from the member's saved Ethereum / Base wallet");
    expect(s).toContain('0xcccc');
    expect(s).toContain("exchange's own wallet");
  });
  test('a wallet other members saved too says so', () => {
    expect(payerSentence('sol', [SOL_MEMBER], member)).toContain('2 other members saved the same wallet.');
  });
  test('nothing to say without an account, a wallet for that network, or when the saved one is now ours', () => {
    expect(payerSentence('eth', [MEMBER], null)).toBeNull();
    expect(payerSentence('sol', [SOL_MEMBER], parseMemberWallets([{ chain: 'evm', address: MEMBER }]))).toBeNull();
    expect(payerSentence('eth', [MEMBER], parseMemberWallets([{ chain: 'evm', address: MEMBER, now_ours: true }]))).toBeNull();
    expect(payerSentence('cash', [MEMBER], member)).toBeNull();
  });
});
