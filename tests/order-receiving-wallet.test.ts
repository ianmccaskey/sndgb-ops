// The pure parts of "verify a payment against the wallet the ORDER was told
// to pay" (1790105800). Outside src/, so UI Bakery never compiles it.
// Run from the repo root:  bun test tests
import { describe, expect, test } from 'bun:test';
import { parseReceivingWallets, walletLabel, missingWalletMessage, WALLETS_UNREAD } from '../src/lib/receivingWallet';
import type { ReceivingWallets } from '../src/lib/receivingWallet';
import { fromTransfers, walletToCheck } from '../src/lib/verifyPayment';
import type { TxLookupResult } from '../src/lib/verifyPayment';
import { classifyLookupError, missingWallet, runAutoRecon } from '../src/lib/autoRecon';
import type { AutoReconDeps, PendingPayment } from '../src/lib/autoRecon';
import type { NetTransfer } from '../src/lib/txNet';

const SETTINGS_EVM = '0xC390000000000000000000000000000000000001';
const SETTINGS_SOL = 'SettingsSo1Wa11etBBBBBBBBBBBBBBBBBBBBBBBB';
const BUY_EVM = '0xAbCd00000000000000000000000000000000BEEF'; // mixed case, as an operator pastes it
const BUY_SOL = 'BuySo1Wa11etCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const MEMBER = '0x9999999999999999999999999999999999999999';

/** What public.order_receiving_wallets returns for a base44 order. */
const OURS_EVM = [SETTINGS_EVM, BUY_EVM];
const OURS_SOL = [SETTINGS_SOL, BUY_SOL];
const settingsJson = {
  eth: { address: SETTINGS_EVM, source: 'settings', ours: OURS_EVM, ours_digest: 'd-evm' },
  base: { address: SETTINGS_EVM, source: 'settings', ours: OURS_EVM, ours_digest: 'd-evm' },
  sol: { address: SETTINGS_SOL, source: 'settings', ours: OURS_SOL, ours_digest: 'd-sol' },
};
/** ...and for a storefront order whose buy option is USDC on Ethereum, in a buy with no Solana option. */
const buyEvmJson = {
  eth: { address: BUY_EVM, source: 'order', option_id: 15, option_rail: 'eth', token: 'USDC', ours: OURS_EVM, ours_digest: 'd-evm' },
  base: { address: BUY_EVM, source: 'order', option_id: 15, option_rail: 'eth', token: 'USDC', ours: OURS_EVM, ours_digest: 'd-evm' },
  sol: { address: SETTINGS_SOL, source: 'settings', ours: OURS_SOL, ours_digest: 'd-sol' },
};

describe('parseReceivingWallets', () => {
  test('reads the object and its JSON text alike', () => {
    const a = parseReceivingWallets(buyEvmJson);
    const b = parseReceivingWallets(JSON.stringify(buyEvmJson));
    expect(a).toEqual(b);
    expect(a?.eth).toEqual({ address: BUY_EVM, source: 'order', optionRail: 'eth', token: 'USDC', ours: OURS_EVM, oursDigest: 'd-evm' });
    expect(a?.sol).toEqual({ address: SETTINGS_SOL, source: 'settings', optionRail: null, token: null, ours: OURS_SOL, oursDigest: 'd-sol' });
  });
  test('an empty Settings wallet is a wallet with no address, not a parse failure', () => {
    const w = parseReceivingWallets({ ...settingsJson, sol: { address: null, source: 'settings', ours: [], ours_digest: 'd-none' } });
    expect(w?.sol?.address).toBeNull();
  });
  test('anything not the function shape is refused, never guessed', () => {
    expect(parseReceivingWallets(undefined)).toBeNull();
    expect(parseReceivingWallets('not json')).toBeNull();
    expect(parseReceivingWallets([])).toBeNull();
    expect(parseReceivingWallets({ eth: settingsJson.eth, base: settingsJson.base })).toBeNull(); // sol missing
    expect(parseReceivingWallets({ ...settingsJson, eth: { address: SETTINGS_EVM, source: 'buy', ours: [], ours_digest: 'd-none' } })).toBeNull();
    expect(parseReceivingWallets({ ...buyEvmJson, eth: { address: '', source: 'order', ours: [], ours_digest: 'd-none' } })).toBeNull(); // an order wallet always has one
    expect(parseReceivingWallets({ ...settingsJson, eth: { address: SETTINGS_EVM, source: 'settings' } })).toBeNull(); // no `ours`
    expect(parseReceivingWallets({ ...settingsJson, eth: { address: SETTINGS_EVM, source: 'settings', ours: OURS_EVM } })).toBeNull(); // no digest
  });
});

