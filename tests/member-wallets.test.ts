// A storefront member's saved pay-from wallets (1790107500) as the order
// sheet shows them, and whether a verified hash came from one. Outside src/,
// so UI Bakery never compiles it. Run from the repo root:  bun test tests
import { describe, expect, test } from 'bun:test';
import { familyOf, parseMemberWallets, payerSentence } from '../src/lib/memberWallets';
import { countedTokens, fromTransfers, payersOf, walletToCheck } from '../src/lib/verifyPayment';
import { parseReceivingWallets } from '../src/lib/receivingWallet';
import type { NetTransfer } from '../src/lib/txNet';

const OURS = '0xAAaa000000000000000000000000000000000001';
const MEMBER = '0xBbBb000000000000000000000000000000000002';
const RELAYER = '0xcccc000000000000000000000000000000000003';
const ROUTER = '0xdddd000000000000000000000000000000000004';
const SOL_OURS = 'Ours1111111111111111111111111111111111111';
const SOL_MEMBER = 'Memb1111111111111111111111111111111111111';

const t = (from: string | null, to: string, amount = 100, token = 'USDC'): NetTransfer => ({ token, amount, to, from });

describe('payersOf: who sent the money the receiving wallet kept, apart from who signed', () => {
  test('senders of kept tokens into the wallet, once each, EVM without case; signers listed apart', () => {
    const transfers = [t(MEMBER.toLowerCase(), OURS.toLowerCase()), t(MEMBER, OURS, 20)];
    expect(payersOf(transfers, 'eth', OURS, [RELAYER, MEMBER], ['USDC'])).toEqual({ senders: [MEMBER.toLowerCase()], sendersComplete: true, keptAttributable: true, signers: [RELAYER, MEMBER] });
  });
  test("a token that passed straight through (a swap's hop) names no sender", () => {
    // USDC in from a router and straight back out; only USDT stays
    const swap = [t(ROUTER, OURS, 50, 'USDC'), t(OURS, ROUTER, 50, 'USDC'), t(MEMBER, OURS, 49, 'USDT')];
    expect(payersOf(swap, 'eth', OURS, [MEMBER], ['USDT']).senders).toEqual([MEMBER]);
  });
  test('never the receiving wallet itself; a paying transfer with no from leaves the senders incomplete', () => {
    expect(payersOf([t(OURS, OURS), t(null, OURS)], 'base', OURS, [OURS], ['USDC'])).toEqual({ senders: [], sendersComplete: false, keptAttributable: true, signers: [] });
  });
  test('a kept token that also LEFT the wallet makes the kept money unattributable (same token in and out)', () => {
    // the member sends 100 USDC in, the wallet sends 100 on, a stranger sends 1: the wallet kept 1 USDC
    const mixed = [t(MEMBER, OURS, 100), t(OURS, ROUTER, 100), t(RELAYER, OURS, 1)];
    const r = payersOf(mixed, 'eth', OURS, [MEMBER], ['USDC']);
    expect(r.keptAttributable).toBe(false);
    expect(r.senders).toEqual([MEMBER, RELAYER]);
    // a transfer from the wallet to itself moves nothing and leaves nothing
    expect(payersOf([t(MEMBER, OURS, 5), t(OURS, OURS, 5)], 'eth', OURS, [], ['USDC']).keptAttributable).toBe(true);
  });
  test('a zero-value transfer is no payment: it names no sender and leaves nothing', () => {
    // the saved address "sends" 0 USDC (an address-poisoning pattern) beside a stranger's 100
    const r = payersOf([t(MEMBER, OURS, 0), t(RELAYER, OURS, 100), t(OURS, ROUTER, 0)], 'eth', OURS, [RELAYER], ['USDC']);
    expect(r).toEqual({ senders: [RELAYER], sendersComplete: true, keptAttributable: true, signers: [RELAYER] });
  });
  test('Solana addresses compare exactly', () => {
    expect(payersOf([t(SOL_MEMBER, SOL_OURS)], 'sol', SOL_OURS, [SOL_MEMBER.toLowerCase()], ['USDC'])).toEqual({ senders: [SOL_MEMBER], sendersComplete: true, keptAttributable: true, signers: [SOL_MEMBER.toLowerCase()] });
  });
  test('only the tokens behind the reported amount make a payer: a little ETH beside USDC does not (mixed assets)', () => {
    expect(countedTokens([{ token: 'USDC', amount: 100 }, { token: 'ETH', amount: 0.01 }], 'ETH')).toEqual(['USDC']);
    // a native-only payment is described by its native coin alone, never another token gained beside it
    expect(countedTokens([{ token: 'SOL', amount: 1.2 }, { token: 'BONK', amount: 5000 }], 'SOL')).toEqual(['SOL']);
    expect(countedTokens([{ token: 'BONK', amount: 5000 }], 'SOL')).toEqual([]);
    // a stranger sends the SOL, the member an unrelated token: the member is no payer
    const sol = { address: SOL_OURS, source: 'settings', ours: [SOL_OURS], ours_digest: 'd' };
    const ev = { address: OURS, source: 'order', ours: [OURS], ours_digest: 'd' };
    const solWallets = parseReceivingWallets({ eth: ev, base: ev, sol });
    const n = fromTransfers([t('Strn1111111111111111111111111111111111111', SOL_OURS, 1.2, 'SOL'), t(SOL_MEMBER, SOL_OURS, 5000, 'BONK')], 'sol', walletToCheck('sol', solWallets), ['Strn1111111111111111111111111111111111111']);
    expect(n.payers.senders).toEqual(['Strn1111111111111111111111111111111111111']);
    const w = { address: OURS, source: 'order', ours: [OURS], ours_digest: 'd' };
    const wallets = parseReceivingWallets({ eth: w, base: w, sol: { address: SOL_OURS, source: 'settings', ours: [SOL_OURS], ours_digest: 'd' } });
    // the member sends 0.01 ETH, a stranger the 100 USDC the lookup counts
    const r = fromTransfers([t(MEMBER, OURS, 0.01, 'ETH'), t(RELAYER, OURS, 100, 'USDC')], 'eth', walletToCheck('eth', wallets), [RELAYER]);
    expect(r.amountUsd).toBe(100);
    expect(r.payers.senders).toEqual([RELAYER]);
  });
  test('the lookup result carries them from the gains it computed', () => {
    const w = { address: OURS, source: 'order', ours: [OURS], ours_digest: 'd' };
    const wallets = parseReceivingWallets({ eth: w, base: w, sol: { address: SOL_OURS, source: 'settings', ours: [SOL_OURS], ours_digest: 'd' } });
    const r = fromTransfers([t(MEMBER, OURS, 120)], 'eth', walletToCheck('eth', wallets), [RELAYER]);
    expect(r.payers).toEqual({ senders: [MEMBER], sendersComplete: true, keptAttributable: true, signers: [RELAYER] });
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
  const p = (senders: string[], signers: string[] = [], sendersComplete = true, keptAttributable = true) => ({ senders, sendersComplete, keptAttributable, signers });

  test('one EVM wallet answers for Ethereum and Base', () => {
    expect(familyOf('eth')).toBe('evm');
    expect(familyOf('base')).toBe('evm');
    expect(familyOf('sol')).toBe('sol');
    expect(familyOf('cash')).toBeNull();
    expect(payerSentence('base', p([MEMBER.toLowerCase()]), member)).toStartWith("Sent from the member's saved Ethereum / Base wallet");
  });
  test('only a sender of the money is "sent from"; a signer that sent nothing is said to have signed', () => {
    const s = payerSentence('eth', p([ROUTER], [MEMBER]), member) ?? '';
    expect(s).toStartWith("The member's saved Ethereum / Base wallet");
    expect(s).toContain('signed this transaction, but the money came from 0xdddd');
    expect(s).not.toContain('Sent from');
  });
  test('the member and someone else both sending is "part of the money"', () => {
    expect(payerSentence('eth', p([MEMBER, RELAYER]), member)).toStartWith("Part of the money came from the member's saved");
  });
  test('no named sender is "can\'t tell", never a non-match', () => {
    expect(payerSentence('eth', p([]), member)).toStartWith("The lookup names no sender for the money, so it can't say");
    expect(payerSentence('eth', p([], [MEMBER]), member)).toContain('though that wallet signed the transaction');
  });
  test('another sender is named, with the exchange caveat', () => {
    const s = payerSentence('eth', p([RELAYER]), member) ?? '';
    expect(s).toStartWith("Not from the member's saved Ethereum / Base wallet");
    expect(s).toContain('0xcccc');
    expect(s).toContain("exchange's own wallet");
  });
  test('when the senders are not the whole answer, it says why and never "sent from" or "not from"', () => {
    const noSender = payerSentence('eth', p([MEMBER], [], false), member) ?? '';
    expect(noSender).toStartWith("The member's saved Ethereum / Base wallet (0xBbBb…0002) sent money into our wallet in this transaction, but some of the money names no sender");
    expect(noSender).toEndWith("so the lookup can't say whose money stayed.");
    const leftAgain = payerSentence('eth', p([MEMBER, RELAYER], [], true, false), member) ?? '';
    expect(leftAgain).toContain('some of what came in left our wallet again in the same transaction');
    expect(leftAgain).not.toContain('Part of the money');
    const stranger = payerSentence('eth', p([RELAYER], [], false, false), member) ?? '';
    expect(stranger).toStartWith('The senders the lookup names are 0xcccc');
    expect(stranger).toContain('no sender and some of what came in left');
    expect(stranger).not.toContain('Not from');
    expect(payerSentence('eth', p([RELAYER], [MEMBER], true, false), member)).toStartWith("The member's saved Ethereum / Base wallet (0xBbBb…0002) signed this transaction, but some of what came in left");
  });
  test('a wallet other members saved too says so', () => {
    expect(payerSentence('sol', p([SOL_MEMBER]), member)).toContain('2 other members saved the same wallet.');
  });
  test('nothing to say without an account, a wallet for that network, or when the saved one is now ours', () => {
    expect(payerSentence('eth', p([MEMBER]), null)).toBeNull();
    expect(payerSentence('sol', p([SOL_MEMBER]), parseMemberWallets([{ chain: 'evm', address: MEMBER }]))).toBeNull();
    expect(payerSentence('eth', p([MEMBER]), parseMemberWallets([{ chain: 'evm', address: MEMBER, now_ours: true }]))).toBeNull();
    expect(payerSentence('cash', p([MEMBER]), member)).toBeNull();
  });
});
