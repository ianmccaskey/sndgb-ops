// The server-side auto-import (server/): the Neon Function that runs the
// auto-import pass on a schedule. It must send the app's own SQL the way
// UI Bakery binds it, wire THE import and THE reconcile pass exactly as the
// browser does, and answer nothing but Neon's trigger.
import { describe, expect, test } from 'bun:test';
import { actionError, compileAction, encodeParam, makeExec, statementCount, type ActionFn } from '../server/sql';
import {
  RAIL_REFUSED, SERVER_ACTIONS, SERVER_TRIGGER, newFullReconState, reconFailed, reconcileAllAt, serverImportEnv, serverLook, serverReconDeps, serverSettings,
  type FullReconState,
} from '../server/pass';
import { handle, runAction, LOCK_TIMEOUT, STATEMENT_TIMEOUT, STUCK_AFTER_MS, type ActionClient } from '../server/index';
import { LEASE_RENEW_MS, type ImportHooks, type ImportOutcome } from '../src/lib/orderImport';
import type { AutoReconDeps, AutoReconSummary } from '../src/lib/autoRecon';

const sql = (name: string, query: string, datasourceName = 'SND GB DB', type = 'SQL'): ActionFn =>
  () => ({ name, type, config: { datasourceName, query } });

describe('compileAction', () => {
  test('every placeholder occurrence is its own bound parameter, in order', () => {
    const c = compileAction(sql('a', `SELECT NULLIF({{params.x}}::text, '')::bigint, {{ params.y }}, {{params.x}}::int`));
    expect(c.text).toBe(`SELECT NULLIF($1::text, '')::bigint, $2, $3::int`);
    expect(c.names).toEqual(['x', 'y', 'x']);
  });

  test('refuses what the server cannot run as UI Bakery does', () => {
    expect(() => compileAction(sql('a', 'SELECT 1', 'Shippo API'))).toThrow(/not SND GB DB/);
    expect(() => compileAction(sql('a', 'GET /x', 'SND GB DB', 'HTTP'))).toThrow(/not a SQL action/);
    expect(() => compileAction(sql('a', `SELECT {{ params.x + 1 }}`))).toThrow(/other than params\.x/);
    expect(() => compileAction(sql('a', `SELECT $1`))).toThrow(/already uses \$n/);
    expect(() => compileAction(sql('a', `SELECT 1; SELECT 2`))).toThrow(/exactly one SQL statement/);
  });

  test('every action the server runs compiles', () => {
    for (const fn of SERVER_ACTIONS) expect(() => compileAction(fn)).not.toThrow();
    expect(SERVER_ACTIONS.length).toBe(new Set(SERVER_ACTIONS.map(f => f().name)).size);
  });
});

describe('statementCount', () => {
  test('ignores semicolons in strings, identifiers and comments; a trailing one ends the only statement', () => {
    expect(statementCount(`SELECT ';' AS "a;b" -- x; y\n /* ; */ FROM t;`)).toBe(1);
    expect(statementCount(`SELECT 'it''s; fine'`)).toBe(1);
    expect(statementCount(`SELECT 1; ; SELECT 2;`)).toBe(2);
  });
});

