/**
 * Runs Ops' UI Bakery SQL actions (src/actions/**) on the server, so the
 * server-side import sends the SAME SQL the app sends — never a copy.
 *
 * An action file is `action(name, 'SQL', { datasourceName, query })` with
 * `{{params.x}}` placeholders. The app runs it with prepared statements on:
 * UI Bakery binds each placeholder as a value (every query here casts its
 * placeholders, `NULLIF({{params.x}}::text, '')::bigint` and the like). This
 * module does the same with node-postgres: each placeholder OCCURRENCE becomes
 * its own `$n`, so every use is typed by its own cast exactly as when UI Bakery
 * binds it, and values go over as text (numbers and booleans as their text,
 * objects and arrays as JSON, null and undefined as NULL).
 *
 * Results come back as UI Bakery hands them to the app: a plain array of rows,
 * JSON round-tripped (a timestamp is an ISO string, not a Date).
 */

export type ActionConfig = {
  name: string;
  type: string;
  config: { datasourceName?: string; query?: string };
};

/** What an action module default-exports. */
export type ActionFn = () => ActionConfig;

/** The one database call: text and bound values in, rows out. */
export type Query = (text: string, values: (string | null)[]) => Promise<{ rows: unknown[] }>;

export type Compiled = { name: string; text: string; names: string[] };

const PLACEHOLDER = /\{\{\s*params\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

/** The datasource every Ops action runs on. */
export const OPS_DATASOURCE = 'SND GB DB';

/**
 * One action's SQL with its placeholders as `$1…$n`, in order of occurrence.
 * Refuses anything this server cannot run the way the app does: another
 * datasource, a non-SQL action, a `{{ }}` expression that is not a bare
 * `params.x`, SQL that already uses `$n`, or more than one statement.
 */
export function compileAction(fn: ActionFn): Compiled {
  const a = fn();
  if (a.type !== 'SQL') throw new Error(`${a.name}: not a SQL action (${a.type})`);
  if (a.config.datasourceName !== OPS_DATASOURCE) throw new Error(`${a.name}: runs on ${a.config.datasourceName ?? 'no datasource'}, not ${OPS_DATASOURCE}`);
  const query = a.config.query ?? '';
  if (/\$\d/.test(query)) throw new Error(`${a.name}: its SQL already uses $n placeholders`);
  const names: string[] = [];
  const text = query.replace(PLACEHOLDER, (_m, name: string) => {
    names.push(name);
    return `$${names.length}`;
  });
  if (/\{\{|\}\}/.test(text)) throw new Error(`${a.name}: has a {{ }} expression other than params.x`);
  if (statementCount(text) !== 1) throw new Error(`${a.name}: is not exactly one SQL statement`);
  return { name: a.name, text, names };
}

/** Top-level statements, ignoring semicolons in strings, identifiers and comments. */
export function statementCount(sql: string): number {
  let count = 0;
  let seen = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === '-' && n === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const end = sql.indexOf('*/', i + 2); i = end < 0 ? sql.length : end + 1; continue; }
    if (c === "'" || c === '"') {
      for (i++; i < sql.length; i++) {
        if (sql[i] === c) { if (sql[i + 1] === c) { i++; continue; } break; }
      }
      seen = true;
      continue;
    }
    if (c === ';') { if (seen) count++; seen = false; continue; }
    if (!/\s/.test(c)) seen = true;
  }
  return count + (seen ? 1 : 0);
}

/** A parameter value as UI Bakery sends it: text, or NULL. */
export function encodeParam(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  return JSON.stringify(v);
}

export type Exec = (fn: ActionFn, params?: Record<string, unknown>) => Promise<unknown[]>;

/**
 * The server's action runner. Each action compiles once; a call binds its
 * params by name (a missing one is NULL, as in the app) and returns the rows.
 */
export function makeExec(query: Query): Exec {
  const cache = new Map<ActionFn, Compiled>();
  return async (fn, params = {}) => {
    let c = cache.get(fn);
    if (!c) { c = compileAction(fn); cache.set(fn, c); }
    const values = c.names.map(n => encodeParam(params[n]));
    let res: { rows: unknown[] };
    try {
      res = await query(c.text, values);
    } catch (e: unknown) {
      throw actionError(c.name, e);
    }
    return JSON.parse(JSON.stringify(res.rows ?? [])) as unknown[];
  };
}

/**
 * An action's error as the app would show it. A database refusal keeps its
 * own sentence (the functions RAISE plain sentences meant for the operator);
 * a lost or refused connection says "network error", so the import's
 * withRetry treats it as transient exactly as it treats a failed UI Bakery
 * request in the browser.
 */
export function actionError(name: string, e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown } | null)?.code;
  const sqlState = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
  const connection = sqlState
    ? sqlState.startsWith('08') || sqlState.startsWith('57P')
    : (typeof code === 'string' && /^E[A-Z]+$/.test(code)) || /connection terminated|connection refused|timeout/i.test(msg);
  const out = new Error(connection ? `network error running ${name}: ${msg}` : msg);
  (out as Error & { action?: string; sqlState?: string | null }).action = name;
  (out as Error & { action?: string; sqlState?: string | null }).sqlState = sqlState;
  return out;
}
