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
- Advisory locks come in two key spaces that never serialize with each other: the two-int form `pg_advisory_xact_lock(class, key)` and the one-bigint form `pg_advisory_xact_lock(hashtextextended('<prefix>' || key, seed))`. A writer joins a domain only with the exact form and expression below, taken from the latest function that defines it:

| Form | Class / seed | Key | Serializes |
| - | - | - | - |
| two-int | 42001 | order id | an order's money, payments, shipments and import writes; a box that carries several orders (`1790109100`) takes it for every one of them, ascending: making it through `p_with_order_ids`, writing it through `lock_shipment_orders(shipment)`; one vendor's direct-ship package across several orders (`mark_direct_lines_shipped`, `1790110800`) the same way |
| two-int | 42002 | `hashtext(vendor_id || ':' || group_buy_id)` | vendor payment batches, Other items |
| two-int | 42003 | `hashtext(member id)` | member access and the store grant |
| two-int | 42004 | ship-from address id | transfer drafts |
| two-int | 42005 | `0` | wallet writes (`add_receiving_wallet` & co, `1790106000`) |
| one-bigint | 42005 | `'direct_line_' || order_item_id` | direct-ship line reservations (since `1786472300`; the two-int `(42005, item id)` of `1786472200` is gone) |
| one-bigint | 42006 | `'track_' || regexp_replace(UPPER(tracking), '[^A-Z0-9]', '', 'g')` | finalized tracking numbers across every writer: the manual shipment / transfer functions (`1786473800`) and the `finalizeShipment` / `finalizeTransfer` actions |
| one-bigint | 42007 | `'prod_digital_' || product_id`, taken per product in ascending id | the digital flag against shipment drafts (`1786474000`) |
| two-int | 42010 | campaign (group buy) id | the storefront's group-buy order placement, edits and cancels (p2collective-app `lib/orders/place.ts`), and Ops' campaign update `updateGroupBuy`, so a placement in flight finishes with the fees and shipping steps it read (`1790106900`); a placed order's ship-to change `storefront.order_ship_to_set` (the member's and Ops' `correct_storefront_ship_to`) takes it after every part's 42001 (`1790110500`); the bulk price credit (`1790110600`): `storefront.bulk_credit_settle` takes it before 42080 (re-entrant for a placement that holds it), `public.credit_bulk_prices` before it reads the list, and a change of a line's bulk price before it looks for orders priced with it |
| two-int | 42022 | `hashtext(canonical tx hash)` | storefront payment claims (the storefront's class, shared) |
| two-int | 42040 | `hashtext(giveaway id)` | giveaways: entries shared, draw / claim / admin writes exclusive |
| one-bigint | 42050 | `'campaign_media_' || group_buy_id || ':' || slot || ':' || line id (0 for card and banner)` | a campaign image slot: ticket minting and removal (`1790106700`; the claim and the attach meet the removal on the ticket's row lock instead) |
| one-bigint | 42060 | `'ship_box_orders'`, `'ship_box_product_' || product_id`, `'ship_box_products'` | the expedited-shipping box rule (`1790107100`, `storefront.assert_ship_speed_box`, run at commit): a line check, and an order-row check of an upgraded order, takes `'ship_box_orders'` EXCLUSIVE (one key for every order, so a transaction touching two orders can't take them in the wrong order), then the product key SHARED for each of the order's products, ascending; a product turning digital takes `'ship_box_products'` EXCLUSIVE, then its own product key EXCLUSIVE, and never `'ship_box_orders'`. Advisory keys only, never a row lock, so no writer's own row-lock order (order row, then items) is inverted at commit. `'ship_box_orders'` is also the key of the whole-order direct-ship check (`1790107700`, `storefront.assert_direct_ship_order`: every line write, and an order brought back from cancelled or moved, takes it EXCLUSIVE before it reads the campaign's sizes) and of a change of either size, the whole-order one or the per-product one of `1790109700` (`group_buys_direct_ship_mode`, before it looks for direct orders): one key for every commit-time order check, so two checks never take two keys in opposite orders |
| one-bigint | 42070 | `'coa_details_' || group_buy_id`, then `'coa_details_order_' || order_id` | members' COA details (`1790107200`): every write of an order's details holds the campaign key SHARED (then the order row FOR SHARE); a save then holds the order key EXCLUSIVE, so two saves of one order run one after the other before its row exists; locking and reopening a campaign's details for the lab hold the campaign key EXCLUSIVE |
| two-int | 42080 | `hashtext(member auth_user_id::text)` | a member's account credit (`1790107400`): the organizers' requests (`member_credit_start` / `member_credit_carry_out` / `member_credit_cancel`), the order triggers that record a spend or return (`order_credit_ledger`), and p2collective-app right before it reads a balance to price an order (`lib/credit/queries.ts lockCreditBalance`). Always taken AFTER any placement lock and order row lock, never before one; `storefront.bulk_credit_settle` (`1790110600`), after 42010 |
| one-bigint | 42090 | `'payment_swap_' || <swap hash, EVM lower-case>` | what one swap counts as across the orders it converted (`1790110300`): `record_payment_swap` takes it (for both hashes of a relayed swap, in hash order) before it works out the share, and `payments_swap_guard` before a payment with that hash is verified, so a swap is never counted past what it produced nor verified as a payment beside it |

- Lock order where several are taken: a swap of a native-coin payment 42001 (the order) → the wallet rows (`lock_order_receiving_wallet`) → 42090 (the swap's hash), and a chain verification the same; order shipments 42001 (order) → 42007 (products, ascending) → 42006 (tracking); a placed storefront order's ship-to change (`storefront.order_ship_to_set`, 1790110500), its direct-ship switch (`storefront.order_direct_ship_set`, 1790109800) and kits taken off it (`storefront.order_kits_remove`, 1790110700) 42001 for every part's Ops order, ascending → 42010 (its campaign) → every part's storefront row → Ops' rows → the buy's `order_import_state` row FOR SHARE (→ 42080 on the member, for kits given back as credit); direct-ship transfers 42004 (address, on create) → 42005 `direct_line_` → 42006 → rows (the transfer, then the order `FOR UPDATE`), never 42001
- p2collective-app takes its own classes in this same database (42010 order placement per campaign and others): grep its `lib/` for `pg_advisory_xact_lock` too. A new lock domain takes an unused class and a row in the table above

## Work Guidance

## Verification

- Probe on `snd-gb-ops` main inside a transaction that always rolls back (`BEGIN … ROLLBACK`, or a `DO` block that raises); never leave probe rows behind
- After applying, the filename is in `claude_migrations_applied`

## Child DOX Index

- None
