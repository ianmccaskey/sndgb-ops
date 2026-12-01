/**
 * Neon Function `sndgbimport` on snd-gb-ops' main branch: Ops' storefront
 * auto-import, run by a Neon schedule trigger every 2 minutes instead of by
 * an open Ops tab (server/pass.ts). Deploy and trigger: server/README.md.
 *
 * It answers ONE request: the trigger's POST to `/`. Neon strips any
 * client-supplied X-Neon-* header from requests to a function, so only a
 * request from Neon's trigger system carries X-Neon-Trigger-Invocation-Id;
 * anything else is refused before the database is touched. It always answers
 * 200 once it ran (the look's report as JSON, also logged), so a failed look
 * is never re-delivered by Neon's retries: the next occurrence looks again,
 * and Campaign Setup shows the campaign's last run either way.
 *
 * DATABASE_URL (pooled) is injected by Neon for the branch. One look at a
 * time per isolate; across isolates the campaign's import lease fences runs.
 */
import { Pool } from 'pg';
import { makeExec } from './sql';
import { newFullReconState, reconcileAllAt, serverLook, type FullReconState, type LookReport } from './pass';

/**
 * How long one action may run IN THE DATABASE, lock waits included. The
 * import's fence sends a write only within 30 s of a proven lease renewal,
 * and another run may take the campaign over only 5 minutes after the last
 * one; a statement the database itself cancels at 60 s can never still be
 * waiting on a lock — and then write — once a newer run holds the campaign.
 * (A client-side timeout alone would not do: the statement would go on
 * running after the client gave up.) No statement of the import runs
 * anywhere near this.
 */
export const STATEMENT_TIMEOUT = '60s';
export const LOCK_TIMEOUT = '30s';
/** The client gives up a little after the database would have. */
const CLIENT_TIMEOUT_MS = 75_000;

/** The minimal client runAction needs (a pg PoolClient). */
export type ActionClient = {
  query: (text: string, values?: (string | null)[]) => Promise<{ rows: unknown[] }>;
  release: (destroy?: boolean) => void;
};

/**
 * One action, as UI Bakery runs it: one statement, committed on its own —
 * inside a transaction only so that SET LOCAL can bound it (the pooled
 * connection is transaction-pooled, so a session SET or a startup
 * parameter would not hold). A client whose transaction could not be
 * closed is destroyed, never returned to the pool mid-transaction.
 */
export async function runAction(connect: () => Promise<ActionClient>, text: string, values: (string | null)[]): Promise<{ rows: unknown[] }> {
  const c = await connect();
  let broken = false;
  try {
    await c.query(`BEGIN; SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'; SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    const res = await c.query(text, values);
    await c.query('COMMIT');
    return res;
  } catch (e: unknown) {
    try { await c.query('ROLLBACK'); } catch { broken = true; }
    throw e;
  } finally {
    c.release(broken);
  }
}

let pool: Pool | null = null;
function db(): Pool {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — the function must run on the snd-gb-ops branch');
  // a connection that cannot be had, or a reply that never comes, fails the
  // call instead of hanging the look (the server-side bound is runAction's)
  pool = new Pool({
    connectionString: url, max: 3, idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 15_000, query_timeout: CLIENT_TIMEOUT_MS,
  });
  // an idle client dropped by the pooler or a scale-to-zero must not crash
  // the isolate (an 'error' with no listener is an uncaught exception); the
  // pool has already discarded it and the next query reconnects
  pool.on('error', e => console.warn(`[sndgbimport] idle database client dropped: ${e.message}`));
  return pool;
}

/**
 * The chain lookups (Moralis, Helius) use the global fetch with no timeout of
 * their own; in the browser a hung request stalls one tab, here it would
 * stall every later look of this isolate. Every server fetch that does not
 * bring its own signal gives up after FETCH_TIMEOUT_MS (a transient error
 * for the reconcile pass: the payment is retried on a later run).
 */
export const FETCH_TIMEOUT_MS = 30_000;
const baseFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  baseFetch(input, init?.signal ? init : { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })) as typeof fetch;

/** A look still running after this long is presumed stuck and no longer blocks the next one. */
export const STUCK_AFTER_MS = 12 * 60 * 1000;

let running: { since: number; look: Promise<LookReport> } | null = null;

/** This isolate's every-campaign reconcile memory (see FullReconState). */
const fullRecon: FullReconState = newFullReconState(Date.now());

export async function handle(
  request: Request,
  look: (scheduledAt: string | null) => Promise<LookReport>,
  now: () => number = Date.now,
  recon: FullReconState = fullRecon,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'POST' || url.pathname !== '/') return new Response('not found', { status: 404 });
  if (!request.headers.get('x-neon-trigger-invocation-id')) return new Response('not a trigger call', { status: 401 });
  let scheduledAt: string | null = null;
  try {
    const body = await request.json() as { data?: { scheduled_at?: unknown } } | null;
    const s = body?.data?.scheduled_at;
    scheduledAt = typeof s === 'string' ? s : null;
  } catch { /* an envelope without a body still runs a look */ }
  if (running && now() - running.since < STUCK_AFTER_MS) {
    // the previous occurrence is still looking in this isolate: this one adds
    // nothing it would not do, and the lease would refuse its campaigns
    // anyway — except a quarter's every-campaign reconcile, which is owed
    // to the next look instead of lost
    if (reconcileAllAt(scheduledAt, new Date(now()))) recon.owed = true;
    return Response.json({ skipped: 'the previous look is still running', scheduledAt });
  }
  if (running) console.warn(`[sndgbimport] the look started ${new Date(running.since).toISOString()} is still running — looking again beside it (the campaign leases keep the two apart)`);
  const mine = { since: now(), look: look(scheduledAt) };
  running = mine;
  try {
    const report = await mine.look;
    console.log(`[sndgbimport] ${JSON.stringify(report)}`);
    return Response.json(report);
  } finally {
    if (running === mine) running = null;
  }
}

const handler = {
  fetch: (request: Request) => handle(request, scheduledAt => serverLook({
    exec: makeExec((text, values) => runAction(() => db().connect(), text, values)),
    fullRecon,
    log: line => console.log(line),
  }, { scheduledAt })),
};

export default handler;
