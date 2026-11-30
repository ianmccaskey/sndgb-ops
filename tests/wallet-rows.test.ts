import { describe, expect, test } from 'bun:test';
import { balanceNetwork, familyOf, groupWallets, isWalletAddress, poolWallets, type WalletRowLike } from '../src/lib/walletRows';

const EVM_DEFAULT = '0x1111111111111111111111111111111111111111';
const EVM_BUY = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const SOL_DEFAULT = 'osS6zXbn2LQ2d6CkU3Z2ZfLyDZfQm5pnU';
const SOL_BUY = '7nYBm3JDy2WNnZx9cnhD6QZk6S8kjE3u5LMfYqQwrX9B';

const rows: WalletRowLike[] = [
  { id: 1, name: 'Cash', chain: 'fiat', address: null, active: true, is_default: false },
  { id: 2, name: 'ETH Wallet', chain: 'eth', address: EVM_DEFAULT, active: true, is_default: true },
  { id: 3, name: 'SOL Wallet', chain: 'sol', address: SOL_DEFAULT, active: true, is_default: true },
  { id: 4, name: 'BASE Wallet', chain: 'base', address: EVM_DEFAULT, active: true, is_default: true },
  // a buy's EVM wallet: one address, a row on each EVM network
  { id: 7, name: 'Buy 14 · ETH', chain: 'eth', address: EVM_BUY, active: true, is_default: false, option_count: '2', active_option_count: '1' },
  { id: 8, name: 'Buy 14 · Base', chain: 'base', address: EVM_BUY.toLowerCase(), active: true, is_default: false, option_count: '1', active_option_count: '0' },
  // a retired Solana buy wallet
  { id: 9, name: 'Old buy · SOL', chain: 'sol', address: SOL_BUY, active: false, is_default: false, option_count: 1, active_option_count: 0 },
];

describe('poolWallets (wallet coverage and the Planner)', () => {
  test('every active ETH, Base and Solana wallet with an address, default or buy', () => {
    expect(poolWallets(rows).map(w => w.id)).toEqual([2, 3, 4, 7, 8]);
  });

  test('a Base row counts (it holds its own balance) and is read on Base, never on ETH', () => {
    const base = poolWallets(rows).filter(w => w.chain === 'base');
    expect(base.map(w => w.id)).toEqual([4, 8]);
    expect(base.map(w => balanceNetwork(w.chain))).toEqual(['base', 'base']);
    expect(balanceNetwork('eth')).toBe('eth');
    expect(balanceNetwork('fiat')).toBeNull();
  });

  test('retired wallets, fiat and wallets without an address stay out', () => {
    const ids = poolWallets([...rows, { id: 10, name: 'Empty', chain: 'eth', address: null, active: true }]).map(w => w.id);
    expect(ids).not.toContain(1);
    expect(ids).not.toContain(9);
    expect(ids).not.toContain(10);
  });
});

describe('groupWallets (Settings → Receiving wallets)', () => {
  const { defaults, buys } = groupWallets(rows);

  test('defaults one by one, in network order', () => {
    expect(defaults.map(w => w.id)).toEqual([2, 4, 3]);
  });

  test("an EVM buy wallet's two rows read as one wallet, whatever the address case", () => {
    const evm = buys.find(g => g.family === 'evm')!;
    expect(evm.name).toBe('Buy 14');
    expect(evm.rows.map(w => w.chain)).toEqual(['eth', 'base']);
    expect(evm.optionCount).toBe(3);
    expect(evm.activeOptionCount).toBe(1);
    expect(evm.active).toBe(true);
  });

  test('retired wallets list after active ones, with the network suffix dropped', () => {
    expect(buys.map(g => g.name)).toEqual(['Buy 14', 'Old buy']);
    expect(buys[1].active).toBe(false);
    expect(buys[1].family).toBe('sol');
  });

  test('a default wallet never shows as a buy wallet, and fiat never shows at all', () => {
    const ids = buys.flatMap(g => g.rows.map(w => w.id));
    expect(ids).not.toContain(2);
    expect(ids).not.toContain(4);
    expect(ids).not.toContain(1);
  });

  test('a former default (another wallet made the default) becomes a buy wallet pair', () => {
    const swapped = rows.map(w => (w.id === 2 || w.id === 4 ? { ...w, is_default: false } : w.id === 7 || w.id === 8 ? { ...w, is_default: true } : w));
    const g = groupWallets(swapped);
    expect(g.defaults.map(w => w.id)).toEqual([7, 8, 3]);
    const old = g.buys.find(b => b.address === EVM_DEFAULT)!;
    expect(old.rows.map(w => w.id)).toEqual([2, 4]);
  });
});

describe('address shapes (the database stays the judge)', () => {
  test('EVM and Solana addresses', () => {
    expect(familyOf('base')).toBe('evm');
    expect(familyOf('sol')).toBe('sol');
    expect(familyOf('fiat')).toBeNull();
    expect(isWalletAddress('evm', EVM_BUY)).toBe(true);
    expect(isWalletAddress('evm', ` ${EVM_BUY} `)).toBe(true);
    expect(isWalletAddress('evm', EVM_BUY.slice(0, 41))).toBe(false);
    expect(isWalletAddress('sol', SOL_BUY)).toBe(true);
    expect(isWalletAddress('sol', EVM_BUY)).toBe(false);
    expect(isWalletAddress('sol', 'O0Il' + SOL_BUY.slice(4))).toBe(false);
  });
});