describe('wording', () => {
  const w = parseReceivingWallets(buyEvmJson)!;
  test('labels say whose wallet was checked', () => {
    expect(walletLabel('eth', w.eth!)).toBe("this order's ETH wallet 0xAbCd…BEEF");
    expect(walletLabel('base', w.base!)).toBe("this order's BASE wallet 0xAbCd…BEEF — the buy's ETH address");
    expect(walletLabel('sol', w.sol!)).toBe('the SOL wallet in Settings (Settin…BBBB)');
  });
  test('only the missing-wallet refusal reads as a setup problem', () => {
    expect(classifyLookupError(missingWalletMessage('base'))).toBe('config');
    expect(classifyLookupError(WALLETS_UNREAD)).toBe('error');
    for (const label of [walletLabel('eth', w.eth!), walletLabel('sol', w.sol!)]) {
      expect(classifyLookupError(`No transfer to ${label} found in this tx.`)).toBe('no_transfer');
    }
  });
});

describe('netting against the order wallet', () => {
  const usdc = (to: string, amount: number, from: string | null = MEMBER): NetTransfer => ({ token: 'USDC', amount, to, from });
  const buy = parseReceivingWallets(buyEvmJson)!;
  const b44 = parseReceivingWallets(settingsJson)!;

  test("a payment to the buy's own wallet verifies, whatever the address case", () => {
    const r = fromTransfers([usdc(BUY_EVM.toLowerCase(), 120)], 'eth', walletToCheck('eth', buy), [MEMBER]);
    expect(r.amountUsd).toBe(120);
    expect(r.needsPerson).toBeNull();
    expect(r.wallet).toEqual({ address: BUY_EVM, source: 'order', label: "this order's ETH wallet 0xAbCd…BEEF", oursDigest: 'd-evm' });
  });
  test('the same payment checked against Settings finds nothing (the old behaviour)', () => {
    expect(() => fromTransfers([usdc(BUY_EVM, 120)], 'eth', walletToCheck('eth', b44), [MEMBER]))
      .toThrow('No transfer to the ETH wallet in Settings (0xC390…0001) found in this tx.');
  });
  test('a storefront order paid to the Settings wallet instead is not its payment', () => {
    expect(() => fromTransfers([usdc(SETTINGS_EVM, 120)], 'eth', walletToCheck('eth', buy), [MEMBER]))
      .toThrow("No transfer to this order's ETH wallet 0xAbCd…BEEF found in this tx.");
  });
  test('a base44 order still verifies against Settings', () => {
    const r = fromTransfers([usdc(SETTINGS_EVM.toLowerCase(), 60)], 'base', walletToCheck('base', b44), [MEMBER]);
    expect(r.amountUsd).toBe(60);
    expect(r.wallet.source).toBe('settings');
    expect(r.wallet.address).toBe(SETTINGS_EVM);
  });
  test('selfSigned and spent are judged against the order wallet', () => {
    const signed = fromTransfers([usdc(BUY_EVM, 50)], 'eth', walletToCheck('eth', buy), [BUY_EVM.toLowerCase()]);
    expect(signed.selfSigned).toBe(true);
    expect(signed.needsPerson).toContain('Signed by the receiving wallet itself');
    // money moved from the Settings wallet into the buy wallet: ours, not a buyer's
    // (a member could otherwise claim the hash of our own transfer)
    const fromSettings = fromTransfers([usdc(BUY_EVM, 50, SETTINGS_EVM)], 'eth', walletToCheck('eth', buy), [SETTINGS_EVM.toLowerCase()]);
    expect(fromSettings.selfSigned).toBe(false);
    expect(fromSettings.signedByOurOtherWallet).toBe(true);
    // the signer is quoted as the chain reported it
    expect(fromSettings.needsPerson).toContain('Signed by another of our own wallets (0xc390…0001;');
    // ...and the other way round, for a base44 order
    const intoSettings = fromTransfers([usdc(SETTINGS_EVM, 50, BUY_EVM)], 'eth', walletToCheck('eth', b44), [BUY_EVM]);
    expect(intoSettings.needsPerson).toContain('Signed by another of our own wallets');
    // our money moved by a relayer or an approved spender (smart wallet,
    // transferFrom): the signer is nobody we know, the SOURCE is ours
    const relayed = fromTransfers([usdc(BUY_EVM, 50, SETTINGS_EVM.toLowerCase())], 'eth', walletToCheck('eth', buy), ['0x7777777777777777777777777777777777777777']);
    expect(relayed.signedByOurOtherWallet).toBe(false);
    expect(relayed.fromOurOtherWallet).toBe(true);
    expect(relayed.needsPerson).toContain("Money came into this order's ETH wallet 0xAbCd…BEEF from another of our own wallets (0xc390…0001;");
    // a member's own payment is untouched by the list of our wallets
    expect(fromTransfers([usdc(BUY_EVM, 50)], 'eth', walletToCheck('eth', buy), [MEMBER]).needsPerson).toBeNull();
    const swap = fromTransfers([
      { token: 'USDC', amount: 80, to: MEMBER, from: BUY_EVM },
      { token: 'ETH', amount: 0.03, to: BUY_EVM, from: MEMBER },
    ], 'eth', walletToCheck('eth', buy), [MEMBER]);
    expect(swap.amountUsd).toBe(0);
    expect(swap.spent).toEqual([{ token: 'USDC', amount: 80 }]);
    expect(swap.needsPerson).toContain("own stablecoins left");
  });
  test('Solana addresses compare exactly', () => {
    const sol = parseReceivingWallets({ ...settingsJson, sol: { address: BUY_SOL, source: 'order', option_rail: 'sol', token: 'USDT', ours: OURS_SOL, ours_digest: 'd-sol' } })!;
    const ok = fromTransfers([{ token: 'USDT', amount: 40, to: BUY_SOL, from: 'M' }], 'sol', walletToCheck('sol', sol), ['M']);
    expect(ok.amountUsd).toBe(40);
    expect(() => fromTransfers([{ token: 'USDT', amount: 40, to: BUY_SOL.toLowerCase(), from: 'M' }], 'sol', walletToCheck('sol', sol), ['M']))
      .toThrow('No transfer to');
  });
  test("an ETH order paid on Solana is checked against the buy's own Solana wallet (1790110200)", () => {
    // what order_receiving_wallets answers once the buy has a Solana option too: no token, the order was not told to send one there
    const w = parseReceivingWallets({ ...buyEvmJson, sol: { address: BUY_SOL, source: 'order', option_id: 53, option_rail: 'sol', token: null, ours: OURS_SOL, ours_digest: 'd-sol' } })!;
    expect(w.sol).toEqual({ address: BUY_SOL, source: 'order', optionRail: 'sol', token: null, ours: OURS_SOL, oursDigest: 'd-sol' });
    const r = fromTransfers([{ token: 'USDC', amount: 545.071374, to: BUY_SOL, from: 'M' }], 'sol', walletToCheck('sol', w), ['M']);
    expect(r.amountUsd).toBeCloseTo(545.07, 2);
    expect(r.needsPerson).toBeNull();
    expect(r.wallet.address).toBe(BUY_SOL);
    // our own move from the Settings wallet into it is still ours
    expect(fromTransfers([{ token: 'USDC', amount: 5, to: BUY_SOL, from: SETTINGS_SOL }], 'sol', walletToCheck('sol', w), [SETTINGS_SOL]).needsPerson).not.toBeNull();
  });
  test('no wallets, or none on the network, refuses before any lookup', () => {
    expect(() => walletToCheck('eth', null)).toThrow(WALLETS_UNREAD);
    const noSol = parseReceivingWallets({ ...settingsJson, sol: { address: null, source: 'settings', ours: [], ours_digest: 'd-none' } });
    expect(() => walletToCheck('sol', noSol)).toThrow(missingWalletMessage('sol'));
    expect(missingWallet('sol', noSol)?.kind).toBe('config');
    expect(missingWallet('eth', null)?.kind).toBe('error');
    expect(missingWallet('cash', noSol)?.kind).toBe('config');
    expect(missingWallet('eth', noSol)).toBeNull();
  });
});

