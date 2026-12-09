# server — the Neon Function `sndgbimport`

## Purpose

- Imports storefront campaigns into Ops every 2 minutes with no Ops tab open, then reconciles what it imported; a quarter-hourly look reconciles every storefront campaign
- Runs the app's own code: `lib/orderImport.ts`, `lib/autoImport.ts`, `lib/autoRecon.ts`, and the `src/actions/**` files as its SQL

## Ownership

- `index.ts`: the HTTP handler, the pool, one transaction per action
- `pass.ts`: wires the passes to the actions (`SERVER_ACTIONS`, `serverImportEnv`, `serverReconDeps`, `serverSettings`)
- `sql.ts`: compiles an action's `{{params.x}}` into `$n` the way UI Bakery binds it
- `build.ts` + `zip.ts`: bundle `dist/index.mjs` and `dist/sndgbimport.zip` (Node 24 ESM, `pg` inside); `dist/` is build output and stays out of git
- `README.md`: schedule, deploy commands, the trigger, logs
- `package.json` / `bun.lock` / `tsconfig.json` (`baseUrl` is `../src`, so `@/` imports resolve)

## Local Contracts

- No second implementation: server SQL is only `src/actions/**` compiled by `sql.ts`, and server steps are only the `lib/` passes. `sql.ts` refuses another datasource, a `{{ }}` other than bare `params.x`, SQL with `$n`, and more than one statement
- Every action the server runs is in `SERVER_ACTIONS`; `build.ts` compiles each before bundling
- Answers only a `POST /` carrying `X-Neon-Trigger-Invocation-Id` (Neon strips it from every other caller); anything else gets 404 / 401 before the database is touched. It answers 200 once it ran, so Neon never re-delivers a look
- Each action runs in its own transaction under `SET LOCAL statement_timeout = '60s'` and `lock_timeout = '30s'`, well inside the 5-minute import lease takeover
- Shares each campaign's import lease with every Ops tab and never waits for a held one
- Never talks to the ordering app (base44): `serverSettings` drops every `base44_*` key and rail writes are refused
- Writes are audited as `Ops server (auto-import)` / `Ops server (auto-reconcile)`

## Work Guidance

## Verification

- `bun install --cwd server` once (the tests and the build need `pg`)
- `bun test ./tests/` from the repo root (`tests/server-auto-import.test.ts`)
- `bun server/build.ts` must finish: it refuses to bundle if any server action does not compile
- Deploy and the trigger: `server/README.md` (the Neon CLI needs a one-time browser `neon login`)

## Child DOX Index

- None
