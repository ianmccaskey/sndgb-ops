# src/migrations — the snd-gb-ops schema

## Purpose

- The schema of the whole Neon database `snd-gb-ops` (project `flat-dream-33800739`, database `neondb`): Ops' `public` schema and the `storefront` schema that p2collective.app, P2 Collective Orders and P2 Seller Portal also use
- Plain SQL; UI Bakery does not compile this folder and `eslint.config.js` ignores it

## Ownership

- Every table, view, function, trigger, grant and backfill of this database, including those another repo needs (the header names that repo and commit)
- The settled decisions in the root `AGENTS.md` cite these files by number; the rules they state are enforced here

## Local Contracts

- File name `<number>_<snake_case>.sql`; numbers grow by 100. A number is never reused or renamed: the root `AGENTS.md`, other repos' commits and p2collective-app's readiness list (`REQUIRED_MIGRATIONS`) cite it. Before taking one, check the highest file here, `SELECT filename FROM claude_migrations_applied`, and numbers other repos already cite (`1790106400`'s header records a clash)
- A file is never edited once applied; a correction is a new file
- Applied means its filename is in `public.claude_migrations_applied`; recent files end with the guarded insert of their own name (`INSERT … SELECT '<file>' WHERE NOT EXISTS (…)`)
- The header comment says what the file changes and why, with the owner's ask and its date when there is one
- A rule a settled decision states is enforced here for every writer (CHECK, trigger, SECURITY DEFINER function), not only in an action or a page
- Grants: `p2_seller_portal` gets EXECUTE on `storefront.portal_*` wrappers only; the `storefront.shop_*` core functions stay owner-only
- Advisory lock classes, `pg_advisory_xact_lock(class, key)`, as this repo uses them:

| Class | Key | Serializes |
| - | - | - |
| 42001 | order id | an order's money, payments, shipments and import writes |
| 42002 | `hashtext(vendor:campaign)` | vendor payment batches, Other items |
| 42003 | `hashtext(member id)` | member access and the store grant |
| 42004 | ship-from address id | transfer drafts |
| 42005 | direct-ship order item id; key `0` = wallet writes (`1790106000`) | transfer reservations; `add_receiving_wallet` & co |
| 42022 | `hashtext(canonical tx hash)` | storefront payment claims (the storefront's class, shared) |
| 42040 | `hashtext(giveaway id)` | giveaways: entries shared, draw / claim / admin writes exclusive |

- p2collective-app takes its own classes in this same database (42010 order placement per campaign and others): grep its `lib/` for `pg_advisory_xact_lock` too. A new lock domain takes a new class and a row in the table above

## Work Guidance

## Verification

- Probe on `snd-gb-ops` main inside a transaction that always rolls back (`BEGIN … ROLLBACK`, or a `DO` block that raises); never leave probe rows behind
- After applying, the filename is in `claude_migrations_applied`

## Child DOX Index

- None
