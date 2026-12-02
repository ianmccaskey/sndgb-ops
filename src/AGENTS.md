# src — the SND GB Ops UI Bakery app

## Purpose

- Everything UI Bakery compiles and runs as SND GB Ops: React 19 + Tailwind + Radix pages over `@uibakery/data` actions on the Neon database `snd-gb-ops` (datasource `SND GB DB`)
- UI Bakery pulls this folder from git `main`; production is the last release cut in the UI Bakery builder

## Ownership

- `app/`: shell, app-level providers, pages → `app/AGENTS.md`
- `actions/`: one file per UI Bakery action → `actions/AGENTS.md`
- `lib/`: shared logic, also bundled by `server/` and tested by `tests/` → `lib/AGENTS.md`
- `migrations/`: the database schema → `migrations/AGENTS.md`
- Owned here directly:
  - `components/`: app components (`AskAssistant`, the auto-pass cards `AutoImportStatus` / `AutoReconCard` / `AutoAdoptCard`, `SetupSteps`, `StatusPill`, `TxHash`, `TrackingLink`, `Paginated`, `Field`, `Led`)
  - `components/ui/`: the shared Radix primitives (button, dialog, sheet, select, table, sidebar …)
  - `hooks/`: `use-mobile.tsx` (phone breakpoint), `use-reload-on-open.ts`
  - `index.css` + `tailwind.config.js`: the "Ops console" theme tokens (plan: `docs/retheme-and-mobile-plan.md`)
  - `package.json`, `bun.lock`, `tsconfig.json`, `eslint.config.js`

## Local Contracts

- `tsconfig.json` compiles only `actions`, `app`, `components`, `hooks`, `lib`; `@/` resolves to `src/`. `tests/` and `server/` sit at the repo root so UI Bakery never compiles them
- Loading data with `useLoadAction(action, defaultValue, params, options)`:
  - The SECOND argument is the value the hook returns WHILE the action loads (`@uibakery/data` d.ts), not a dependency list; a re-read follows `params` (and `enabled`). Pass `[]`: ids passed there once came back as fake "rows" during loading
  - Read results through `rows()` / `firstRow()` (`lib/rows.ts`); treat an empty list as "none" only once the loading flag is false
  - A dialog that must read fresh each time it opens on the same params calls `useReloadOnOpen(<its enabled condition>, reload…)` (`hooks/use-reload-on-open.ts`) or reloads in its open effect, as `AddOrderDialog` does
- The UI Bakery builder's Preview runs pulled-but-unreleased code against the LIVE database: every write there is real

## Work Guidance

## Verification

- `cd src && bun x tsc --noEmit` stays clean (run `bun install` in `src` first if `node_modules` is missing)
- `cd src && bun run lint`: add no new errors (the tree still carries older ones)

## Child DOX Index

- `actions/AGENTS.md`: action file shape, SQL rules every action keeps, HTTP datasources, folder map
- `app/AGENTS.md`: routes, providers, page map, and which settled decision binds each page
- `lib/AGENTS.md`: the one-implementation modules, the server-safe import path, module map
- `migrations/AGENTS.md`: numbering, applying, bookkeeping, the advisory lock class registry