describe('the auto-reconcile pass', () => {
  type Chain = Record<string, Record<string, { transfers: NetTransfer[]; signers: string[] } | 'missing'>>;
  const H_BUY = '0x' + 'a1'.repeat(32);
  const H_B44 = '0x' + 'b2'.repeat(32);
  const H_BASE = '0x' + 'c3'.repeat(32);
  const chain: Chain = {
    eth: {
      [H_BUY]: { transfers: [{ token: 'USDC', amount: 100, to: BUY_EVM, from: MEMBER }], signers: [MEMBER] },
      [H_B44]: { transfers: [{ token: 'USDT', amount: 70, to: SETTINGS_EVM, from: MEMBER }], signers: [MEMBER] },
      [H_BASE]: 'missing',
    },
    base: {
      [H_BUY]: 'missing', [H_B44]: 'missing',
      [H_BASE]: { transfers: [{ token: 'USDC', amount: 55, to: BUY_EVM.toLowerCase(), from: MEMBER }], signers: [MEMBER] },
    },
    sol: {},
  };
  // the real wallet rule and netting over a fake chain: only the fetch is faked
  const lookup = async (m: string, h: string, _s: Record<string, string>, wallets: ReceivingWallets | null): Promise<TxLookupResult> => {
    const net = m as 'eth' | 'base' | 'sol';
    const wallet = walletToCheck(net, wallets);
    const tx = chain[net]?.[h];
    if (!tx || tx === 'missing') throw new Error('Transaction not found (not indexed yet?)');
    return fromTransfers(tx.transfers, net, wallet, tx.signers);
  };

  async function run(pending: PendingPayment[], repointWrites = 1) {
    const recorded: Parameters<AutoReconDeps['recordVerification']>[0][] = [];
    const repointed: Parameters<AutoReconDeps['repoint']>[0][] = [];
    const looked: { m: string; h: string }[] = [];
    const summary = await runAutoRecon(14, {
      settings: { moralis_api_key: 'k', helius_api_key: 'k' },
      actor: 'test (auto-reconcile)',
      listPending: async () => pending,
      recordVerification: async (p) => { recorded.push(p); return [{ id: p.payment_id }]; },
      repoint: async (p) => { repointed.push(p); return [{ repointed: repointWrites }]; },
      listRailCandidates: async () => [],
      rail: { updateRail: async () => [], appendNote: async () => [] },
      logRun: async () => [],
      lookup: async (m, h, s, w) => { looked.push({ m, h }); return lookup(m, h, s, w); },
      sleep: async () => {},
    });
    return { summary, recorded, repointed, looked };
  }
  const row = (id: number, method: string, tx_hash: string, wallets: unknown): PendingPayment =>
    ({ payment_id: id, method, tx_hash, order_id: id, order_number: `T-${id}`, total_usd: '100', wallets });

  test("a storefront order paid to its buy's wallet verifies, and the write pins that wallet", async () => {
    const { recorded, summary } = await run([row(1, 'eth', H_BUY, buyEvmJson)]);
    expect(summary.verified).toBe(1);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ payment_id: 1, amount_usd: 100, status: 'verified', expected_method: 'eth', expected_wallet: BUY_EVM, expected_ours_digest: 'd-evm' });
  });
  test('a base44 order still verifies against the Settings wallet', async () => {
    const { recorded } = await run([row(2, 'eth', H_B44, JSON.stringify(settingsJson))]);
    expect(recorded[0]).toMatchObject({ payment_id: 2, amount_usd: 70, expected_wallet: SETTINGS_EVM, expected_ours_digest: 'd-evm' });
  });
  test("the cross-network re-point looks for the ORDER's wallet on the other network", async () => {
    const { repointed, recorded } = await run([row(3, 'eth', H_BASE, buyEvmJson)]);
    expect(repointed).toHaveLength(1);
    // the re-point itself re-proves the wallet it was found paying
    expect(repointed[0]).toMatchObject({ expected_method: 'eth', method: 'base', expected_wallet: BUY_EVM, expected_ours_digest: 'd-evm' });
    expect(JSON.parse(repointed[0].evidence)).toMatchObject({ found_network: 'base', found_wallet: BUY_EVM, found_wallet_source: 'order' });
    expect(repointed[0].note).toContain("paying this order's BASE wallet 0xAbCd…BEEF — the buy's ETH address");
    expect(recorded[0]).toMatchObject({ expected_method: 'base', expected_wallet: BUY_EVM, amount_usd: 55 });
  });
  test('the same Base payment on a base44 order (Settings wallet) is not re-pointed', async () => {
    const { repointed, recorded, summary } = await run([row(4, 'eth', H_BASE, settingsJson)]);
    expect(repointed).toHaveLength(0);
    expect(recorded).toHaveLength(0);
    expect(summary.needsYou).toBe(1);
  });
  test('a re-point the database refuses (the wallet changed under the lock) records nothing', async () => {
    const { repointed, recorded, summary } = await run([row(6, 'eth', H_BASE, buyEvmJson)], 0);
    expect(repointed).toHaveLength(1);
    expect(recorded).toHaveLength(0);
    expect(summary.skipped).toBe(1);
    expect(summary.items[0].message).toContain("or the order's wallet there, changed");
  });
  test('a row without wallets is an error for the run: no lookup, nothing written', async () => {
    const { looked, recorded, summary } = await run([row(5, 'eth', H_BUY, undefined)]);
    expect(looked).toHaveLength(0);
    expect(recorded).toHaveLength(0);
    expect(summary.errors).toBe(1);
    expect(summary.items[0].message).toContain(WALLETS_UNREAD);
  });
});
