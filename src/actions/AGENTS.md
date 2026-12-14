# src/actions — UI Bakery actions

## Purpose

- Every SQL and HTTP call SND GB Ops makes, one file per action; the folder names the app area that owns it
- The same files are the server's SQL: `server/sql.ts` compiles them for the Neon Function, never a copy

## Ownership

| Folder | Owns |
| - | - |
| `assistant/` | the assistant's Messages call (`Anthropic API`, contract in `DATASOURCE.md`) and its audit rows |
| `campaign/` | campaign lines (their bulk price, 1790110600), admin adjustments incl. Other items, at-cost reallocation, "Mark placed", the orders owed bulk price credit and crediting them (`listBulkPriceCredits`, `creditBulkPrices`) |
| `dashboard/` | dashboard stats, MOQ progress, daily series |
| `financials/` | P&L, expenses, profit split, wallets (`add_receiving_wallet` & co), snapshots, shipping reserve |
| `fulfillment/` | pack/ship queue, shipment drafts → finalize, cancel, photos, the order upstream lease and pushes, auto-adopt, the orders a box may carry (`listShipBoxOrders`, 1790109100; never a ships-alone order, 1790109900), one vendor's direct-ship package across a member's orders to one address (`markDirectLinesShipped`, 1790110800) |
| `groupBuys/` | campaigns: create, update, open for orders, base44 link |
| `orders/` | orders, items, fees, credits / refunds, manual orders, the import's writes and lease, audit trail, a customer's whole buy across their orders (`listCustomerBuyOrders`) |
| `payments/` | hashes, chain verification, overrides, rejections, network re-point, an order's receiving wallets, our swaps of native-coin payments (`previewPaymentSwap`, `recordPaymentSwap`, `removePaymentSwap`, `listOrderPaymentSwaps`, 1790109400; a relayed one with our own send beside it, 1790110100; a confirmed one counts as the payment's value, 1790110300) |
| `planner/` | the stock plan |
| `products/` | catalog products, per-campaign ordering-app links, weight / digital flags |
| `receiving/` | inbound packages, receive addresses, transfers between addresses, direct-ship candidates, inventory |
| `recon/` | per-order and per-rail reconciliation, pending crypto, the auto-reconcile log, the No hash tab (`listArrivalScanPlan`, `checkWalletArrivals`, `listArrivalOrderCandidates`, `listArrivalSenderHistory`, `markWalletArrivalHandled`, `unmarkWalletArrivalHandled`, 1790110000) |
| `settings/` | `app_settings` read / write |
| `shippo/` | Shippo GET / POST (`Shippo API`, contract in `DATASOURCE.md`) |
| `storefront/` | the `storefront` schema as Ops uses it: Campaign Setup, payment options, testers, visibility, campaign images (upload tickets, slots), orders placed on p2collective.app for a customer (member lookup, order and cancel tickets, no-account orders an account now matches), COA reports, members' COA details (list, lock for the lab), polls, the storefront import's reads and screens, its member-credit sync (`syncStorefrontMemberCredit`, 1790107400), the ship-to correction of a p2collective.app order before any box, every payment of it together (`getStorefrontShipTo`, `correctStorefrontShipTo`, 1790109300, 1790110500), its direct-ship switch for every payment of it (`getStorefrontDirectShip`, `setStorefrontDirectShip`, 1790109800), and kits taken off it, the storefront and Ops' copy together, the money back as a refund or account credit (`previewStorefrontKitRemoval`, `removeStorefrontOrderKits`, `listStorefrontKitRemovals`, 1790110700) |
| `vendors/` | vendors, payment batches, balances |

## Local Contracts

- Shape: a default-exported function returning `action('<name>', 'SQL', { datasourceName: 'SND GB DB', query: \`…\` })`. The file name is the action name, and names are one namespace across all folders
- `datasourceName` and `query` are string literals in the file: UI Bakery registers only inline SQL, and the server compiles the same text
- Every SQL action is exactly ONE statement whose only templates are bare `{{params.x}}` (no `$n`, no other `{{ }}`), so it passes `server/sql.ts` `compileAction`. A multi-step write is a data-modifying CTE; a write that needs its lock as a statement of its own, or reads after taking it, is a plpgsql function in `migrations/` that the action calls
- A param that may arrive blank is cast as `NULLIF({{params.x}}::text, '')::<type>`: UI Bakery binds a JS number as numeric and a blank as `''`, and `''::bigint` / `''::date` fail when the statement is planned
- A text column that can look numeric (tracking numbers, ZIPs) is selected with a `'#' ||` prefix and shown through `lib/dbText.ts`: the datasource turns digit-only strings into floats
- An optimistic-save version token is never numeric-looking: build it as `'v' || extract(epoch from updated_at)::text`, and compare against that same expression. A bare epoch comes back as a float that drops trailing zeros (`…864880` → `…86488`), so the save never matches again (Campaign Setup's details refused every save on E2, 2026-12-06)
- Wherever an order's money moves (payments, fees, credits, refunds, write-offs) and on every order-SHIPMENT path (drafts, manual shipments, finalize, cancel, adopt), the write takes `pg_advisory_xact_lock(42001, <order id>)` first, in the action or in the function it calls. A box may carry several orders (`1790109100`): a writer of an existing box takes `lock_shipment_orders(<shipment id>)` (42001 for every order it carries, ascending), and a reader of an order's boxes goes through `shipment_orders`, never `shipments.order_id` (the box's lead)
- Direct-ship TRANSFERS are the exception and never take 42001: they lock the ship-from address (42004, when creating), then the direct line (`direct_line_`, 42005), then the tracking number (`track_`, 42006, where tracking is written), and only then rows (the transfer, then its order `FOR UPDATE`). A row lock on the order is not the 42001 advisory lock and does not serialize with 42001 writers. Every form, key and order: `migrations/AGENTS.md`
- HTTP actions run on org-level datasources that live in the UI Bakery workspace, not in git: `shippo/` on `Shippo API`, `assistant/` on `Anthropic API`, each contract in that folder's `DATASOURCE.md`. A build that uses a datasource the workspace lacks breaks UI Bakery's sync: create the datasource before pulling
- The actions the server runs are listed in `server/pass.ts` `SERVER_ACTIONS`; changing one changes the scheduled import too (rebuild and redeploy `server/`)

## Work Guidance

## Verification

- Probe SQL on `snd-gb-ops` main inside a transaction that always rolls back (`BEGIN … ROLLBACK`, or a `DO` block that raises); never leave probe rows behind
- `cd src && bun x tsc --noEmit`
- `bun server/build.ts` from the repo root when a server-run action changed (it compiles every one)

## Child DOX Index

- None