describe('encodeParam', () => {
  test('text as the app sends it', () => {
    expect(encodeParam(undefined)).toBeNull();
    expect(encodeParam(null)).toBeNull();
    expect(encodeParam('')).toBe('');
    expect(encodeParam(42)).toBe('42');
    expect(encodeParam(1.5)).toBe('1.5');
    expect(encodeParam(true)).toBe('true');
    expect(encodeParam({ a: 1 })).toBe('{"a":1}');
    expect(encodeParam(['x'])).toBe('["x"]');
    expect(encodeParam(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('makeExec', () => {
  test('binds params by name (a missing one is NULL) and returns JSON rows', async () => {
    const calls: { text: string; values: (string | null)[] }[] = [];
    const exec = makeExec(async (text, values) => {
      calls.push({ text, values });
      return { rows: [{ at: new Date('2026-12-01T10:00:00Z'), n: '7' }] };
    });
    const out = await exec(sql('a', `SELECT {{params.b}}, {{params.a}}::int, {{params.b}}`), { a: 3, b: 'x' });
    expect(calls[0]).toEqual({ text: 'SELECT $1, $2::int, $3', values: ['x', '3', 'x'] });
    expect(out).toEqual([{ at: '2026-12-01T10:00:00.000Z', n: '7' }]);
    await exec(sql('b', `SELECT {{params.gone}}::text`), {});
    expect(calls[1].values).toEqual([null]);
  });

  test("a database refusal keeps its own sentence; a lost connection reads as a network error (the import's retry)", async () => {
    const refusal = Object.assign(new Error('That order number belongs to another campaign.'), { code: 'P0001' });
    const exec = makeExec(async () => { throw refusal; });
    await expect(exec(sql('a', 'SELECT 1'))).rejects.toThrow(/^That order number belongs to another campaign\.$/);
    expect(actionError('a', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })).message).toMatch(/^network error running a:/);
    expect(actionError('a', new Error('Connection terminated unexpectedly')).message).toMatch(/^network error/);
    expect(actionError('a', Object.assign(new Error('terminating connection'), { code: '57P01' })).message).toMatch(/^network error/);
    expect(actionError('a', Object.assign(new Error('duplicate key'), { code: '23505' })).message).toBe('duplicate key');
  });
});

describe('handle (the function URL)', () => {
  const report = { scheduledAt: null, startedAt: 's', finishedAt: 'f', campaigns: [], error: null };
  const trigger = (body: unknown) => new Request('https://fn/', {
    method: 'POST', headers: { 'x-neon-trigger-invocation-id': 'inv-1', 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  test('answers only the trigger: other methods and paths 404, a call without the Neon header 401', async () => {
    let ran = 0;
    const look = async () => { ran++; return report; };
    expect((await handle(new Request('https://fn/'), look)).status).toBe(404);
    expect((await handle(new Request('https://fn/x', { method: 'POST' }), look)).status).toBe(404);
    expect((await handle(new Request('https://fn/', { method: 'POST', body: '{}' }), look)).status).toBe(401);
    expect(ran).toBe(0);
  });

  test('a trigger call runs one look with its scheduled time and answers 200', async () => {
    const seen: (string | null)[] = [];
    const res = await handle(trigger({ data: { scheduled_at: '2026-12-01T10:30:00Z' } }), async s => { seen.push(s); return report; });
    expect(res.status).toBe(200);
    expect(seen).toEqual(['2026-12-01T10:30:00Z']);
  });

  test('an occurrence that arrives while this isolate still looks is skipped', async () => {
    let release: () => void = () => {};
    const slow = () => new Promise<typeof report>(r => { release = () => r(report); });
    const first = handle(trigger({}), slow);
    const second = await handle(trigger({}), slow);
    expect(await second.json()).toMatchObject({ skipped: expect.stringContaining('still running') });
    release();
    expect((await first).status).toBe(200);
  });

  test('a look stuck past STUCK_AFTER_MS no longer blocks the next one', async () => {
    let t = 1_000_000;
    const clock = () => t;
    const hung = () => new Promise<typeof report>(() => {});
    void handle(trigger({}), hung, clock);
    let ran = 0;
    const quick = async () => { ran++; return report; };
    expect(await (await handle(trigger({}), quick, clock)).json()).toMatchObject({ skipped: expect.any(String) });
    t += STUCK_AFTER_MS;
    expect((await handle(trigger({}), quick, clock)).status).toBe(200);
    expect(ran).toBe(1);
    // the stuck one still holds nothing: the next occurrence runs too
    expect((await handle(trigger({}), quick, clock)).status).toBe(200);
    expect(ran).toBe(2);
  });

  test("a quarter run skipped behind a running look leaves that quarter's reconcile owed", async () => {
    const state = newFullReconState(0);
    let release: () => void = () => {};
    const slow = () => new Promise<typeof report>(r => { release = () => r(report); });
    const first = handle(trigger({ data: { scheduled_at: '2026-12-01T10:14:00Z' } }), slow, Date.now, state);
    await handle(trigger({ data: { scheduled_at: '2026-12-01T10:18:00Z' } }), slow, Date.now, state);
    expect(state.owed).toBe(false);
    await handle(trigger({ data: { scheduled_at: '2026-12-01T10:16:00Z' } }), slow, Date.now, state);
    expect(state.owed).toBe(true);
    release();
    await first;
  });
});

// a fake database: the action's name picks the answer
function fakeExec(answers: Record<string, (p: Record<string, unknown>) => unknown[]>) {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const exec = async (fn: ActionFn, params: Record<string, unknown> = {}) => {
    const name = fn().name;
    calls.push({ name, params });
    const a = answers[name];
    if (!a) throw new Error(`unexpected action ${name}`);
    return a(params);
  };
  return { exec, calls };
}

const outcome = (wrote: boolean): ImportOutcome => ({
  refused: null, results: [], needsYou: wrote ? [{ orderNumber: '2026-X-001', reason: 'held' }] : [], wrote,
  counts: { imported: wrote ? 1 : 0, failed: 0, held: 0, cancelled: 0, released: 0 }, error: null,
});
const summary = (gb: number): AutoReconSummary => ({
  groupBuyId: gb, trigger: '', startedAt: '', finishedAt: '', pendingSeen: 1, verified: 1, mismatch: 0, repointed: 0,
  railsCorrected: 0, needsYou: 0, skipped: 0, errors: 0, configMissing: [], items: [],
});

describe('serverLook', () => {
  const answers = {
    listStorefrontImportDue: () => [
      { group_buy_id: '14', orders: '5', due: '2' },
      { group_buy_id: '15', orders: '3', due: '1' },
      { group_buy_id: '9', orders: '40', due: '0' },
    ],
    getSettings: () => [
      { key: 'moralis_api_key', value: 'm' }, { key: 'helius_api_key', value: 'h' },
      { key: 'base44_token', value: 'secret' }, { key: 'base44_app_id', value: 'app' }, { key: 'eth_wallet_address', value: null },
    ],
  };

  test('imports every due campaign through THE import with the server actor and trigger; reconciles what it wrote', async () => {
    const { exec } = fakeExec(answers);
    const imports: { gb: number; hooks: ImportHooks; actor: string }[] = [];
    const recons: { gb: number; deps: AutoReconDeps }[] = [];
    const report = await serverLook({
      exec,
      now: () => new Date('2026-12-01T10:02:00Z'),
      runImport: async (gb, env, hooks) => { imports.push({ gb, hooks, actor: env().actor }); return outcome(gb === 14); },
      runRecon: async (gb, deps) => { recons.push({ gb, deps }); return summary(gb); },
    }, { scheduledAt: '2026-12-01T10:02:00Z' });

    expect(imports.map(i => i.gb)).toEqual([14, 15]);
    for (const i of imports) {
      expect(i.actor).toBe('Ops server (auto-import)');
      expect(i.hooks).toMatchObject({ trigger: SERVER_TRIGGER, checked: true, audit: true, cancelUnlessMoney: true });
      expect(i.hooks.waitForLeaseMs ?? 0).toBe(0);
    }
    // only the campaign whose import wrote is reconciled off the quarter hour
    expect(recons.map(r => r.gb)).toEqual([14]);
    expect(recons[0].deps.actor).toBe('Ops server (auto-reconcile)');
    expect(recons[0].deps.settings).toEqual({ moralis_api_key: 'm', helius_api_key: 'h', eth_wallet_address: '' });
    expect(report.error).toBeNull();
    expect(report.campaigns.find(c => c.groupBuyId === 14)).toMatchObject({ due: 2, needsYou: 1, reconcile: '1 pending: 1 verified' });
  });

  test('on the quarter hour every storefront campaign is reconciled, due or not', async () => {
    const { exec } = fakeExec(answers);
    const recons: number[] = [];
    await serverLook({
      exec,
      runImport: async () => outcome(false),
      runRecon: async gb => { recons.push(gb); return summary(gb); },
    }, { scheduledAt: '2026-12-01T10:15:00Z' });
    expect(recons.sort((a, b) => a - b)).toEqual([9, 14, 15]);
  });

  test('an owed or overdue every-campaign reconcile runs off the quarter slot, and is then cleared', async () => {
    const run = async (state: FullReconState, at: string) => {
      const recons: number[] = [];
      await serverLook({
        exec: fakeExec(answers).exec, fullRecon: state, now: () => new Date(at),
        runImport: async () => outcome(false), runRecon: async gb => { recons.push(gb); return summary(gb); },
      }, { scheduledAt: at });
      return recons.sort((a, b) => a - b);
    };
    const t = (s: string) => new Date(s).getTime();
    // owed (a skipped or failed quarter run): the next look makes it up
    const owed: FullReconState = { lastAt: t('2026-12-01T10:00:00Z'), owed: true, since: 0, retry: new Map() };
    expect(await run(owed, '2026-12-01T10:18:00Z')).toEqual([9, 14, 15]);
    expect(owed).toMatchObject({ owed: false, lastAt: t('2026-12-01T10:18:00Z') });
    // done 4 minutes ago and nothing owed: off the slot, nothing
    expect(await run(owed, '2026-12-01T10:22:00Z')).toEqual([]);
    // none done for 15 minutes (this isolate): overdue
    const stale: FullReconState = { lastAt: t('2026-12-01T10:03:00Z'), owed: false, since: 0, retry: new Map() };
    expect(await run(stale, '2026-12-01T10:18:00Z')).toEqual([9, 14, 15]);
    // a fresh isolate counts from its start
    const fresh = newFullReconState(t('2026-12-01T10:10:00Z'));
    expect(await run(fresh, '2026-12-01T10:20:00Z')).toEqual([]);
    expect(await run(fresh, '2026-12-01T10:26:00Z')).toEqual([9, 14, 15]);
  });

  test('a quarter run that cannot read the campaign list leaves the reconcile owed', async () => {
    const state: FullReconState = { lastAt: null, owed: false, since: Date.now(), retry: new Map() };
    const { exec } = fakeExec({ listStorefrontImportDue: () => { throw new Error('read ECONNRESET'); } });
    await serverLook({ exec, fullRecon: state, runImport: async () => outcome(false), runRecon: async gb => summary(gb) },
      { scheduledAt: '2026-12-01T10:30:00Z' });
    expect(state.owed).toBe(true);
  });

  test('a campaign whose reconcile failed is retried at the next looks, at most RECONCILE_RETRIES in a row', async () => {
    const state = newFullReconState(Date.now());
    const withError = (gb: number): AutoReconSummary => ({ ...summary(gb), errors: 1, items: [{ kind: 'error', orderNumber: 'x', orderId: 1, message: 'ETH lookup failed this run — 503' }] });
    // campaign 14 wrote; its reconcile throws, campaign 15's returns a lookup error
    const look = async (at: string, recon: (gb: number) => AutoReconSummary) => {
      const seen: number[] = [];
      await serverLook({
        exec: fakeExec(answers).exec, fullRecon: state, now: () => new Date(at),
        runImport: async gb => outcome(gb === 14 || gb === 15),
        runRecon: async gb => { seen.push(gb); return recon(gb); },
      }, { scheduledAt: at });
      return seen.sort((a, b) => a - b);
    };
    const failing = (gb: number) => { if (gb === 14) throw new Error('listPendingCryptoPayments: network error'); return withError(gb); };
    expect(await look('2026-12-01T10:02:00Z', failing)).toEqual([14, 15]);
    expect([...state.retry.entries()].sort()).toEqual([[14, 1], [15, 1]]);
    // the next looks retry them (the import wrote nothing new)
    const quiet = async (at: string, recon: (gb: number) => AutoReconSummary) => {
      const seen: number[] = [];
      await serverLook({
        exec: fakeExec(answers).exec, fullRecon: state, now: () => new Date(at),
        runImport: async () => outcome(false),
        runRecon: async gb => { seen.push(gb); return recon(gb); },
      }, { scheduledAt: at });
      return seen.sort((a, b) => a - b);
    };
    // 15 recovers; 14 keeps failing
    const mixed = (gb: number) => (gb === 14 ? failing(gb) : summary(gb));
    expect(await quiet('2026-12-01T10:04:00Z', mixed)).toEqual([14, 15]);
    expect([...state.retry.entries()]).toEqual([[14, 2]]);
    expect(await quiet('2026-12-01T10:06:00Z', mixed)).toEqual([14]);
    expect(await quiet('2026-12-01T10:08:00Z', mixed)).toEqual([14]);
    // three retries spent: left to the next every-campaign pass
    expect(state.retry.size).toBe(0);
    expect(await quiet('2026-12-01T10:10:00Z', mixed)).toEqual([]);
  });

  test("the server's own refused rail write is not a failure to retry", () => {
    const s: AutoReconSummary = { ...summary(1), errors: 1, items: [{ kind: 'error', orderNumber: 'x', orderId: 1, message: `rail correction failed — ${RAIL_REFUSED}` }] };
    expect(reconFailed(s)).toBe(false);
    expect(reconFailed(null)).toBe(true);
    expect(reconFailed(summary(1))).toBe(false);
  });

  test('a look that cannot read the storefront reports it and reconciles nothing', async () => {
    const { exec } = fakeExec({ listStorefrontImportDue: () => { throw new Error('read ECONNRESET'); } });
    let recons = 0;
    const report = await serverLook({
      exec, runImport: async () => outcome(true), runRecon: async gb => { recons++; return summary(gb); },
    }, { scheduledAt: '2026-12-01T10:30:00Z' });
    expect(report.error).toContain('the look failed');
    expect(recons).toBe(0);
  });

  test("the import env calls the app's own actions", async () => {
    const { exec, calls } = fakeExec({ claimOrderImport: () => [{ token: 't' }], finishOrderImport: () => [] });
    const env = serverImportEnv(exec);
    await env.claimLease({ group_buy_id: 14, holder: env.actor, trigger: SERVER_TRIGGER });
    await env.finishRun({ group_buy_id: 14 });
    expect(calls.map(c => c.name)).toEqual(['claimOrderImport', 'finishOrderImport']);
  });

  test('the reconcile deps refuse every rail write before anything is written; settings drop the base44 keys', async () => {
    const { exec, calls } = fakeExec(answers);
    const deps = serverReconDeps(exec, await serverSettings(exec));
    expect(Object.keys(deps.settings).some(k => k.startsWith('base44'))).toBe(false);
    await expect(deps.rail.updateRail({ order_id: 1, rail: 'eth', expected_rail: 'sol', actor: 'a', note: 'n' })).rejects.toThrow(RAIL_REFUSED);
    await expect(deps.rail.appendNote({ order_id: 1, note: 'n', actor: 'a', detail: '{}' })).rejects.toThrow(RAIL_REFUSED);
    expect(calls.map(c => c.name)).toEqual(['getSettings']);
  });
});

describe('reconcileAllAt', () => {
  test('the first occurrence of each quarter hour of the scheduled time (UTC), falling back to now', () => {
    const now = new Date('2026-12-01T10:07:00Z');
    expect(reconcileAllAt('2026-12-01T10:00:00Z', now)).toBe(true);
    expect(reconcileAllAt('2026-12-01T10:46:00Z', now)).toBe(true);
    expect(reconcileAllAt('2026-12-01T10:44:00Z', now)).toBe(false);
    expect(reconcileAllAt(null, now)).toBe(false);
    expect(reconcileAllAt('garbage', new Date('2026-12-01T10:30:00Z'))).toBe(true);
  });

  test('the real 2-minute cron reconciles everything four times an hour, about every 15 minutes', () => {
    const hits: number[] = [];
    for (let m = 0; m < 60; m += 2) {
      const at = `2026-12-01T10:${String(m).padStart(2, '0')}:00Z`;
      if (reconcileAllAt(at, new Date(at))) hits.push(m);
    }
    expect(hits).toEqual([0, 16, 30, 46]);
  });
});

describe('runAction (one action per transaction, bounded in the database)', () => {
  function client(fail: { stmt?: boolean; rollback?: boolean } = {}) {
    const sent: string[] = [];
    let released: boolean | undefined | 'no' = 'no';
    const c: ActionClient = {
      query: async (text: string) => {
        sent.push(text);
        if (fail.stmt && text === 'SELECT $1') throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
        if (fail.rollback && text === 'ROLLBACK') throw new Error('Connection terminated unexpectedly');
        return { rows: text === 'SELECT $1' ? [{ ok: 1 }] : [] };
      },
      release: (destroy?: boolean) => { released = destroy; },
    };
    return { c, sent, released: () => released };
  }

  test('the statement runs between BEGIN + SET LOCAL timeouts and COMMIT, and the client goes back', async () => {
    const k = client();
    expect((await runAction(async () => k.c, 'SELECT $1', ['x'])).rows).toEqual([{ ok: 1 }]);
    expect(k.sent).toEqual([
      `BEGIN; SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'; SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`,
      'SELECT $1', 'COMMIT',
    ]);
    expect(k.released()).toBe(false);
  });

  test('a failed statement is rolled back and its error surfaces; a client that cannot roll back is destroyed', async () => {
    const k = client({ stmt: true });
    await expect(runAction(async () => k.c, 'SELECT $1', ['x'])).rejects.toThrow(/lock timeout/);
    expect(k.sent.slice(-1)).toEqual(['ROLLBACK']);
    expect(k.released()).toBe(false);
    const d = client({ stmt: true, rollback: true });
    await expect(runAction(async () => d.c, 'SELECT $1', ['x'])).rejects.toThrow(/lock timeout/);
    expect(d.released()).toBe(true);
  });

  test('the database bound sits well inside the lease takeover', () => {
    // a write goes out within LEASE_RENEW_MS of a proven renewal; the
    // database cancels it STATEMENT_TIMEOUT later at the latest; takeover is 5 minutes
    expect(LEASE_RENEW_MS / 1000 + parseInt(STATEMENT_TIMEOUT, 10) + 15).toBeLessThan(300);
  });
});
