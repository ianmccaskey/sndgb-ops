# Server-side auto-import (Neon Function `sndgbimport`)

Storefront (p2collective.app) campaigns import into Ops every 2 minutes **without
anyone having Ops open**. A Neon Function on snd-gb-ops' main branch runs the
auto-import pass on a Neon schedule trigger, and then the auto-reconcile pass for
what it imported.

What it runs is the app's own code:

| Piece | Source |
| - | - |
| The import | `src/lib/orderImport.ts` `runOrderImport`, the Import button's |
| What to import / hold for a person | `src/lib/autoImport.ts` `runAutoImport` |
| On-chain verification afterwards | `src/lib/autoRecon.ts` `runAutoRecon` (Moralis / Helius keys from Settings) |
| Every SQL statement | the `src/actions/**` files themselves, bound the way UI Bakery binds them (`server/sql.ts`) |

The server never decides anything the browser pass does not. It shares the
campaign's import lease with every Ops tab, so a tab, the Import button and the
server never import one campaign at once. Every write is audited under
`Ops server (auto-import)` / `Ops server (auto-reconcile)`. Campaign Setup shows
the server's runs like any other: "Last import … by Ops server (auto-import)".

It never talks to the ordering app (base44): its Settings drop the `base44_*`
keys, and a rail correction is refused before anything is written. A storefront
campaign holds only storefront orders, whose rail the pass only reports anyway.

Schedule:

- **Every 2 minutes:** it looks at every storefront campaign and imports what is
  due. A campaign whose import wrote is reconciled straight after.
- **Once a quarter hour** (the runs at :00, :16, :30 and :46): it also reconciles
  every storefront campaign, so a hash the chain had not indexed at import time
  is verified without anyone opening Ops. If one of those runs is skipped
  (the previous look is still going) or fails before it reads the campaign
  list, the next look makes it up; so does any look that finds none done for
  15 minutes. A campaign whose own reconcile failed (a lookup or the database
  errored) is tried again at each of the next three looks, then left to the
  next quarter-hour pass, so a provider outage costs a few extra lookups.

## Files

- `server/index.ts`: the function. It answers only Neon's trigger: a `POST /`
  carrying `X-Neon-Trigger-Invocation-Id`, a header Neon strips from every other
  caller. Anything else gets 404/401 before the database is touched. It always
  answers 200 once it ran, so Neon does not re-deliver a failed look. The next
  occurrence looks again. Each action runs in its own transaction under
  `SET LOCAL statement_timeout = '60s'` and `lock_timeout = '30s'`, so the
  database cancels a stuck write long before another run may take the
  campaign's lease over (5 minutes). Chain lookups give up after 30 s, and a
  look stuck for 12 minutes no longer blocks the next one.
- `server/pass.ts`: wires the passes to the actions.
- `server/sql.ts`: compiles an action's `{{params.x}}` into `$n`, one per
  occurrence, binding values as text. It refuses anything else: another
  datasource, a `{{ }}` expression, or more than one statement.
- `server/build.ts`: checks every action compiles, then bundles
  `server/dist/index.mjs` (Node 24, ESM, pg inside) and `server/dist/sndgbimport.zip`.
- Tests: `tests/server-auto-import.test.ts` (`bun test tests`).

## Deploy (from the repo root, PowerShell)

The Neon CLI needs a one-time browser sign-in (`neon login`).

```powershell
bun install --cwd server
```

```powershell
bun server/build.ts
```

```powershell
npx -y neon@latest login
```

```powershell
npx -y neon@latest functions deploy sndgbimport --src server/dist/index.mjs --no-bundle --project-id flat-dream-33800739 --branch br-divine-dream-ay4pdn7j
```

The first deploy creates the function; later deploys replace it. `DATABASE_URL`
is injected by Neon for the branch, so there is nothing else to configure.

The schedule is a Neon trigger on the main branch, created once:

| Setting | Value |
| - | - |
| Name | `sndgb-auto-import` |
| Function | `sndgbimport` |
| Path | `/` |
| Cron | `*/2 * * * *` (UTC) |

To create it, use Console → Functions → ⋮ → Manage Triggers, or run:

```powershell
npx -y neon@latest triggers create --function-slug sndgbimport --name sndgb-auto-import --cron "*/2 * * * *" --project-id flat-dream-33800739 --branch br-divine-dream-ay4pdn7j
```

To stop the server pass, disable the trigger (Console → Functions → ⋮ → Manage
Triggers). Open Ops tabs keep importing as before.

## Logs

Each look logs one `[sndgbimport] {…}` line with what every campaign imported,
held and verified: Console → Functions → `sndgbimport` → Logs, or
`neon logs query --source function --service-name neon-function/sndgbimport`.
