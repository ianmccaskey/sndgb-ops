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
import { serverLook, type LookReport } from './pass';

let pool: Pool | null = null;
function db(): Pool {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — the function must run on the snd-gb-ops branch');
  pool = new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 60_000 });
  // an idle client dropped by the pooler or a scale-to-zero must not crash
  // the isolate (an 'error' with no listener is an uncaught exception); the
  // pool has already discarded it and the next query reconnects
  pool.on('error', e => console.warn(`[sndgbimport] idle database client dropped: ${e.message}`));
  return pool;
}

let running: Promise<LookReport> | null = null;

export async function handle(request: Request, look: (scheduledAt: string | null) => Promise<LookReport>): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'POST' || url.pathname !== '/') return new Response('not found', { status: 404 });
  if (!request.headers.get('x-neon-trigger-invocation-id')) return new Response('not a trigger call', { status: 401 });
  let scheduledAt: string | null = null;
  try {
    const body = await request.json() as { data?: { scheduled_at?: unknown } } | null;
    const s = body?.data?.scheduled_at;
    scheduledAt = typeof s === 'string' ? s : null;
  } catch { /* an envelope without a body still runs a look */ }
  if (running) {
    // the previous occurrence is still looking in this isolate: this one adds
    // nothing it would not do, and the lease would refuse its campaigns anyway
    return Response.json({ skipped: 'the previous look is still running', scheduledAt });
  }
  running = look(scheduledAt);
  try {
    const report = await running;
    console.log(`[sndgbimport] ${JSON.stringify(report)}`);
    return Response.json(report);
  } finally {
    running = null;
  }
}

const handler = {
  fetch: (request: Request) => handle(request, scheduledAt => serverLook({
    exec: makeExec((text, values) => db().query(text, values)),
    log: line => console.log(line),
  }, { scheduledAt })),
};

export default handler;
