# DOX framework

- DOX is highly performant AGENTS.md hierarchy installed here
- Agent must follow DOX instructions across any edits

## Core Contract

- AGENTS.md files are binding work contracts for their subtrees
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable AGENTS.md plus every parent AGENTS.md above it

## Read Before Editing

1. Read the root AGENTS.md
2. Identify every file or folder you expect to touch
3. Walk from the repository root to each target path
4. Read every AGENTS.md found along each route
5. If a parent AGENTS.md lists a child AGENTS.md whose scope contains the path, read that child and continue from there
6. Use the nearest AGENTS.md as the local contract and parent docs for repo-wide rules
7. If docs conflict, the closer doc controls local work details, but no child doc may weaken DOX

Do not rely on memory. Re-read the applicable DOX chain in the current session before editing.

## Update After Editing

Every meaningful change requires a DOX pass before the task is done.

Update the closest owning AGENTS.md when a change affects:

- purpose, scope, ownership, or responsibilities
- durable structure, contracts, workflows, or operating rules
- required inputs, outputs, permissions, constraints, side effects, or artifacts
- user preferences about behavior, communication, process, organization, or quality
- AGENTS.md creation, deletion, move, rename, or index contents

Update parent docs when parent-level structure, ownership, workflow, or child index changes. Update child docs when parent changes alter local rules. Remove stale or contradictory text immediately. Small edits that do not change behavior or contracts may leave docs unchanged, but the DOX pass still must happen.

## Hierarchy

- Root AGENTS.md is the DOX rail: project-wide instructions, global preferences, durable workflow rules, and the top-level Child DOX Index
- Child AGENTS.md files own domain-specific instructions and their own Child DOX Index
- Each parent explains what its direct children cover and what stays owned by the parent
- The closer a doc is to the work, the more specific and practical it must be

## Child Doc Shape

- Create a child AGENTS.md when a folder becomes a durable boundary with its own purpose, rules, responsibilities, workflow, materials, or quality standards
- Work Guidance must reflect the current standards of the project or user instructions; if there are no specific standards or instructions yet, leave it empty
- Verification must reflect an existing check; if no verification framework exists yet, leave it empty and update it when one exists

Default section order:
- Purpose
- Ownership
- Local Contracts
- Work Guidance
- Verification
- Child DOX Index

## Style

- Keep docs concise, current, and operational
- Document stable contracts, not diary entries
- Put broad rules in parent docs and concrete details in child docs
- Prefer direct bullets with explicit names
- Do not duplicate rules across many files unless each scope needs a local version
- Delete stale notes instead of explaining history
- Trim obvious statements, repeated rules, misplaced detail, and warnings for risks that no longer exist

## Closeout

1. Re-check changed paths against the DOX chain
2. Update nearest owning docs and any affected parents or children
3. Refresh every affected Child DOX Index
4. Remove stale or contradictory text
5. Run existing verification when relevant
6. Report any docs intentionally left unchanged and why

## User Preferences

When the user requests a durable behavior change, record it here or in the relevant child AGENTS.md

- Finished, verified work goes all the way out unasked: commit, Codex adversarial review until it is clean at HEAD under the review bar (Verifying changes), push. Stop and ask only for a genuinely open decision (a design choice not yet made, a Codex finding that changes product behaviour, someone else's files in the tree)
- Call this repo and its siblings (P2 Collective Orders, P2 Seller Portal) "UI Bakery apps", never "vibe apps"; the word stays only where UI Bakery's own file keys use it (`datasources.yml`)

## Child DOX Index

- `src/AGENTS.md`: the UI Bakery app (everything UI Bakery compiles): data loading, theme, components, hooks, type check. Its children:
  - `src/actions/AGENTS.md`: action file shape and SQL rules, HTTP datasources, folder map
  - `src/app/AGENTS.md`: routes, providers, page map → `src/app/pages/storefront/AGENTS.md` (Campaign Setup, COA Reports, Polls)
  - `src/lib/AGENTS.md`: the one-implementation modules and the server-safe import path
  - `src/migrations/AGENTS.md`: the `snd-gb-ops` schema: numbering, bookkeeping, advisory lock registry
- `server/AGENTS.md`: the Neon Function `sndgbimport` that runs the auto-import on a schedule
- `tests/AGENTS.md`: bun unit tests for the import, the passes, wallets and the server
- `docs/AGENTS.md`: the public GitHub Pages folder (printer helper page) and design / plan notes
- Stays with this root doc: the settled product decisions below (they span the database, `src/` and `server/`), `README.md` (product overview, page table, database invariants, the storefront source rules), `datasources.yml` and `version.yml` (UI Bakery project files), `.impeccable/` (design detector config), `.gitignore`, `.graphifyignore`


# SND GB Ops — notes for agents and reviewers

UI Bakery app over the Neon database `snd-gb-ops`. There is no package.json or
tsconfig at the root: `src/` is what UI Bakery compiles. Action conventions
(datasource `SND GB DB`, `{{params.x}}`, `NULLIF` before a cast, one statement,
advisory lock class 42001 per order wherever money moves) are in
`src/actions/AGENTS.md`; the full "Storefront source" rule set is in `README.md`.

## Settled product decisions — do not re-open in review

These were decided by the owner and are enforced as described. Flag a place
where the code fails to honour one; do not propose replacing the decision.

- **Tenant boundary is the server, not row-level security.** Members reach
  this database only through servers. The storefront's Node server (and its
  worker) connects with a privileged role; browsers never hold a connection,
  the Neon Data API is not enabled, and no client-side SQL exists. Every
  member-facing query in that app scopes by the Neon Auth session's
  `auth_user_id` in server code and takes the user from the session, never
  from the request body. Since `1790103600` (2026-11-08) the **P2 Seller
  Portal** (a UI Bakery app) is the one less-privileged connection: its role
  `p2_seller_portal` holds NO table privilege, only EXECUTE on the
  `storefront.portal_*` SECURITY DEFINER wrappers, each of which resolves the
  shop from UI Bakery's server-substituted `{{user.email}}` through
  `storefront.seller_operators` (`portal_resolve_seller`) and filters every
  row by that shop. That is the "less-privileged app role" this bullet named
  as the point to revisit RLS; it was revisited and RLS still binds to
  nothing, because the role reaches rows only through owner-run functions,
  which bypass RLS — the function boundary IS the tenant boundary for the
  portal. Revisit RLS if any role is ever given direct table access or the
  Data API is enabled. Settled with the owner 2026-11-08.
  Since `1790104800` (2026-11-10, Ian: "Can I be setup as an admin so I
  can see everyone else's?") a live ORGANIZER in
  `storefront.portal_organizers` (owner-written, no portal grant) may VIEW
  any member shop in the portal, read-only. Each of the ten READ wrappers
  gained an overload with a trailing `p_view text` (the shop the browser
  tab shows) resolved by `portal_resolve_viewer(email, view)`: a live
  operator's OWN shop whatever `view` says, else the member shop `view`
  names, checked on every call — the pick is never shared server state, so
  two tabs read two shops. `portal_organizer_shops` lists the choices
  (zero rows for anyone else); the view-taking `portal_me` audits
  `portal_organizer_viewing` at most once per shop per 30 minutes. Every
  WRITE wrapper, `portal_get_shippo_key` and the original read signatures
  keep `portal_resolve_seller`, which refuses an organizer with a read-only
  sentence (42501, HINT `organizer-read-only`). Organizer-run shops
  (`managed_in_ops`) are never viewable there. Flag a write wrapper or the
  key on the viewer resolver, a viewer path that trusts `view` for an
  operator, or an organizer path that writes; changes to member shops by
  organizers stay in P2 Collective Orders → Shop orders.
- **One implementation of the seller rules, two entry points**
  (`1790103600`). Every rule a shop operator can exercise — mark shipped /
  fix tracking / mark delivered, the draft-first Shippo label (a
  `store_shipments` row BEFORE the money POST, the label recorded and the
  order shipped in one call, a draft stamped as dispatched right before the money POST
  (`shop_dispatch_label`), discarded at once only while undispatched, after
  that only once Shippo refused it or 10 minutes passed — a purchase may be
  in flight in another tab — and a
  label that still lands on a discarded draft recorded as a cancelled row
  awaiting its refund, a void that returns the order to paid only while its
  tracking is still that label's), listings and stock
  (compare-and-set), payout wallets, the ship-from address and the shop's
  OWN Shippo key — lives in a `storefront.shop_*(p_seller_id, p_actor, …)`
  core function (owner-only; P2 Collective Orders calls these for the
  organizer-run shops: P², PRT, Papa Porgy's, Paige's, flagged
  `sellers.managed_in_ops`), and the granted `portal_*(p_email, …)` wrapper
  only swaps the first argument. Every refusal RAISEs a plain sentence
  (`insufficient_privilege` identity, `invalid_parameter_value` + `HINT
  field:<name>` input, `no_data_found` not-yours, `object_not_in_prerequisite_state`
  stale/CAS); audit rows never carry the buyer's email, the ship-to, a label
  URL or a key; the buyer's email is never selected and the ship-to is NULL
  outside its 30-day window. `store_orders.carrier/tracking_number/shipped_at/status`
  stay the buyer-facing truth. Flag a new rule written in only one place, a
  `portal_*` function that does anything but resolve-and-delegate, or a
  grant to the portal role beyond those wrappers; do not propose RLS here.
- **The storefront is another upstream.** Its orders import through the same
  `importUpsertOrder` / items / `importPayments` / cancellation path base44
  orders use; this app verifies every hash itself and the storefront's verdict
  is advisory. "Paid" on the storefront is this app's reconciliation.
- **Order numbers are unique across both writers** by the
  `public.order_number_registry` triggers (`1790100300`…`1790100700`); numbers
  are immutable; the registry is never written by hand.
- **A hash is held by ONE order here.** Duplicate storefront claims are indexed
  across every pulled row; the order that attaches the hash gets a conflict
  note, every other claimant's import row turns red naming the holder, and a
  pull never moves money this app has verified (`verified` / `mismatch`).
- **An order reconciles on the rail its money sits on.** For storefront
  orders the mapper sets `payment_rail` from the live claims (confirmed first);
  a single claim rail wins over the checkout header, several rails turn the
  import row red. Rail cards key on `orders.payment_rail` by design.
  **With no live claim on p2collective.app, the rail is the one its VERIFIED
  Ops payment sits on** (`1790110400`, Ian 2026-12-11, order 2026-E2-236: an
  ETH order paid on Solana, its hash added in Ops because the site takes no
  Solana hash on an ETH order, sat on the ETH card; "Yes, make the change"):
  `public.storefront_order_rail` is the rule (the rail picked at checkout when
  any of that money is there; else the one network its on-chain money sits on;
  else cash for cash, Venmo, Zelle, PayPal; `other` says nothing, pending and
  mismatch money never count; none, or several other networks, = the rail
  picked at checkout; an order with a refund recorded keeps the rail it has,
  which the refund was recorded on, until the refund is removed), enforced
  for every writer by triggers on `payments`, on a removed refund and on an
  import's write of `orders.payment_rail`, so a pull never puts the checkout
  rail back; every change of a storefront order's rail is audited
  (`storefront_order_rail_changed`). It moves no money: billed and received
  stay. Flag a writer that sets a storefront order's rail around it, a rail
  moved by money that is not verified, or the rule overriding a live claim.
- **Rejected claims are released before any payment imports**, for every
  pulled row (live, cancelled, or skipped by validation); a release that fails
  aborts the run before anything is written.
- **This app sets up CAMPAIGNS for p2collective.app; it never runs the P² store.**
  The nav entry is "Campaign Setup" (route `/storefront`, files under
  `src/app/pages/storefront/` — names kept, label changed): order-number code,
  payment options, published flag, import stats. Campaign-side admin that
  follows (COA reports for campaign products, polls) belongs here too. Store
  admin — house listings, seller creation and portal operators, store orders
  of the organizer-run shops, member verification status — belongs in the
  **P2 Collective Orders** app, even though some of those tables live in this
  database; member shops run their own orders in the **P2 Seller Portal**
  (`1790103600`). Selling is by invitation: the organizers create sellers in
  P2 Collective Orders, nobody applies. Settled with the owner 2026-10-08 and
  2026-11-08; do not add store pages here.
- **Campaign Setup is ONE guided page, and it adds no rule** (Ian
  2026-12-02: "a lot of jumping around between panels", then the guided
  page over a modal wizard). Six steps, each done or to do, each saving on
  its own through the action it always used: Campaign (create; name, fees,
  dates, status — moved here from Settings, for EVERY campaign, base44 ones
  included, which show this step only), Products (the same
  `CampaignProductsPanel` the Products page renders), Storefront details,
  Payment options, Tester preview, Release to members. A vendor, a catalog
  product or a buy wallet a step needs is added in place through the write
  its own page uses (`saveVendor`, `addReceivingWallet`), a catalog product
  through the insert-only `addCatalogProduct` (never the `saveProduct`
  upsert, which would rename an existing SKU for every campaign).
  `src/lib/campaignReadiness.ts` is the one description of done / to do /
  needs for the rail and the release checklist; it reads what the database
  holds and gates no write. "Open for orders" on the preview and release
  steps is the status-only `openGroupBuyForOrders` (never the whole-row
  `updateGroupBuy`, which would put this tab's copy of the fees and dates
  back over a newer save). The page's route is hidden → testers →
  members: "Publish to members" is offered only from tester preview (Ian:
  "I need the setup process to include the tester mode … modify anything
  necessary before releasing it from test mode"), while
  `set_campaign_visibility` is unchanged and still the only writer. Flag a
  setup form that exists in two implementations, a rule decided in
  `campaignReadiness.ts` or a step that the database does not also enforce
  where it matters, a "Publish to members" offered on a hidden campaign,
  or campaign create / status edits growing back in Settings; do not
  propose a modal wizard or making tester preview optional.
- **A campaign can be shown to testers only, and that state is NOT
  published** (`1790106300`, Ian 2026-12-01: a group buy "only myself and
  Paige can see", then "Yes, build it"). A campaign is hidden, in tester
  preview (`campaign_settings.tester_preview`) or published, never two at
  once (CHECK `campaign_settings_preview_unpublished`), so every reader
  that knows only `published` — the public landing page, the COA library,
  anything written later — keeps hiding a campaign in preview.
  `storefront.set_campaign_visibility(group buy, hidden | testers |
  members, actor)` is the ONLY writer of both flags (Campaign Setup's three
  buttons through `setStorefrontCampaignVisibility`; row lock, plain-sentence
  refusals, audited `campaign_visibility`): testers and members need an
  active payment option (and a campaign in either state keeps one: the
  1790100900 trigger and `setStorefrontPaymentOptionActive` protect
  preview like published), testers needs someone on the list.
  `storefront.campaign_testers` is one list for every campaign, written
  only by `add_campaign_tester(email)` / `remove_campaign_tester` (audited
  by member id, never email). On p2collective.app only the member campaign
  reads and order placement look at the preview flag, and only for a member
  on the list (`campaignVisibleTo`, re-read under the campaign lock at
  placement). Being a tester grants nothing else, and orders placed in a
  preview are real orders: they take numbers, import and count. Flag a
  writer of either flag other than the function, a reader that treats
  preview as published, or a preview read that reaches a member who is not
  on the list; do not propose reusing `published` plus a member filter.
- **Campaign images are uploaded with a one-time ticket** (`1790106700`,
  Ian 2026-12-02: an image on the buy's card on Home, a banner on its page
  and one per product, "static or a small mp4 loop"). Three slots in
  `storefront.campaign_media_slots` (card, banner, one per line; never
  columns of `campaign_settings`, whose `updated_at` is the details form's
  save version). Campaign Setup → Storefront details → Images mints a
  ticket for one slot per attempt (`campaign_media_ticket`, claimable for
  15 minutes, one file, only its sha256 stored, owner-only) and the Ops
  page sends the file to p2collective.app `/api/ops/campaign-media` with it;
  the storefront CLAIMS the ticket for that one request before reading the
  file (`campaign_media_ticket_claim`), checks the bytes, stores the file
  and calls `attach_campaign_media`, which consumes the ticket within 10
  minutes of the claim and holds every rule itself (JPEG / PNG / WebP up
  to 2 MB, MP4 / WebM up to 8 MB or 4 MB on a line, the key
  `campaigns/<id>/<slot dir>/<uuid>.<ext>`, pixel bounds) and audits under
  the Ops user's name; a file it refuses is deleted again. Movement comes
  only as a video (the storefront pauses it off screen and holds it still
  for reduced motion): no GIF, and the storefront refuses an animated WebP
  or PNG from its bytes, the one check the database cannot make. Minting
  and removing share the slot's lock (one-bigint 42050). Removing an
  image (`clear_campaign_media`) first revokes every unused ticket for the
  slot, so an upload in flight cannot put it back. No secret or storage key
  is shared between the apps. The files are public-read under random keys
  like the sellers' art (CDN-served loops); tester preview hides a campaign
  and its pages, not the bytes behind a URL someone was given, and removing
  or replacing an image unhooks the file without deleting it. Kept public
  by the owner 2026-12-04 with that laid out. Flag a writer of the slots
  other than `attach_campaign_media` / `clear_campaign_media`, an upload
  path that reads or stores a file before claiming the ticket, or a rule
  checked only in Ops or only in the storefront; do not propose a shared
  upload secret, a URL field, or private or signed preview files instead.
- **A campaign runs on ONE ordering platform** (`1790101100`): the database
  refuses storefront settings on a base44-linked campaign or one with other-
  source orders, refuses linking a storefront campaign to base44, and refuses
  a non-storefront order in a storefront campaign; Campaign Setup and
  `linkGroupBuyExternal` refuse first and say why. The storefront is for NEW
  campaigns.
- **Ops places a storefront campaign's order FOR the customer on
  p2collective.app, never writes it** (`1790107300`, Ian 2026-12-04: "If
  they have an account on the p2 collective app I would like the manual
  order to link to their account so they can see the order confirmation in
  their orders history as if the customer placed it normally"; group buys
  only; unpaid until the member pays or an admin records the payment on the
  order sheet; the usual email; no account → refused unless the operator
  confirms the override). Orders → Add order on a storefront campaign
  (`MemberOrderDialog`) mints a one-time ticket
  (`storefront.ops_order_ticket`: the member resolved in the database from
  the email on their account, the order, the Ops user; only its sha256
  kept, claimable 10 minutes) and POSTs only the token to p2collective.app
  `/api/ops/group-buy-orders`, which claims it and places the order through
  the member form's own `placeOrder` (the storefront stays the only
  pricer), consuming the ticket in the same transaction
  (`ops_order_ticket_use`). `storefront.orders.placed_by` names the Ops
  user (null = the member placed it); a deferred trigger refuses an order
  with `placed_by` and no used ticket for that user and member, and neither
  it nor `auth_user_id` ever changes. A form's client token places one Ops
  order (`orders_ops_client_token`; a ticket reusing it for another customer
  or campaign is refused, a no-account customer being the email Ops typed),
  and after an answer that leaves the outcome
  unknown the dialog resends only that same order. The no-account override stores
  `auth_user_id` NULL (CHECK `orders_owner_or_ops`): priced, capped,
  numbered and imported like any other, seen and emailed by nobody, and
  cancelled from its order sheet through `ops_order_cancel_ticket` (a
  member's order stays theirs to cancel); it is refused, at placement and
  again at commit, once an account uses its email, and an account that has
  never opened the app (no profile) is asked to sign in once first. Neon
  Auth's sign-up can't share a lock with us, so a sign-up in the same
  instant can still leave one ownerless: the Orders page lists
  (`listNoAccountOrdersWithAccount`), the order sheet flags and the dialog
  rechecks right after placing any no-account order whose email an account
  uses now, and the operator
  cancels it and places it again in their account (never moved
  automatically: Ian chose no-account orders, and the organizer fee is
  decided per account). The storefront refuses a placement
  the member's own form would refuse (campaign shown to them, Group buys
  switch, caps, open-order question) and one for a suspended member. To an
  address one of the member's orders in the buy ships to with no part of it
  in a box here, the order is an ADDITION to it ("A member adds to a paid
  order as a separate payment" below, `1790109200`): written with that
  order's name and address and priced with
  its other parts, so the address pays shipping once, even when the order
  there is unpaid (once the operator answers the open-order question; the
  storefront never merges an Ops placement into it). The dialog previews no
  total (the storefront prices); the answer's total, shipping and `addedTo`
  are shown after it is placed. A no-account order is never an addition.
  Flag a
  writer of `storefront.orders` in Ops (the exceptions are the ship-to
  correction and kits taken off an order, below), a member taken from anything but the
  ticket, or an Ops-only order in a storefront campaign; do not propose
  relaxing the one-platform rule for these orders.
- **A p2collective.app order's ship-to changes only before any box exists
  for it, never re-priced, and the member changes it themselves until then**
  (`1790109300`, 2026-12-06: Ops' correction; `1790110500`, Ian 2026-12-11:
  "Self-serve until boxed", after order 2026-E2-118's member changed only his
  account name once he had paid and the order kept the old one). A member's
  unpaid order on its own still changes on p2collective.app through the
  storefront's own `updateOrderShipTo`, which may re-price it. Every other
  change of a placed order's recipient, phone or address goes through ONE
  writer, `storefront.order_ship_to_set`: the member from the order page
  (the storefront's session, `lib/orders/placed-ship-to.ts`) and the order
  sheet's "Correct ship-to" (`StorefrontShipToEditor` →
  `public.correct_storefront_ship_to`, a reason required). It writes the
  order and every live part of an order paid in parts (`1790109200`: they
  share one name, address and box) together, on the storefront orders AND
  Ops' copies in one transaction (the values the import's mapper writes, so
  Fulfillment and a direct-ship quote's address check see them at once; the
  import writes them again). Locks 42001 on each part's Ops order ascending →
  42010 (the campaign) → the storefront orders → Ops' copies → the buy's
  import lease row (FOR SHARE: refused while any import holds the lease,
  since a run reads the storefront rows after claiming it and would write the
  old ship-to back; the Import button's own older pull is the one residual);
  compare-and-set on `storefront_ship_to_version` of what the form loaded;
  audited per part (`ship_to_changed` on the storefront order,
  `storefront_ship_to_corrected` or, for the member,
  `storefront_ship_to_changed` on Ops' copy) with which fields changed,
  never an address. Refused (`storefront.order_ship_to_blocked`, the
  sentence both forms show first) while a box here carries any part (draft
  or finalized, not cancelled), a direct-ship transfer was made for a line,
  a line shipped direct, or the order is cancelled; and when the new state
  takes another outside-the-lower-48 surcharge (that re-prices it). A part
  that can still be paid changes its name and address only inside that one
  statement (`orders_addition_guard` accepts it under the mark
  `storefront.ship_to_group` = `'together-1'`). The member's order email
  gets a note of the change (recipient, city, state, ZIP; never the street).
  The Ship dialog's draft also compares the recipient's NAME with the one
  its rate was quoted for when it sends one (`create_shipment_draft`
  `p_expected_to.name`), since a name can now change between the quote and
  the draft; an Ops release older than that sends none and is still
  accepted on the address alone, so until it is replaced a name changed
  between its quote and its draft can still print the quoted name (the one
  residual: the box still goes to the address on the order). Inputs as the
  storefront's own ship-to form takes them. Flag
  another writer of a placed storefront order's ship-to, a member taken from
  the request, a change that moves one part apart from the others, that
  writes money, speed or status, or that lands with a box.
- **Direct ship is routing only** (no customer surcharge); **split-kit fees are
  per-line snapshots**; **cash processor fee is a true gross-up** defined by
  the storefront and imported as stated. **On p2collective.app the admin fee
  is charged once per member per buy** (Ian 2026-12-04; storefront 13662de):
  a member's second order carries none, and a cancelled order's fee moves to
  their next order that can still change. Each order imports with the fee it
  was charged and reconciles against its own total, so Ops computes no fee
  per order; Campaign Setup labels it "/ member" except on a base44 campaign.
- **Direct ship may be ONE choice for the whole order, over a size, or a
  choice per line over a product size** (`1790107700`, Ian 2026-12-06:
  "For this upcoming buy we allow direct ship if the total of physical
  products (not COA, they dont count) exceeds 30", then "make the whole
  order minimum number a setting in campaign setup"). A line may ship
  direct only when it is ticked "Vendor ships direct" in the line form
  (`group_buy_products.vendor_ships_direct`, `1790109700`, Ian 2026-12-09:
  "there is no freight charge from vendor, why does it have to be set
  above 0"; never on a COA report, by trigger); `direct_freight_usd` is
  only the vendor's charge per box and may be 0. Both campaign sizes NULL:
  members choose per line on any ticked line. `group_buys.direct_ship_line_over_kits`
  N ("Each product, over kits", `1790109700`, Ian: "only if one product is
  above a certain amount like 30", "Only that product"): still per line, a
  ticked line may go direct only with MORE than N kits of that product, each
  line on its own. `group_buys.direct_ship_over_kits` N ("Whole order, over
  kits"; never set with the other, CHECK `group_buys_direct_ship_one_size`;
  neither shown for base44) makes it the order's choice, counted PER VENDOR
  (`1790108700`, Ian: another vendor's T100 "doesnt count towards the 50"):
  a vendor's ticked physical lines may go direct once the order holds MORE
  than N kits of them (COA reports and unticked lines never count, half
  kits half), and a live storefront order that ships anything direct sends
  every direct line of every vendor over the size and nothing else.
  Ian's defaults: back at the size or under, the order ships from us; an
  order wholly direct still pays the campaign's shipping fee.
  **An order paid in parts counts and chooses as ONE order, and a placed
  order can be switched afterwards** (`1790109800`, Ian 2026-12-09: "allow
  customers to go back and set their orders as direct ship if it
  qualifies. I also need to be able to set an order direct ship myself",
  "if multiple orders were made that put the total over 50"). Both sizes
  count across the order's group (its lead and live parts,
  `storefront.order_direct_ship_lines`), and on a whole-order campaign each
  vendor's direct-ship lines go together across every part: a new part's
  lines follow that vendor's lines (the storefront prices it that way; Ops'
  Add order is made to follow), and a part whose kits take ANOTHER vendor
  over the size leaves that vendor's lines from us until the switch sends
  them ("Ship the rest direct too"; Codex round 1). A vendor new to the
  order follows the order, and an edit keeps only what its STORED lines
  ship, never what a request sends. Rollback floor (Codex round 2): a direct
  line in an order of several payments is accepted only from a transaction
  that set `storefront.direct_group` = `'group-1'` (the storefront's
  `loadFreshInputs` and the switch), so an older build that prices a
  payment on its own fails instead. `storefront.order_direct_ship_set`
  is the one writer of a placed order's choice (the whole group, the
  storefront's lines and Ops' copy together; locks 42001 per part → 42010 →
  rows → import lease FOR SHARE, as the ship-to correction): the member on
  p2collective.app's order page, to direct only, while the buy is open;
  the organizers from the order sheet ("Direct ship",
  `public.set_storefront_direct_ship`), either way. Ian did not answer the
  four follow-up questions, so the safe defaults stand: a switch never
  re-prices (paid parts keep what they paid), every part has a payment in,
  no part is in a box here or shipped direct, a paid faster UPS label is
  never left with no box (refused with the reason), and the organizers are
  held to the same size. The order sheet's per-line "Direct ship from
  vendor" is for other orders only.
  p2collective.app prices and offers it (`lib/pricing.ts`
  `directShipRefusal`, under the campaign lock), Ops' Add order
  (`MemberOrderDialog`) sends the same, and
  `storefront.assert_direct_ship_order` binds it for every writer at
  commit (deferred triggers on `storefront.order_items`, and on
  `storefront.orders` for an order brought back from cancelled or moved
  to another campaign; the commit-time order key `'ship_box_orders'`,
  42060, taken before it reads the sizes; per line it refuses an unticked
  line or one at the product size or under). A size, a line's tick or a
  product's digital flag changed later reaches orders written after it
  only; the MODE (per line, with or without a product size, or whole
  order) can't switch once any order
  of the campaign has a direct line, cancelled or refunded ones included
  (they can come back; `group_buys_direct_ship_mode`), so no order's
  freight is ever counted again. `v_direct_freight` counts such a
  campaign's boxes per order, vendor, rate and box size (the group's
  boxes on its first physical line); every other campaign per line, as
  before. Campaign Setup saves both sizes compare-and-set
  (`expected_direct_ship_over_kits`, `expected_direct_ship_line_over_kits`),
  like the shipping steps. Flag a per-line direct choice on a whole-order
  campaign, a count that includes COA, a reader that decides a line may
  ship direct from its freight instead of the tick, a writer of a placed
  order's direct choice other than the switch, a switch that re-prices or
  that a member makes back to us, a part judged without its group, a freight reader that
  counts such a campaign per line, or a check that reads a size before
  taking the key.
- **A storefront order's shipping steps up with the kits WE ship**
  (`1790106900`, Ian 2026-12-04: "0-30 kits is $10, 31-60 is $20 etc"; he
  chose the kits we ship). `group_buys.shipping_fee_usd` is every order's
  fee up to the first step; `group_buys.shipping_tiers`
  (`[{over_kits, fee_usd}]`, at most 10, `over_kits` strictly increasing in
  half-kit steps, fees in whole cents, CHECK `group_buys_shipping_tiers_valid`
  for every writer) lists the steps, and an order whose shipped kits are
  MORE than a step's `over_kits` pays that step's fee (the highest it
  passes; a later step may be cheaper). Shipped kits leave out COA reports
  (`products.digital`) and vendor-direct lines; half kits count half.
  p2collective.app prices it (its `lib/pricing.ts`, at placement and every
  edit under its campaign lock) and Ops imports the fee as stated and never
  recomputes it, so a step changed later reaches new orders and edits only.
  Only a writer that prices by the steps may set a stepped campaign's
  shipping: trigger `storefront.orders_shipping_steps_writer` refuses an
  insert, or an update naming `shipping_fee_usd`, on `storefront.orders` for
  a campaign WITH steps unless the transaction set `storefront.pricing` to
  `'shipping-steps-1'` (the storefront's `loadFreshInputs` does), so an
  older storefront build mid-deploy or after a rollback fails instead of
  charging flat; a pricing change an older build can't honour bumps that
  value in both places. The steps are edited in Campaign Setup → Campaign
  with the fees (saved by `updateGroupBuy`, compare-and-set on
  `expected_shipping_tiers`: a tab that loaded other steps saves nothing,
  and steps typed but unsaved are kept, not overwritten, when the stored
  ones change; `src/lib/shippingTiers.ts` only shows them and says why a
  typed list would be refused); a base44 campaign takes its shipping from
  base44 and is not shown them. Flag a second place that prices the steps,
  a count that includes COA or direct lines, an Ops reader that recomputes
  an order's shipping from them, or a storefront writer of an order's
  shipping that skips the `storefront.pricing` mark.
- **Orders ship to US addresses only; outside the lower 48 they pay $10
  more shipping, named apart** (`1790107000`, Ian 2026-12-04: "Only US
  addresses (including US territories such as puerto rico) can
  participate. Any shipments outside the continuous 48 states ... incur an
  additional $10 shipping fee that is noted as such for the customer"; he
  chose group buys AND the store, and no military AA / AE / AP).
  `storefront.ship_state_ok(code)` (50 states, DC, PR, GU, VI, AS, MP) binds
  `state_code` on `storefront.orders`, `storefront.store_orders` and
  `customer_profiles` by CHECK. `storefront.remote_shipping_usd(code)` is the
  surcharge (10.00 for AK, HI and the five territories, else 0).
  `remote_shipping_usd` on both order tables is the part of
  `shipping_fee_usd` that is the surcharge, and `shipping_fee_usd` stays the
  WHOLE shipping. So Ops imports it as stated with no change, and payouts,
  the collective's fee, the P² quote's `customer_shipping_charge_usd` and
  the PRT order carry it (the shop that ships gets the $10). The member sees
  it as its own line. The triggers `orders_remote_shipping` /
  `store_orders_remote_shipping` (BEFORE INSERT, and UPDATE OF state_code,
  shipping_fee_usd, remote_shipping_usd) refuse a row whose surcharge is not
  its state's or exceeds its shipping. That is its own rollback floor: an
  older storefront writes 0 and cannot place a remote order at all, and it
  cannot EDIT one either, because on a group-buy order to a remote state the
  trigger also refuses a shipping write unless the transaction set
  `storefront.ship_region` = `'remote-10'` (the storefront's
  `loadFreshInputs`; bumped in both places by a change an older build can't
  honour). Applying the file refuses while any unpaid order ships to a remote
  state without the surcharge, so settle any such order first. A group
  buy adds it on top of the shipping step, never inside it. A store order
  adds it on top of the shop's fee, and a free-shipping count never waives
  it. The storefront's `lib/customers/ship-region.ts` holds the same two
  lists. Flag a writer that prices an order without it, a reader that shows
  the member `shipping_fee_usd` as "Shipping" without taking it out, or a
  second state list.
- **A group-buy order may pay for a faster UPS label, and Fulfillment
  cannot miss it** (`1790107100`, Ian 2026-12-04: "+$20 for 2nd day air UPS.
  +$50 for next day air UPS. This needs to be highlighted in fulfillment so
  that the person fulfilling the order cannot miss it"). The campaign's
  offer is `group_buys.ups_second_day_air_usd` / `ups_next_day_air_usd`
  (every campaign starts at $20 / $50; NULL = not offered; Campaign Setup →
  Campaign, "Faster shipping"). The order's choice is
  `storefront.orders.ship_speed` (`standard` | `ups_second_day_air` |
  `ups_next_day_air`, the Shippo service tokens) with `expedite_fee_usd`,
  which, like the remote surcharge, is INSIDE `shipping_fee_usd` and kept
  only to show as its own line, so Ops imports shipping as stated with no
  change. For every writer: CHECK `orders_ship_speed_shape` (no fee on
  standard, a fee on an upgrade, fee + surcharge within shipping), trigger
  `orders_ship_speed_offered` (a speed or fee that changes must be one the
  campaign offers now, at its price now) and
  `storefront.assert_ship_speed_box(order)` run at commit by deferred
  constraint triggers on `storefront.orders`, `storefront.order_items` and
  `public.products` (a product turning digital): an upgraded live order
  holds a line WE ship, never COA-only or all vendor-direct. Rollback floor:
  the shipping, speed or fee of an order that has an upgrade, or had one
  before the write, is written only by a transaction that set
  `storefront.ship_speed` to `'expedite-1'` (the storefront's
  `loadFreshInputs`, beside the steps and surcharge marks), so an older
  build cannot re-price an edit without the upgrade and no writer can drop
  the speed and keep the charge. The member's form never drops a chosen
  speed on its own: with nothing left in the box it refuses and offers
  "Use standard shipping instead". The upgrade covers our box
  only; the vendor ships direct lines as usual. Ops reads the speed LIVE
  from `storefront.orders` by number and campaign (`listFulfillmentQueue`,
  `getOrder`; no import or server change), and `src/lib/shipSpeed.ts` names
  it and says which Shippo rates meet it (a faster UPS service counts).
  Fulfillment lists those orders first with a solid red badge, a red row
  and a count banner; the Ship dialog opens with a red banner, picks the
  cheapest matching UPS rate and lists matching rates first, and asks
  before a label of another service is bought or a manual box recorded;
  the order sheet shows the badge and the fee inside shipping. Flag a
  reader that shows an upgraded order without the flag, a writer that
  prices the upgrade from anything but the campaign row read under the
  campaign lock, a Ship path that buys another service without asking, or
  a reader that shows the member `shipping_fee_usd` as "Shipping" without
  taking the upgrade out.
- **The assistant is read-only: it proposes, the operator applies.**
  `src/lib/assistant.ts` + `AskAssistant` explain records and draft text;
  its tools are read tools pinned to the selected campaign
  (`readAuditTrail`, `listOrderRecon`, and the Verify button's on-chain
  lookup `lookupTxPayment` without its write), a draft is text the
  operator pastes or a field they still submit, member fields are never
  sent (hand-picked facts, `redact()` over facts and tool results drops
  member-field keys and scrubs emails/phones/handles from strings; the
  tracking-email draft sends the first name only and never names a
  product or the campaign — Ian 2026-11-10, the same rule as the
  storefront's emails), and every question is
  audited (`assistant_asked`, question scrubbed). On the order sheet only
  it may also PROPOSE a crypto payment fix (`propose_fix`: verify, reject,
  undo rejection, re-open on another network, add hash, set override) — a
  card with an editable reason and an Apply button, nothing more. Apply is
  the operator's click: it runs the sheet's OWN handler for that control
  (same guards — reason required, status re-checked, one hash per order,
  this order's payments only), under the operator's name, and is audited
  again as `assistant_fix_applied`. Never give the model a write tool,
  never let a proposal apply without the click, and never automate the
  manual confirmations it explains — they are the safety design, not
  toil. The key lives on the `Anthropic API` datasource only. Settled
  with the owner 2026-10-13; proposals added at the owner's request
  2026-10-25.

- **Auto-reconcile acts only on what the chain settles.** The pass
  (`src/lib/autoRecon.ts`, run by `AutoReconProvider` after every import
  and when Reconciliation opens) verifies pending crypto hashes, re-points
  a pending hash to the ONE other network that shows it paying our wallet
  (`repointPendingPaymentNetwork`, evidence in the audit row), and corrects
  an order's rail through the shared `src/lib/railCorrection.ts` (the
  order sheet's button runs the same code). It never rejects, overrides,
  prices a native coin, moves a hash between orders, or touches a
  storefront order's rail (the mapper owns it) — those stay with the
  operator, listed under "needs you" where the assistant may propose them
  (a storefront order whose claim is not live follows its verified Ops
  payment in the database, `1790110400`).
  Flag a place where the pass would act on ambiguous evidence (two
  networks, a hash another order holds); do not propose widening it to
  rejections or overrides. Settled with the owner 2026-10-25.
  Since 2026-11-10 `lookupTxPayment` counts what our wallet NETTED per
  token in the transaction (`src/lib/txNet.ts`, the storefront's
  `classify.ts` rule after ST-2026-0017), and a transaction our wallet
  signed itself or that spent its own stablecoins comes back with
  `needsPerson`: no caller records it (the pass lists it under "needs
  you", Verify leaves it pending). Flag a reader that sums inbound
  transfers or records a `needsPerson` result.
  Since 2026-12-13 (Ian: "Yes, build it", after order 2026-E2-376's
  Coinbase withdrawal reached the wallet through Coinbase's batch contract
  and Verify found "no transfer") the netting also takes the ETH a
  transaction's calls moved (Moralis `internal_transactions`,
  `moralis.ts` `internalEthTransfers`): only plain CALLs that carried value
  and did not fail, the transaction's own call never counted twice, and
  none at all when any call in it failed (a call inside a failed one moved
  nothing, and Moralis lists calls flat), two value calls are identical (a
  call listed twice can't be told from two, the transaction's own call
  included) or the list is not of a known shape; Verify then says why. ETH
  that moved to the wallet, or from another wallet of ours, in a call that
  was not counted puts the payment to a person (`needsPerson`), an end
  Moralis gave in an unknown shape counting as possibly ours, and "Record
  our swap" refuses a swap (its fill, for a 1inch one) with such ETH, since
  what it spent can't be told; and if
  Moralis refuses the parameter the
  transaction is read as before. Native ETH still counts $0 until a person
  prices it. Flag a reader that counts internal ETH from a transaction with
  a failed or doubled call, or counts the transaction's own value twice.
  **Our swap of a member's native-coin payment counts as that payment, once
  the operator confirms it** (`1790109400`, Ian 2026-12-06: a member paid in native SOL, he swapped
  it to USDC, "I want to be able to easily see the swap to confirm that
  money is in our wallet"). The order sheet's "Record our swap" on a
  payment that brought in native ETH or SOL reads the swap on-chain
  (`lookupSwap`, netted by `txNet.ts` against the order's receiving
  wallet: signed by it, a stablecoin kept there, none of its own
  stablecoins out, nothing in from another wallet of ours) and stores it
  in `public.payment_swaps` only through `record_payment_swap` /
  `remove_payment_swap` (42001, the wallet re-proved, audited). A hash
  that stands as a payment on any order is refused: a swap pasted as a
  payment is rejected there first. Since `1790110300` (Ian 2026-12-11: "is
  it possible to have swaps get the place of payments rather than having to
  override?", then "Yes, build it") it COUNTS: the order sheet's Check shows
  the figure and what it makes of the order (`payment_swap_preview`), and the
  operator's confirm passes it back as `p_count_usd`, refused if it moved.
  The figure is the customer's share only (`payment_swap_share`, the one
  rule): the stablecoins the swap kept x the coin this payment sent / the
  coin the swap spent, never more coin than the swap has left after the other
  payments it converted, so a swap never counts more than it produced. A
  swap made before the payment arrived is refused. It is written on the
  payment itself (`verified`, `amount_usd` = its own stablecoins + the share,
  `value_at_pay_usd` = the share), so every reader of payments is unchanged
  and none reads a swap; a standing override still wins, removing the swap
  takes it back, and rejecting the payment drops it (trigger
  `payments_swap_guard`, which also refuses any other change of a counted
  payment's money and any verifying of a payment whose hash is a recorded
  swap). Nothing counts without the click: no pass finds, records or counts a
  swap. One with no figure passed (recorded before, or whose spend the chain
  does not show) is shown only. A RELAYED swap counts as ours too (`1790110100`, Ian 2026-12-11,
  after 2026-E2-215's 1inch swap was refused as "not signed by" the
  wallet: "Yes, change it"): 1inch Fusion takes our ETH in one transaction
  the wallet signs and a resolver sends the stablecoin in another. Either
  may be pasted; `src/lib/relayedSwap.ts` proves the pair by the order hash
  1inch logs in both (placed by our wallet in a transaction it signed,
  filled by 1inch's router), never by amount or time, and both are
  recorded (`tx_hash` the one the stablecoin arrived in, `sent_tx_hash` our
  send). `lookupTxPayment` uses the same proof: the fill of an order any
  wallet of ours placed comes back `needsPerson`, while a customer's own
  1inch swap into our wallet still counts as their payment; a fill that
  paid the wallet more than once is put to a person by both (one resolver
  transaction can fill our order and a customer's); a search that
  could not finish is an error, never "not ours". Other relayed services
  are refused. Flag a reader that sums swaps beside payments, a writer of a
  swap or of `value_at_pay_usd` other than these functions, a count without
  the operator's confirm or beyond the customer's share, or a pair matched
  without the order hash.
  **Money in a buy's wallet with no hash pasted is listed, never matched**
  (`1790110000`, Ian 2026-12-09, after 860 PYUSD for 2026-E2-134 sat in the
  Solana wallet unseen because nobody pasted its hash: "Yes, build it").
  Reconciliation's "No hash" tab scans, for a storefront campaign, the
  wallets its payment options name (an EVM address on Ethereum and Base)
  since an hour before its first order (`src/lib/walletArrivals.ts` over
  the providers' wallet histories, `listEvmInbound` / `listSolInbound`),
  hides every hash a live Ops payment, a live storefront claim or a
  recorded swap holds (`checkWalletArrivals`), and nets the rest by the
  payment lookup's own rule (`fromTransfers`): a move of our own money is
  counted, never listed, and so is dust under a dollar (address-poisoning
  spam). Each row shows what the wallet kept, its sender and the orders
  that sender paid before, and ranks the campaign's owing orders by
  remaining amount (`arrivalOrderHints`, a hint only, never preselected:
  two members can owe the same amount). The operator picks the order and
  adds the hash through `addPaymentHash` (pending, then verified
  on-chain as usual) or marks it handled with a reason
  (`public.wallet_arrivals_handled`, written only by
  `mark_wallet_arrival_handled` / `unmark_wallet_arrival_handled`,
  audited). The scan writes nothing, and nothing records, verifies or
  matches a payment on it; a base44 buy (the shared Settings wallets) is
  not scanned. Flag a path that adds a hash or a payment from the scan
  without the operator's click and pick, a reader that counts a handled
  mark as money, or an arrival reaching the assistant.

- **A crypto payment is verified against the wallet the ORDER was told
  to pay** (`1790105800`, Ian 2026-11-29: "I need to be able to change
  the wallet address per buy"). `public.order_receiving_wallets(order_id)`
  is the one rule: per network, a storefront order's payment option
  (`storefront.orders.payment_option_id`, matched by storefront id, number
  and campaign as the registry proves it; an EVM option counts on ETH and
  Base alike); on a network outside that option's family (or with no option)
  the BUY's own option there, active first, then newest (`1790110200`, Ian
  2026-12-11, order 2026-E2-236: an ETH order paid on Solana to the buy's own
  wallet was looked for in "the old default sol wallet"); else the Settings
  wallet (base44, pasted, manual orders, a buy with no wallet on that
  network). Every lookup takes it —
  `lookupTxPayment(method, hash, settings, wallets)`, fed by
  `listPendingCryptoPayments.wallets` (Reconciliation, the auto-reconcile
  pass and its cross-network re-point) or `getReceivingWallets` read at
  click time (the order sheet's Verify, the assistant's `lookup_tx`) —
  and `recordChainVerification` writes only while its `expected_wallet` is
  still that order's wallet on the payment's network, as does the
  re-point (`repointPendingPaymentNetwork`, for the target network): both
  re-read it after the 42001 lock through
  `public.lock_order_receiving_wallet`, which holds the order and its
  storefront order FOR SHARE and `app_settings`, `wallets` and
  `campaign_payment_options` IN SHARE MODE, then reads on a fresh
  snapshot; both also require `expected_ours_digest`, the list of our
  wallets the lookup judged the signers against. Missing wallets are
  refused, never quietly replaced by Settings on the client. A payment
  option's group, rail, token and address never change in place
  (`payment_option_identity_fixed`; retire it and add one). Each network
  also lists `ours` — Settings, the wallets table, every campaign's
  options — and a transaction any of them signed, or in which money came
  into the receiving wallet from one of them whoever signed, comes back
  `needsPerson`: money moved between our own wallets, never a buyer's.
  Flag a lookup that nets against the Settings wallet for an order whose
  buy has a wallet on that network, a verification write without `expected_wallet`, or an
  edit of an option's address.
  **Every wallet of ours is a `public.wallets` row** (`1790106000`, Ian
  2026-11-30 "Yes, build it", with his three defaults: count Base,
  an EVM wallet is added on ETH and Base, an option must pick an added
  wallet). `wallets.is_default` marks the ONE wallet per network that
  base44, pasted and manual orders verify against;
  `app_settings.<chain>_wallet_address` mirrors it, written only by the
  `wallets_default_to_settings` trigger (a direct write that disagrees is
  refused). A crypto payment option carries `wallet_id` (required, on its
  own network, active while the option is; the address is copied from
  it, and a writer passing only an address gets the matching wallet or a
  refusal); it joins the option's fixed identity. A wallet's network
  never changes, its address is set once and never edited or cleared (its
  snapshots, payments, rail-card history and place in `ours` belong to
  that address: a new address is a new wallet, made the default if it
  should be), it cannot be retired while an active option offers it (or
  its EVM twin), an on-chain wallet is never deleted (retired instead:
  default-checked payments reach it through Settings, not a key), and a
  default cannot be retired (`wallet_integrity`). Every EVM wallet has a
  row on ETH AND Base (the migration creates missing twins; an EVM option,
  Make default and retire/reactivate refuse without both). The app
  writes wallets only through `add_receiving_wallet`,
  `set_default_wallet`, `set_wallet_active`, `set_wallet_address` (lock
  42005, plain-sentence refusals, audited); an EVM wallet's ETH and Base
  rows are added, retired and made default together. Readers: a rail
  card sums only the wallets the CAMPAIGN's money on that network sits in
  (what its live orders were told to pay there, through
  `order_receiving_wallets`, for each order's rail AND every network it
  holds a live payment on; for orders checked against the default, every
  wallet with `ever_default` — sticky, never cleared — since their money
  may sit in an earlier default; plus its vendor-send and refund
  wallets) — never every wallet on the chain; wallet coverage and the Planner pool
  every active ETH, Base and Solana wallet (`poolWallets`), each read on
  its own network. Flag a reader that sums every wallet on a chain for
  one campaign, a Base row read on Ethereum, a client write of the
  Settings wallet keys, or a payment option with a typed address.

- **A member's saved pay-from wallets help a person match payments; they
  never decide one** (`1790107500`, Ian 2026-12-06: "I want the ability
  for customer's to record their wallet address for ethereum and solana
  in their account settings. This will be used by us to help verify
  payments"). p2collective.app's account page saves, optionally, one EVM
  address (Ethereum and Base) and one Solana address per member in
  `storefront.customer_wallets` (chain `evm` | `sol`, CHECK shapes, one
  per chain). Trigger `customer_wallets_guard` refuses, for every writer,
  an address payments are sent to — any `public.wallets` row on those
  networks, retired ones too, and any shop's `seller_wallets` row except
  the member's own shop's — through `storefront.customer_wallet_is_ours`
  (EXECUTE revoked from PUBLIC), so a member who pastes the address they
  paid TO is told so. The storefront's audit row
  (`customer_wallets_updated`) names chains, never an address. Ops reads
  them only on the order sheet (`getOrderMemberWallets`, its own load and
  never in `getOrder`, whose row feeds the assistant): each address with
  explorer links, flagged when it has since become one of ours or other
  members saved it too. Verify then says, on screen only, whether the
  money came from the saved wallet for that network
  (`src/lib/memberWallets.ts` over `TxLookupResult.payers`: `senders` of
  the tokens behind the verified amount — its stablecoins, or a
  native-only payment's coin — `signers` apart). Only a sender is
  "sent from"; a signer that sent nothing is said to have signed, no
  named sender is "can't tell", never a non-match, and when the senders
  are not the whole answer (a paying transfer names none,
  `sendersComplete`; a kept token also left the wallet,
  `keptAttributable`) it says why it can't tell whose money stayed.
  Nothing records, verifies, rejects or
  re-points a payment on a saved wallet, the auto-reconcile pass ignores
  them, and no assistant fact, lookup_tx result or applied proposal's
  audit row carries one. Flag a write or pass that acts on a saved
  wallet, or a member wallet reaching the assistant or an audit row.
  **The history of the wallets members paid FROM is derived, never
  written** (`1790107900`, Ian 2026-12-06: "I want to record a history of
  customer's wallet addresses as they submit payments"; his choices: the
  member's record and an address search in P2 Collective Orders, and the
  Ops order sheet; app members only, not base44). The storefront already
  keeps each claim's inbound transfers (`onchain.transfers`: sender,
  token, amount) and what the wallet kept (`onchain.gains`);
  `storefront.v_payment_senders` turns that into one row per standing
  claim (verified or mismatch; never rejected, pending, an organizer's
  recorded swap or a `self_signed` claim) and its ONE sender
  (`1790108500`, after `1790108300` / `1790108400`): EVERY inbound
  transfer in the transaction that is not a well-formed zero, whatever
  its token, must come from one named address, and that address must
  have sent a readable positive amount of a token the wallet KEPT (its
  stablecoins, else the network's coin when that is all it kept; a claim
  recorded before the storefront kept `gains` names none). Two senders of
  anything (a second payer, a stranger's positive dust, a swap
  counterparty), an unnamed sender or an unreadable entry name nobody; a
  zero-value poisoning send blocks nothing. Never one of our wallets (`customer_wallet_is_ours` for
  that member, so a seller's own shop wallet stays theirs, flagged
  `own_shop`). Saved wallets show beside it and are rechecked the same
  way at read time (`now_ours`, counted for no one). Readers are
  owner-only functions — `member_payment_wallets`,
  `wallet_address_members` + `wallet_address_owner` (P2 Collective Orders
  Members), `order_payment_senders` (`getOrderPaymentSenders`, its own
  load on the order sheet, never `getOrder`, the assistant or Verify's
  message) — and each says how many OTHER members paid from or saved an
  address, because an exchange's withdrawal wallet is shared. Nothing
  gates, verifies or re-points a payment on it. Flag a second writer of
  wallet history, a reader that names a sender for a zero-value or
  pass-through transfer, a payment with two senders of its money, or one
  of our wallets, a grant of these to the
  storefront or portal role, or a member address reaching the assistant.

- **The ordering-app shipments pass acts only on hand marks with nothing
  recorded here.** `src/lib/autoAdopt.ts` (run by `AutoAdoptProvider`
  after every base44 import and when Fulfillment opens) pulls down what
  the other admin marked shipped by hand in base44. A base44 item's
  `shipped_date` format names its writer (ISO = this app's push, display
  text = base44's UI), and only hand marks are acted on: a local line with
  NO box, draft or adopted row is recorded through
  `adopt_upstream_shipment_untouched` (`1790103100`: the Adopt button's
  write behind a lock-held zero-attribution proof, so a mark is recorded
  at most once; one date, clamped quantity, fresh re-read first); a
  vendor-direct line whose whole quantity carries one usable mark is
  stamped through `markOrderDirectFulfilled` after the same re-read;
  lines already shipped here that base44 shows undated get their date
  written back (`pushShippedDatesUpstream`, trail line first, verified).
  It never records over a line that already has a box or draft here (a
  possible double shipment goes under "needs you" with both records),
  never acts on an order-level status alone, never resolves two dates.
  The write-back plans from one read, writes the local trail line, reads
  the order AGAIN with nothing awaited before the PUT and refuses if
  `updated_date`, status, notes or items moved; base44 has no conditional
  update, so the one network hop between that read and the PUT is the
  residual every upstream push in this app carries (`pushShipmentUpstream`
  included) — accepted, not a finding. Flag a place where the pass would
  record over local evidence, act on an ISO-dated item, or write upstream
  without the second read; do not propose widening it to order-level
  statuses or to linking products. Settled with the owner 2026-11-01.

- **A storefront campaign imports on its own, through the button's
  import, and leaves every row it would turn red to a person**
  (`1790106200`; asked for before campaign 14, the first buy on
  p2collective.app, because members' Paid status and progress bars move
  only once Ops holds the order). THE import is `src/lib/orderImport.ts`
  `runOrderImport`: the Import button (`ImportRunnerProvider.startImport`)
  and the auto-import pass (`src/lib/autoImport.ts`, run by
  `AutoImportProvider` when Ops opens, every 3 minutes while any page is
  open, and when Campaign Setup opens or "Check now" is pressed, through
  `runQuiet`) call it; never copy its steps. Every run of a campaign —
  button or pass, any tab, any operator — holds the campaign's import
  lease (`claim_order_import`, taken over 5 minutes after a dead tab's
  last renewal, given back by `finish_order_import`): two imports side by
  side duplicated a pending receipt. Every write of a run is fenced: it is
  sent only within 30 s of when a proven claim or renewal was SENT
  (renewing first, and checking a late-answering renewal's age again)
  and never after a renewal fails, so a run that stalls past the takeover
  stops at its next write instead of writing beside the new holder. One run per tab as well: a click during the pass waits for it,
  the pass skips a look while anything imports. The pass imports only
  rows DUE in `v_storefront_import_rows` (the row's md5 moved since it
  last imported clean — `storefront_import_digests`, written for rows
  whose every result was ok — or a live order has no copy here, or a
  cancelled order's copy here is not cancelled or still holds money); the
  rejected claims of
  EVERY pulled row, due or not, are released first, as on every pull. It
  holds, never
  writes, and lists under "needs you" (Campaign Setup, the Import page):
  a row the mapper refuses, every due claimant of a shared hash (which
  order it pays is a person's call; nothing moves a hash between orders),
  claims on several rails, and — read by `screenStorefrontImport` right
  before the row would be written — a number Ops holds elsewhere, a SKU
  the campaign does not sell, a claimed hash live on another order or
  rejected on this one — and a cancellation of an order Ops holds money
  for, decided in the same call that would cancel it
  (`cancel_storefront_order_unless_money`: the 42001 lock as its own
  statement, then the payments on a fresh snapshot; the button keeps
  `syncOrderStatus`). A screen that cannot answer holds the row (its
  answer always ends with a `checked` row; without it there is none). Only
  an order or cancellation that ran ok closes a failure or records a
  digest — a release alone never does. A row still red at run
  time lands in the failure basin and the list, as from the button. The
  list is replaced by every full look and emptied once nothing is due.
  The pass ALSO runs on the server (Ian 2026-12-01: "lets build the server
  side import"): Neon Function `sndgbimport` on the main branch (`server/`,
  deploy steps in `server/README.md`), fired by a Neon schedule trigger
  every 2 minutes, so orders import with no Ops tab open. It runs THE pass
  and THE import (`runAutoImport` → `runOrderImport`, same lease, actor
  `Ops server (auto-import)`), then the reconcile pass `runAutoRecon` for
  each campaign whose import wrote (as `runQuiet` does) and, once every quarter
  hour, for every storefront campaign. Its SQL is the `src/actions/**`
  files themselves, each `{{params.x}}` occurrence bound as its own text
  parameter the way UI Bakery binds it (`server/sql.ts`, which refuses any
  other `{{ }}` form, a second statement or another datasource), each in
  its own transaction under `SET LOCAL statement_timeout` 60 s /
  `lock_timeout` 30 s, so the DATABASE cancels a write long before the
  5-minute lease takeover (a client-side timeout alone would leave the
  statement running). It answers
  only a POST carrying Neon's `X-Neon-Trigger-Invocation-Id` (stripped from
  every other caller), never waits for a held lease, and never writes to
  base44 (no `base44_*` settings; rail writes refused). The browser pass
  stays ("Check now", and the fallback if the trigger is disabled). Flag a
  second import implementation (server SQL or steps written apart from
  `src/actions` / `src/lib`), a run without the lease, a pass path that
  writes a held row, a digest recorded for a row that was not clean, a
  server route that runs without the trigger header, or a server path that
  talks to the ordering app.

- **A paid order ships even with a pending hash** (`1790102900`). The
  money gate on every pack/ship path (Ready and Direct queues, direct-ship
  candidates, the draft / manual / transfer functions, both purchase
  claims, transfer finalize) is `recon_status IN ('matched', 'over')`
  and not held — nothing else. Received counts only verified money (or
  the operator's override), so matched already means verified money
  covers what is due; a pending hash is shown (order sheet,
  Reconciliation, a "pending hash" badge on the Fulfillment row), never a
  gate. The write-off keeps its pending check: a write-off forgives money
  a pending hash may still be. Do not re-add `pending_payment_count = 0`
  to a ship gate. Settled with the owner 2026-10-28.

- **A box recorded shipped by mistake is cancelled at once; the label
  refund settles on its own** (`1790103200`). "Cancel shipment" on the
  Ship dialog (`cancelShipment` → `cancel_finalized_shipment()`, 42001
  lock) empties the finalized box (what it held stays in
  `cancelled_items` and the `shipment_cancelled` audit row), so its units
  are back on the pack list and in inventory now and the order re-enters
  Ready to pack; the Shippo refund stays a separate money fact on
  `refund_status`, requested and re-checked as before, and nothing waits
  for it. A cancelled box takes no items and its record never changes
  (triggers), and it is not a shipment: the queue, the order list, the
  delivery poll and every push surface skip `cancelled_at IS NOT NULL`,
  and `markShipmentPushed` refuses it. The cancel refuses a box the
  carrier reported moving / delivered / returned / failed, or the
  operator recorded delivered / reshipped (a return, not a cancel), and
  an adopted `'upstream'` record (corrected in the ordering app first, or
  auto-adopt records it again). Every write of an order's SHIP STATE to
  the ordering app — a box's push, a cancelled box's reset, the
  auto-adopt write-back — recomputes the whole order, so all three hold
  the ORDER's upstream lease (`upstreamLease` in `src/lib/pushShipment.ts`
  over `claim_order_upstream()` / `releaseOrderUpstream`,
  `order_upstream_leases`): claimed under 42001 BEFORE the writer reads
  what shipped here (a push's box must still be pushable), renewed right
  before the PUT (stamping `dispatched_at`; at most one sent write per
  order is unresolved), released on every ending — the dispatch only once
  the ordering app answered the PUT; an unanswered one
  (`B44UnreachableError`) holds for 10 minutes whatever a re-read shows.
  A cancel refuses while the order's lease or dispatch is fresh, so no
  write planned or sent before a cancel lands after its reset. Pass the
  lease deps and a `loadPackable` loader (never pre-read rows) to every
  such writer. The order-sheet payment pushers (tx refs, rail) also PUT
  `notes` but never items, dates or status; they are outside the lease
  and carry the house read-to-PUT residual. The ordering app is then
  reset for that one box (`resetVoidedShipmentUpstream`, also offered for
  a refund-voided pushed box): only ISO ship dates this app wrote, only
  on items no longer covered here, the box's tracking note marked
  cancelled, and status moved off shipped / partially_shipped only when
  this box's push evidently set it — to partially_shipped if anything
  else shipped, else the status the operator picks (default: the
  `prior_status` the push now records, else verified). Hand-typed dates
  and `delivered` are the other admin's and stay. Until
  `upstream_reset_at`, the row says "ordering app not reset" instead of
  offering "Record here" for the box that was cancelled. Settled with
  the owner 2026-11-01.

- **One box may carry several paid orders of one member to one name and
  address** (`1790109100`, Ian 2026-12-06: a member paid nine orders to one
  address, each before placing the next, so the storefront's same-address
  merge, which joins only an UNPAID order, kept them apart; "Yes, build it"
  to combining them in Fulfillment). A shipment stays one box, one label;
  `public.shipment_orders` lists every order it carries and
  `shipments.order_id` is its LEAD (the order the box was made from, whose
  contact is on the label; written for every box by trigger, never changed).
  Who may share a box, for every writer (`shipment_orders_guard` through
  `public.order_box_key`): storefront orders only (no `external_id`, so no
  ordering-app push recomputes a shared order), same campaign, same
  customer, same recipient name and address compared as the storefront's
  merge compares an address (the name counts because it is printed on the
  label: a forwarding suite rides in it). The list is fixed as the box is
  made; a box holds only lines of its orders and every order it names puts a
  line in it. `create_shipment_draft` / `create_manual_shipment` take
  `p_with_order_ids` (each re-proved with the lead's own gates: live, not
  held, address, paid), every order's 42001 key ascending first; every
  writer of an existing box takes `lock_shipment_orders(shipment)` (42001 for
  each order it carries); the purchase claim re-proves every order before
  the money POST. Readers of "an order's boxes" (Fulfillment's queue, the
  order list, the order sheet, photos, the audit trail, the add-item gate,
  p2collective.app's order page and deletion sweep) read `shipment_orders`;
  a box's label cost counts once, on its lead. The Ship dialog
  (`listShipBoxOrders`) lists the member's other packable paid orders to the
  same name and address, ticked by default; the box ships at the fastest
  speed any of them paid for (`fastestShipSpeed`) and is insured for what
  they all paid. The order sheet also shows everything the customer ordered
  in the buy across all their orders (`listCustomerBuyOrders`,
  `src/lib/customerBuy.ts`, its own load, never in `getOrder`; Ian: "see
  everything someone ordered all at once even if it was in separate
  payments/orders"). Flag a reader of an order's boxes that reads
  `shipments.order_id`, a box writer that locks only the lead, a box that
  carries a base44 or another member's order, or a label cost counted on
  every order of a shared box; do not propose merging the orders
  themselves (each stays its own order, paid and reconciled apart).
  **Every Fulfillment tab lists those orders as ONE row** under the
  earliest number (Ian 2026-12-14: "I only see one fulfillment order per
  customer address and all the additional orders are listed in that. Use
  the first order as the one shown in the list"; `src/lib/orderPackages.ts`,
  layout only): the row sums each product across them, lists the others
  with their own flags (each opens its own Ship dialog), and its Ship opens
  the earliest order's dialog, which ticks the rest into its box; so a row
  joins only orders that can all go in a box now (paid, not held, something
  of ours left: the dialog's rule) or none of which can. Filters
  and the shipment session keep or drop a whole row (the session fits all
  of a row's orders or none). Flag a reader that splits a row's orders
  apart or a write the layout decides.
  **The vendor ships those orders' direct lines as ONE package**
  (`1790110800`, Ian 2026-12-13, after 2026-E2-001 and its five add-on
  payments sat as six rows: "That should all be one fulfillment order").
  Fulfillment's Direct ship tab lists them as one row with the kits summed
  per product and vendor, and its "Vendor shipped"
  lists every outstanding direct line of them all: each vendor's package
  takes one carrier + tracking (a tracking per line stays one tick away,
  and is the default for an order alone), written by
  `public.mark_direct_lines_shipped` (42001 on every order ascending, all
  or nothing, lines of several orders only under one `order_box_key`,
  refused when a line's quantity or its order's ship-to moved since the
  dialog read them, audited per order with the package's orders). "Undo
  direct" stays per order. Flag a package write that stamps part of its
  lines, one across orders with different box keys, or one that is not
  anchored to the quantities and ship-to the operator confirmed.

- **A member adds to a paid order as a separate payment, and the whole
  order pays shipping once** (`1790109200`, Ian 2026-12-06: "The customer
  needs to be able to add to their order after they have placed an initial
  order. Even though each is a separate payment it needs to appear like
  they are adding to their cumulative order for the buy. This only applies
  if they are placing it to the same address"; asked how an addition's
  shipping is charged, he chose "Once for the whole order"). Kits to an
  address with a changeable order still MERGE into it (p2collective.app);
  once that order is paid or has money on its way and no part of it is in
  an Ops box (draft or sent), new kits are an ADDITION: its own
  `storefront.orders` row, number, payment and Ops reconciliation, with
  `adds_to_order_id` naming the order's FIRST part (flat; set at insert,
  never changed; same campaign, member and recipient name + address,
  `storefront.order_ship_to_key`, the comparison of Ops' shared boxes;
  trigger `orders_addition_guard` for every writer, which also keeps an
  unpaid linked order's name and address). The storefront prices every part
  under its campaign lock: a part's step is what the order's step comes to
  with its kits less what its other parts not yet in a box carry (never
  below zero); one part carries the $10 outside-the-lower-48 surcharge
  (`orders_remote_shipping_check` accepts $0 on a part while another live
  part carries it); a faster UPS label is paid by the part that chose it
  and the others ride in its box. Cancelling a part moves what the rest owe
  onto the earliest part that can still change, as the organizer fee moves;
  with none and the rest still owing it, the cancel is refused.
  `orders_group_writer` refuses an addition, or a write of a part's
  shipping, speed or cancel, from a transaction without
  `storefront.order_group = 'additions-1'`, so an older build can't price a
  part as if it were alone. An order Ops places for the member
  (`MemberOrderDialog`) is an addition the same way, with no total shown
  first (see "Ops places a storefront campaign's order FOR the customer").
  Ops imports each part's shipping as stated and
  reads no link: Fulfillment already offers the parts (one name and
  address) in one box. The member sees one order with several payments
  (order page, Orders list, Home). Flag a part priced without its others, a
  second writer of the link, a part whose ship-to changes apart from its
  other parts (`1790110500` moves them together), or an Ops
  reader that recomputes a part's shipping; do not propose merging paid
  orders or charging each payment its own shipping.

- **A member may ship an order on its own, chosen at checkout only, and it
  pays its own shipping** (`1790109900`, Ian 2026-12-09: "Some customers
  place multiple orders to the same address but want them to be shipped
  individually ... the orders are amended into one single fulfillment to
  the same address but the option to allow individual shipments. This
  will incur a separate ship charge if selected"; asked whether it could be
  switched later: "Checkout only"). Combining stays the default (the merge,
  the additions above, the shared box). When the member's cart would join
  an order to that address, p2collective.app's form also offers "Ship this
  order on its own": the order is placed as its own order with
  `storefront.orders.ships_alone`, priced alone (its own shipping step,
  surcharge and faster label). The flag is set at insert and never changes,
  never sits on an addition (CHECK `orders_ships_alone_unlinked`), and no
  addition names such an order (trigger `orders_ships_alone_guard`), so
  every group rule treats it as an order alone; the storefront never merges
  a later cart into it or adds one to it, and a line written into it needs
  the transaction mark `storefront.ships_alone = 'alone-1'` (trigger
  `order_items_ships_alone_writer`), so an older build after a rollback is
  refused rather than merging into it. In Ops `order_box_key` is NULL
  for it (read live by number and campaign), so every box rule keeps it in
  a box of its own and Fulfillment shows "ships on its own" (queue row and
  Ship dialog). Flag a writer that changes the flag after placement, a
  merge or addition into a ships-alone order, a box that carries one with
  another order, or a reader that groups it with the member's other orders;
  do not propose switching it on a placed order.

- **Kits come off a p2collective.app order only through Ops' "Take kits
  off", and kits are added to a paid one as an add-on payment**
  (`1790110700`, Ian 2026-12-13, after order 2026-E2-239: Paige swapped a
  paid member's NAD+ for a second Klowverine with the order sheet's Edit qty
  and Remove, which change only Ops' copy, so the member still saw the order
  as placed; then "Add-on payment" for added kits, "Prompt to ask if its a
  refund or credit and record accordingly" for removed ones, "Only the
  kits"). On a p2collective.app order the order sheet offers no Edit qty,
  Remove or Add item; Ops-only edits made before are flagged and only undone
  there. "Add kits for the member" opens Add order (`MemberOrderDialog`)
  filled with the order's customer, its ship-to as the storefront holds it
  and its payment option, so p2collective.app places and prices it as an
  addition (`1790109200`). "Take kits off" runs
  `storefront.order_kits_remove` (Ops: `public.preview_storefront_kit_removal`,
  a dry run rolled back, and `public.remove_storefront_order_kits`), the one
  writer of kits off a placed order: the storefront lines and Ops' copy
  together, the total down by exactly what those kits were charged
  (`round(price x qty, 2)` per line as the storefront rounds it, plus the
  split fee when its half kit goes); shipping, the organizer fee, insurance,
  a tip and the other kits are never re-priced. What comes back is
  `LEAST(kits value, what Ops shows overpaid once they are off)`, and with
  money back the organizer picks: account credit is a
  `member_credit_entries` 'given' row naming the order (ledger writer
  `kits`), emailed like any credit, and counted by Ops as billed on the order
  and revenue of the buy (`kit_credit_usd` in `v_order_reconciliation` and
  `v_group_buy_pnl`), which the member_credit order credit that spends it
  offsets; a refund leaves the order overpaid and the sheet's own refund
  form (`addOrderRefund`) records it. Locks as the ship-to change (42001 each
  part's Ops order → 42010 → rows → import lease FOR SHARE, refused while an
  import runs → 42080 for credit); compare-and-set on the storefront order's
  version and the amount the preview showed. Refused while a box here
  carries the order, a changed line has a direct-ship transfer, shipped
  direct or comps more kits than it keeps, Ops' copy has Ops-only edits or
  lags p2collective.app, or a payment is still being checked (a pending hash
  or claim, a coin swap that may deliver); and for no kit left, a new half
  kit, account credit above the new total, a change of the bulk price credit
  owed, a bulk-priced line left under its minimum, or a direct ship or faster
  label that no longer holds. The bulk price's commit check stands aside for
  it only under the mark `storefront.bulk_lines` =
  `'kits-off-1:<order>:<storefront.bulk_lines_digest of its group>'`,
  recomputed at commit, so any other write of those rows gets every check;
  like the project's other transaction marks it is a rollback floor, not an
  authentication, and a transaction that forges it on purpose is not stopped
  (accepted, Codex round 2). `storefront.order_kit_removals` records each
  removal (never changes): the member's order page shows what came off and
  how the money came back, never the reason or who, and their credit history
  reads "Kits taken off <order>". Flag another Ops writer of a placed
  storefront order's lines, a removal that re-prices anything but those
  kits, removed-kit credit Ops does not count as billed, or a paid order
  whose total is raised in place; do not propose top-up payments on a paid
  order (the storefront takes one payment per order).

- **Group stock is funded equally by the partners, not by the profit

  split.** Stock-plan commits and group-stock adjustments sit inside
  `v_group_buy_pnl.net_profit_usd`, but a party's payout is
  `pct × (net + group stock) − group stock / N − personal deductions`
  (`src/lib/payout.ts`, used by the Financials overview, the Dispersion
  tab and the dashboard — never re-derive it inline). N is the number of
  split parties, so 50/50 today. Settled with the owner 2026-10-24.

- **A COA product is digital, with no freight and no testing cost of its
  own** (`1790102000`): "COA - <sku>" rows are flagged digital on insert
  whatever the writer passed (the ordering-app sync passes nothing), an
  update that would make one physical is refused, and a COA campaign line
  with testing cost or freight is refused with the reason. A COA is a
  digital copy of a lab report; the product it certifies carries the
  testing cost. Settled with the owner 2026-10-25.
  **A COA line is shown under the product it is for** (`1790109000`, Ian
  2026-12-06: "can We make it so COA items are always displayed as a sub
  item for the product?"). `group_buy_products.coa_for_line_id` names the
  line of the same campaign whose report it sells (composite FK; trigger
  `group_buy_products_coa_for`: only a COA line names one, never a COA
  line; written with none, a line keeps its link or takes the line its SKU
  names, "COA - R30" → R30). The SKU often does not name it (COA GHK/KPV
  is for GHK50/KPV20), so the line form's "COA for" picker is required;
  the database does not refuse a COA line without one, because the Ops
  release before this one has no picker and keeps saving lines until the
  next release, so the Products table flags it "no product picked".
  Readers list each COA right after its product and draw it under it:
  `listCampaignProducts` / `getOrderItems` order by it, `src/lib/coaLines.ts`
  places rows; p2collective.app does the same (campaign page, landing
  strip, order page). Shown only: nothing prices, caps or checks by it.
  Flag a line list that sorts COA lines apart from their product, or a
  reader that decides the product from the SKU instead of the link.

- **A COA report states the tested mass and the purity, and the endotoxin
  screening when the lab ran one** (`1790104000`). Every row of
  `storefront.coa_reports` carries `mass_mg` (what the lab measured, mg)
  and `purity_pct` — required by the COA Reports form, by
  `add/updateStorefrontCoaReport` (a missing or malformed one refuses
  with zero rows, never raises) and by the table itself
  (`coa_reports_mass_and_purity`), because p2collective.app's COA library
  summarises every report by those two. `endotoxin` is `pass` / `fail`
  when the report has a screening and NULL when it has none: an outcome,
  never a number (labs report it against a limit, and a bare value reads
  as a measurement). The version digest that guards edits and deletes
  covers all three (the same column list in the list, update and delete
  actions). The house shops' reports (P², PRT) are NOT here: the library
  reads those live from each house's batch records. Flag a writer that
  files a report without mass or purity, or a place that prints an
  endotoxin value; do not propose making the two optional. Settled with
  the owner 2026-11-09.
  **A blend's report also lists its components** (`1790104900`, Ian
  2026-11-10: "There are 4 components to the KLOW each with their own
  mass and purity"). `mass_mg` / `purity_pct` stay required and are the
  BLEND's (the lab's total quantity and blend purity), so every summary
  keeps its meaning; `components` is NULL for a single substance, else
  2–12 `{name, mass_mg, purity_pct}` in the report's order, both figures
  required per component, names unique ignoring case
  (`storefront.coa_components_valid`, CHECK `coa_reports_components`, for
  every writer). Nothing adds the components into the total (a lab may
  measure it on its own; the form only shows the sum). Mass and purity
  take three decimals (NUMERIC(11,3) / (6,3)), as labs state them. The
  version digest covers `components` (list, update, delete). The P²
  house records the same thing as one `batch_tests` row per component
  figure (P² Orders `1790001100`, `batch_tests.component`), and every
  batch summary there — QC roll-up, price sheet, the storefront library —
  reads only the vial's own tests. Flag a reader that lets a component's
  figure stand in for the blend's.

- **A member who buys a COA says what goes on it, until the organizers
  lock it for the lab** (`1790107200`, Ian 2026-12-04: "Customers who
  order a COA need an additional section after ordering where they can
  enter the Company/Customer name ..., a website or email address, and
  ... a 300x300 logo image"; his answers the same day: one set per
  ORDER, optional, editable until the organizers lock it, logo
  public-read). `storefront.order_coa_details`, one row per group-buy
  order holding a COA line (`storefront.order_has_coa`: a line whose SKU
  is `is_coa_sku`; store orders carry no COA): the name, ONE website or
  email field (its kind derived by `coa_details_contact_kind`), the logo
  as a 300 × 300 PNG under `coa-logos/<campaign>/<uuid>.png`. The member
  writes it on p2collective.app (asked right after ordering, then on the
  order page) only through `order_coa_details_save()`, with the member
  from the storefront's session; its BEFORE trigger holds every writer to
  the order being live, holding a COA and its campaign not locked
  (`order_coa_details_guard`, the 42070 key shared, the order row FOR
  SHARE). COA Reports lists them grouped by the product each COA is for
  (`coa_for_line_id`; an order under each of its products) with a product
  filter, and "Lock for the lab" (`set_coa_details_locked`, 42070
  exclusive, audited, reopenable) stops changes and downloads the lab's
  sheet read after the lock, one row per order and product (its COA
  column carries the quantity); the order sheet shows the details.
  Nothing about them gates payment, and an order without them gets a
  plain COA. Audit rows say what changed, never the values; the lab's
  sheet carries what goes on the COA, never the member's name or email,
  and every cell is formula-guarded, the names written as text cells a
  spreadsheet shows as typed (`lib/csv.ts` `csvCell` / `CsvText`). The details
  stay out of `getOrder`, whose row feeds the assistant. The logo is
  public under a random key like the campaign images; the key is minted
  and recorded here before the upload (`order_coa_logo_reserve`,
  `coa_logo_files`, which also says whether a details row points at it,
  for every writer, by trigger); a details row points only at a key
  reserved for its order and never used, released, claimed or swept, and
  the save also wants it under 10 minutes old by the wall clock. The
  storefront worker claims every file nothing points at
  (`coa_logo_files_claim`, 15 minutes after its key was minted, and once
  more a day on) and stamps it only once the bucket confirmed
  (`coa_logo_file_swept`); a claimed file can no longer be attached, and
  uploads give up after 60 seconds. Saves of one order run one after the
  other (`'coa_details_order_'` key).
  Flag a writer of the details
  other than the save function, a member path that names the order or
  user from the request, a lab export that carries member identity, or a
  change accepted after the lock.

- **A vendor payment is one batch: product lines plus the sends that
  carried the money, on any mix of rails** (`1790102100`). The Vendors
  page records through `addVendorPaymentBatch` → `record_vendor_payment_batch()`
  (`1790102200`, plpgsql so the 42002 lock is its own statement and the
  cap reads see every earlier batch) only: lines (kits and $
  per product) and freight say what was bought, sends (wallet, amount,
  token, tx ref) say which wallet each transfer left from, and the batch
  inserts whole or not at all with every refusal named. A batched line
  carries no wallet (CHECK) — its money is on its sends — and the
  deferred trigger `vendor_payment_batch_balanced` keeps sends equal to
  lines for every writer, so a batch is removed only as a whole
  (`deleteVendorPaymentBatch`, audited with every row). Kits and freight
  owed keep reading the LINES (`v_vendor_balances`, per-product
  progress, the kit caps); money out of a wallet reads
  `v_vendor_outflows` (unbatched rows with a wallet, plus every send) —
  never `vendor_payments.wallet_id` directly. The stock-plan commit and
  the at-cost reallocation still write single unbatched rows. Settled
  with the owner 2026-10-26.

- **An "Other" admin adjustment is an at-cost purchase of something the
  campaign does not sell** (`1790102300`): a typed name, unit vendor cost
  and one of the campaign's vendors instead of a `group_buy_product_id`,
  written only by `addOtherAdjustment`. It takes the same three at-cost
  assignments a product row can (party → that party's payout; both +
  stock → net profit via `v_group_buy_pnl.other_stock_usd`, funded equally
  by the partners; both → an outside-customer receivable), and the vendor
  is owed qty × cost (`v_vendor_balances.other_owed_usd`, inside
  `owed_usd`). It adds NO demand, MOQ, kits, freight or testing cost — the
  typed cost is the landed cost. `admin_adjustments.group_buy_id` is now on
  every row (filled from the product by the `admin_adjustments_fill_campaign`
  trigger for every writer, `1790102400`), so campaign scoping never needs
  the product join; the `admin_adjustments_other_shape` CHECK keeps the two
  shapes apart. Every payout consumer adds `other_stock_usd` to
  `stock_cost_usd` as the group stock figure (`src/lib/payout.ts` callers).
  The vendor is paid for Other items through the payment batch: picking
  the item as a payment line writes a `vendor_payments` row with no
  product, kits or freight, attributed to that item
  (`admin_adjustment_id`, `1790102600`, so the item row reads as paid and
  the item cannot be deleted while the money is attributed); the lump
  "Other items $" field writes the same row attributed to no item. Both
  sit in `v_vendor_balances.other_paid_usd`, capped together like kits
  and freight; an item line beyond its own remaining refuses under the
  same vendor-level confirmation.
  `v_vendor_balances` (and the wallet-coverage owed query) are keyed by
  the union of product lines, Other adjustments and payments
  (`1790102500`), so a vendor stays visible while money is owed or paid
  even after its last product line moves. Settled with the owner
  2026-10-26. An Other item is corrected in place through
  `updateOtherAdjustment` → `update_other_adjustment()` (lock 42002 in its
  own statement, then name, qty, unit cost; `expected_usd`
  re-snapshots) when the vendor changed its price or count; refused once
  its sale was received or the vendor was already paid more than the new
  cost (remove the batch first). Vendor and assignment never change by
  edit.

- **A kit line's price is what the vendor charged** (`1790102800`). The
  campaign's unit cost is the PLAN (MOQ, `vendor_order_value_usd`, the
  kits still to buy, at-cost pricing); a payment line whose value differs
  from kits × the per-kit list cost records that difference, not a
  mistake: `record_vendor_payment_batch` snapshots
  `vendor_payments.list_value_usd` (kits × the blended per-kit list cost
  at record time) on every kit line it writes, and `amount − list value`
  is the product's `v_product_profit.price_variance_usd`, which its
  `owed_to_vendor_usd` and profit include — so `v_vendor_balances`, the
  wallet-coverage owed query and `v_group_buy_pnl` follow what was paid
  once every kit is bought. Variance is PRICE only, never quantity: an
  over-buy at list has none and is flagged as over-bought exactly as
  before. Rows recorded before the migration, freight / Other-items rows
  and the single rows the stock-plan commit and at-cost reallocation
  write carry NULL (no variance; the latter two's amount is cost +
  freight by design). Flag a reader that prices bought kits off the live
  unit cost instead of the line; do not propose editing
  `group_buy_products.unit_cost_usd` to match one batch. Settled with the
  owner 2026-10-28.

- **Stock we already own sells under an in-house vendor** (`1790105900`,
  Ian 2026-11-30: "since its on hand and we own it there is no specific
  vendor for it and no cost. We can enter in a cost of good so as to
  track what our internal cost is for profit tracking"). `vendors.in_house`
  is set when the vendor is added (Vendors → Add vendor, "In-house stock")
  and never changes (trigger; `saveVendor` returns no row for the other
  kind). A line under one keeps its unit cost as the COST OF GOODS:
  `v_product_profit` still subtracts it (and any testing / freight on the
  line) from profit, so P&L and payouts read the real margin, while its
  `owed_to_vendor_usd` is 0 and `v_vendor_balances`, the wallet-coverage
  owed query, the Vendors page's kit progress, the Planner and Receiving's
  vendor list leave in-house vendors out. Nothing pays it or buys from it:
  a vendor payment to it or attributed to its line, an Other item from it,
  a stock-plan line for it and a PREORDERED at-cost row on its line (whose
  fall-through reallocation would pay the vendor) all refuse; a plain
  at-cost row is fine. A line moves to it only with no vendor payment, no
  stock-plan line, no preordered at-cost row and no "Mark placed" stamp
  (`ordered_from_vendor_at`, which an in-house line never carries: the
  Products page shows "on hand" instead, and the stamp locks at-cost
  adjustments). The payment and plan checks hold the line FOR SHARE; the
  line's check is a BEFORE UPDATE trigger. Members see its code on the campaign page like any vendor's.
  Flag a reader that counts an in-house line's cost as owed, or a writer
  that pays one; do not propose a NULL vendor for these lines.

- **The store has TWO house shops, each selling from its own app**
  (`1790103800`). `storefront.sellers.house_source` ('p2' | 'prt'; one
  house per source, replacing `sellers_one_house`) names the database a
  house sells from: P² from the P² Orders app, PRT from the PRT Operations
  app ("Peptide Ops DB"). `store_listings.p2_product_id` and
  `store_orders.p2_sales_order_id` / `_number` keep their names but mean
  the HOUSE database's ids (a PRT order's are NULL until the storefront
  writes it, which happens only once its payment verified on-chain; P²
  still writes a quote at placement). `store_listings` is unique on
  (seller_id, p2_product_id). PRT orders are fulfilled in the PRT app — not
  here, not in P2 Collective Orders (the 1790103600 header's wording is
  superseded). The PRT row is seeded SUSPENDED; approving it is the launch
  switch. Settled with the owner 2026-11-08.

- **A member listing can set a minimum order and free shipping by the
  ORDER's item count** (`1790104200`). `store_listings.min_per_order`
  (1–10) is enforced in the cart and again at placement, and stock under
  it reads sold out to buyers (the stored status keeps following stock
  > 0). `free_shipping_min_qty` (2–50, above the minimum, NULL when
  shipping is 0) waives that listing's fee once the WHOLE order from the
  shop reaches the count: every line counts, not only that listing's
  units. The order still pays ONE fee, the highest among lines not waived
  (p2collective-app `lib/store/cart-rules.ts` `orderShippingCents`, the
  same function on the cart and at placement). The checks live in
  `storefront.shop_check_listing_terms` (portal and core) and in the
  storefront's `lib/sellers/rules.ts` (its dashboard writes directly), and
  CHECKs bind every writer. House listings take their terms from their
  own app, through the storefront's house adapter: a hard minimum for most,
  and a house's 2-kit-minimum products (PRT since 2026-11-17, P² since
  2026-11-27, storefront bc9bd98) list with a minimum of 1, that house's
  $15 under-minimum fee and a count of 2 (one alone pays it, any second
  item from the shop waives it; a higher minimum stays hard) — the mirror
  row carries that fee and count, and P²'s fee lands on its quote as
  `customer_shipping_charge_usd`. The
  storefront has no per-order cap of its own since 2026-11-17 (a seller's
  `max_per_order` still holds; `1790105400` reworded the minimum's refusal). Flag a price that counts only the listing's
  own units, or a writer that skips the checks; do not propose
  per-listing counting. Settled with the owner 2026-11-09.

- **A listing's product type picks what the stage shows** (`1790104700`).
  `store_listings.product_kind` is `vial` (peptides, bac water, anything
  sold in a vial: the shared gold vial loop; the default and every older
  row) or `storage` (3D-printed cases and racks for vials, first sold by
  K&K 3D Designs: the closed storage case loop). The seller picks it on
  each listing (Ian chose per listing over per shop: one shop may sell
  both), through `storefront.shop_check_listing_kind` (portal and core) and
  the storefront's `lib/sellers/rules.ts` `checkProductKind`; a CHECK binds
  every writer. It picks the render only: no price, cap, ship or payment
  rule reads it. House mirror rows stay `vial`. A new type widens the CHECK
  and adds its render; flag a writer that skips the check or a reader that
  prices or gates by it. Settled with the owner 2026-11-10.

- **A member shop's listing carries its own lab reports** (`1790109500`;
  Ian, 2026-12-07: "I need a way for the store sellers to add a COA to
  their products"). `storefront.listing_coas`: the lab's own https link
  (no upload), the lab, batch, test date, tested mass (mg) and purity (%)
  — all required, so the store sums it up like a house COA — and endotoxin
  pass / fail when screened (NULL = not screened). Live = not removed and
  not taken down; it is live as soon as it is added and the store marks it
  as posted by the seller. Writers, every rule in the functions:
  `shop_add_listing_coa` / `shop_remove_listing_coa` (the shop's core,
  owner-only; the P2 Seller Portal's `portal_*` wrappers for member shops,
  P2 Collective Orders directly for organizer-run shops) and
  `listing_coa_take_down` (reason required; the seller sees it, members
  never do) / `listing_coa_put_back` (organizers, P2 Collective Orders →
  Sellers). A link taken down from a shop cannot be added to that shop
  again until it is put back. At most 12 live reports a listing, put back
  included (`1790109600`); one live copy of a link per listing (a retried
  add with the same details returns the same report). House-linked
  listings (`p2_product_id`) never take one. `store_listings.coa_report_id`
  stays unused for member listings. Locks: every writer takes the shop row
  (FOR NO KEY UPDATE), then the listing row, then the report — take down
  and put back too since `1790109600`, directly rather than through
  `shop_lock_seller`, so a paused shop's report can still come down — so
  the add's shop-wide take-down check reads after any take down it waited
  for. Flag a writer that touches the table directly or skips the shop
  lock, a member-facing read that returns removed or taken-down rows or
  who took one down, or an upload path. Settled with the owner 2026-12-07.

- **Member giveaways: set up in P2 Collective Orders, shown on the
  storefront's Home, every rule in this database** (`1790104300`). The
  organizers create, edit, end early, cancel and force-redraw in P2
  Collective Orders (`/store/giveaways`); members enter and claim on
  p2collective.app. Both call the `storefront.giveaway_*` functions, and
  nothing writes the three tables directly. The admin path is owner-only.
  The member path (`giveaway_enter`, `_claim`, `_settle`, `_take_notice`,
  `_due_ids`) is SECURITY DEFINER and takes the member from the
  storefront's session.
  - **Entering** needs a verified Telegram or Discord identity and no ban
    in force. The per-member Store switch does not apply.
  - **One giveaway at a time:** an EXCLUDE constraint on the window, for
    every writer.
  - **The draw** is `ORDER BY gen_random_uuid()` over eligible entrants
    never drawn in that giveaway, under lock 42040.
    - Entering holds the lock shared; the draw, a claim and every admin
      write hold it exclusive. So no entry lands in a giveaway being
      drawn, and a claim at the last second beats the redraw.
  - **Claiming:** a winner has `claim_minutes` (30 by default) to claim.
    After that `giveaway_settle` forfeits the winner (`expired`) and
    draws the slot again. An organizer's redraw forfeits the winner
    (`rerolled`, reason required), even after a claim.
  - **Display:** members see winners only by the handle they verified
    with (snapshotted at the draw), never by name or email.
  - **Ship-to:** the address is snapshotted at the claim, for the
    organizers only. It is never written to an audit row.
  - **Off Home** (`1790104400`, Ian 2026-11-10): an organizer can take a
    DRAWN giveaway off members' Home and put it back
    (`giveaway_set_hidden`, `hidden_at` / `hidden_by`, audited
    `giveaway_hidden` / `giveaway_shown`). Home skips it everywhere (no
    announcement, no previous-winners line, no past result), but a
    winner's claim still open in it keeps showing to that winner and
    settling runs as before: hiding changes what members see, never who
    won. A CHECK keeps an undrawn giveaway from being hidden; one still
    running is cancelled instead.
  - **Claim for them** (`1790105600`, Ian 2026-11-24: "if a person we
    want to have the prize is chosen they dont have to claim themselves
    we can do it for them"): an admin claims a live, unclaimed winner's
    prize inside the SAME claim window (`giveaway_claim_for`, owner-only,
    lock 42040, audited `giveaway_claimed_for`). The window binds the
    organizers too (CHECK `claim_in_time`): once it closes the slot is
    being drawn again. The ship-to is snapshotted by the one rule both
    claims share (`giveaway_ship_to`); a member with no complete address
    is still claimed for, with none (the organizers get it from them),
    while the member's own claim still requires one. `claimed_by` names
    the organizer and is final (guard trigger); members, Home and the
    claimed email only say THAT the P² Team claimed it, never who.

  Flag a draw that can pick a forfeited or ineligible member, an entry
  that can land after the draw read the entrants, a writer that
  bypasses the functions, a hidden giveaway that voids or hides a
  winner's open claim, an organizer claim outside the winner's window,
  or a member-facing read of `claimed_by`. Do not propose letting unverified members
  enter, or showing winners by name. Settled with the owner 2026-11-09.

- **A store payment a person must see is flagged, listed and emailed; the
  organizer converts it by recording the swap** (`1790104600`). The
  storefront nets each token in minus out for the receiving wallet per
  transaction and counts only stablecoin gains (`onchain.gains`): ST-2026-0017's
  Jupiter swap had read $320.51 for $160.34 of USDT. It flags
  `storefront.payments.flags`: `off_token` (a token the order didn't ask for;
  native / unlisted not counted, another stablecoin at face value) and
  `self_signed` (the receiving wallet signed it — the shop's own swap — which
  pays nothing on a buyer's claim), with a one-sentence `flag_note` that never
  carries the buyer's email, address or a key. P2 Collective Orders →
  Payments to check (`store_payments_to_check`, owner-only) lists every
  shop's flags; the storefront worker emails each to `ORGANIZER_ALERT_EMAIL`
  and stamps `flag_notified_at` only once sent. The organizer records the swap
  (`store_record_conversion`: under the storefront's tx-hash lock 42022 and
  the order's row lock; a PENDING claim with `conversion_of` on the SAME order
  by composite FK; a buyer-pasted copy of that swap on the order is closed
  and recorded fresh; a newer record replaces one still being checked) — the
  storefront verifies it, credits the net gain, pays the order and resolves
  the flag — or marks it handled (`store_resolve_payment_flag`, reason
  required, money untouched). The portal role gets none of these. Flag a
  writer that edits a flagged claim's amount by hand, a reader that sums
  inbound transfers when gains exist, or a grant of these to the portal role;
  do not propose pricing a native coin automatically. Settled with the owner
  2026-11-10.
  **Payments to check lists every problem payment, not only flags**
  (`1790105300`, Ian 2026-11-16: "I need to be able to see these issues …
  when they are paying PRT" — ST-2026-0080 paid on Base, asked Ethereum, sat
  "not indexed" unseen; a PRT order is nowhere in P2 Collective Orders until
  paid). `storefront.store_payment_problem()` is the one rule the list, the
  sidebar count and Mark handled share: `flagged` first, then `not_found`
  (pending 30 min after pasting), `rejected` (its order still unpaid — ONE row
  per order, its latest rejected claim, `rejected_count` in all), `short`
  (mismatch, order still payment_submitted 30 min on), `not_payable` (money
  that arrived after paid/cancelled). A recorded swap is never its own row.
  An unflagged problem is closed in `handled_*` (`handled_problem` names
  which), kept apart from `flag_resolved_*` because the storefront reads
  those as "this FLAG was handled"; a claim whose problem changes comes back.
  Marking a rejected row handled stamps the order's earlier rejected claims
  ("(with payment #N)") and refuses if a later one exists. Recording a swap
  stays flagged-only. Nothing here changes a claim's status or money. ST-0080
  itself was recorded by `1790105200` (claim flagged off_token with what
  arrived on Base; Ian's ETH→USDT swap recorded through
  `store_record_conversion`; the worker paid the order). Flag a list, count or
  handler that decides "open" without `store_payment_problem`, or a
  `handled_*` write that touches `flag_resolved_*`.

- **A member shop may post each paid order to its OWN webhook, once**
  (`1790105000`, Ian 2026-11-10, first for ELPEPPYJOE BREWERY, who buys
  labels in his own system). The seller saves the URL (https, a public
  domain name — never an IP literal or a local name) and the Authorization
  header in P2 Seller Portal → Settings (`portal_set_order_webhook` →
  `shop_set_order_webhook`); no granted function returns the header, and
  audit rows carry the host and its last 4 only. The storefront posts on
  the paid transition (`afterStorePaid`) and its worker sweeps what that
  missed (`order_webhook_due`: paid, after the latest save, within 7
  days), through `order_webhook_claim` — the send-once ledger
  `store_order_webhook_sends` is claimed BEFORE the POST — and
  `order_webhook_finish` (sent / refused / unreachable). A send is NEVER
  repeated, whatever came of it: a receiver that answered badly may still
  have bought the label. The payload is the order number, the buyer's name,
  the full ship-to, the items with quantities and the shipping paid —
  never the buyer's email or phone. The storefront refuses any address that
  resolves to a private or reserved network at connect time and follows no
  redirect. Flag a retry, a second send of one order, a granted path to the
  header, or a payload field beyond those; do not propose a UI Bakery
  automation for it (Ian chose the store-built design).

- **An order label may return to a saved address other than its
  ship-from** (`1790105100`, Ian 2026-11-12: "I need to be able to define
  the return address for the label separately from the ship from address
  sent to shippo"). `receive_addresses.return_address_id` is the standing
  pairing (Receiving → Addresses, "Order labels return to", NULL =
  itself); the Ship dialog preselects it and the operator may pick
  another for one label. The rate is quoted with Shippo `address_return`
  (UPS re-quote strips its phone too), and `create_shipment_draft`
  records `shipments.return_address_id` / `return_address` and
  content-checks the live active row exactly like the ship-from; the
  purchase claim re-proves it. A pairing to an archived address is kept
  and the dialog makes the operator pick — never a silent fall back to
  the ship-from. Transfers and manual records carry none. Flag a quote
  that sends one return address and a draft that records another, or a
  path that falls back to the ship-from without the operator seeing it.

- **The organizers can open the store to one member by hand**
  (`1790105700`, Ian 2026-11-27: "HOW CAN I MANUALLY TURN ON STORE ACCESS
  FOR THEM THEY ARE HAVING ISSUES WITH TELEGRAM LINKING", then "Yes, build
  it"). The store used to open only on a verified Telegram / Discord link,
  and the Store switch of `1790103500` was a veto, never a grant; a link
  row written by hand does not hold, because the storefront's six-hourly
  sweep deletes a Telegram link the Bot API places outside the P² group.
  So the grant is on `storefront.member_access`
  (`store_granted_at / _by / store_grant_reason`, all or none, reason ≤ 500,
  CHECK `member_access_store_grant_whole`), written only by
  `storefront.set_member_store_grant()` (P2 Collective Orders Members
  dialog → `setStoreMemberGrant`: lock 42003 as its own statement, then a
  FOR UPDATE read; opening needs a reason; audited `member_store_grant` /
  `member_store_grant_revoked`). The storefront opens the store on a link
  OR a grant (`decideStore` in its `lib/customers/access-rules.ts`), the
  Store switch off still closes it, and the grant covers the STORE only:
  giveaways (the `giveaway_*` functions read `customer_identities`) and
  selling still need a link. A member opened by hand orders with no handle.
  Flag a grant read that skips the Store switch, a giveaway or seller path
  that accepts the grant, or a writer of these columns other than the
  function.

- **A member's account credit spends on group buys and in the P² shop,
  and comes out of the sale it is spent on** (`1790107400`, Ian
  2026-12-06: "Give them a $100 credit to spend in the group buy or the P2
  store. It cant be spent on PRT or seller stores"; his answers the same
  day: out of the sale it is spent on, applied automatically at checkout,
  never expires, the member is emailed). `storefront.member_credit_entries`
  is the ledger (given / taken_back by the organizers from P2 Collective
  Orders → Members: a REQUEST recorded first in
  `storefront.member_credit_requests` by `member_credit_start`, then
  applied exactly as recorded by `member_credit_carry_out` or closed unused
  by `member_credit_cancel`, all owner-only under the member's lock; a
  member has at most one open request, the same on every screen
  (`member_credit_open_request`), carrying it out again replays the first
  result, and it expires 15 minutes after it opened (clock read after the
  lock); the form's client key makes a retried or late start return its own
  request even once closed, and the same kind and amount carried out in the
  last 10 minutes comes back as `repeat` until the organizer confirms, so a
  lost answer, a closed dialog or a second tab can never move the credit
  twice; spent / returned written only by the order
  triggers when an order's `credit_usd` changes), rows never change or go
  away (the "credit added" email stamps `notified_at` once), and the
  balance (`member_credit_balance`) never goes below zero: every movement
  takes lock 42080 on the member and is checked after it. An order's
  `credit_usd` changes only while it is unpaid; a cancel returns it (the
  BEFORE trigger zeroes it, so every cancel path does). A group-buy order
  keeps `total_usd` as its price and the member pays `total_usd −
  credit_usd`; the cash gross-up is worked on what credit leaves (CHECK
  `credit_usd ≤ total_usd − processor_fee_usd`); a no-account order and an
  Ops-placed order take none. A store order takes credit only in the P²
  house (trigger), where `total_usd` is what is left to pay
  (`subtotal + shipping − credit`, CHECK), the P² quote carries the credit
  as its `discount_usd`, and an order credit pays in full is paid with no
  payment destination. Ops books a group-buy order's credit as its ONE
  `order_credits` row with `source = 'member_credit'`, written only by
  `sync_storefront_member_credit` (the import calls it for every storefront
  order it writes; it reads the amount from the storefront order itself),
  so recon reads `due = billed − credits` (matched at $0 when credit paid
  it all) and P&L books it as "Customer credits" against that buy; an
  operator cannot add, change or remove that row (trigger;
  `deleteOrderCredit` skips it), and `v_storefront_import_rows` keeps a
  live row due while its copy here does not carry its credit. Ops' copy only
  ever errs short: when an order's credit goes DOWN (an edit, a cancel), the
  order trigger lowers the Ops row in the same transaction
  (`gb_order_credit_lower_ops`), so no importer, old or new, can leave an
  order reading more paid than it is; a credit that goes up reaches Ops at the
  next import. The sync reads the storefront order `FOR SHARE` (42001,
  then that row, then the credit row), so a lowering and a sync never
  interleave into a stale figure. Flag a payment
  lane that asks for `total_usd` on a credited group-buy order, a writer of
  the ledger other than the functions and triggers, a credit path into PRT
  or a member's shop, or an Ops reader that counts a member credit as money
  received; do not propose an expiry or a second ledger in Ops. Since
  `1790110600` the bulk price's credit (next bullet) is given / taken back
  in the same ledger, as rows that name the order, only by
  `storefront.bulk_credit_settle`. Since `1790110700` kits the organizers
  take off an order are credited there too, as 'given' rows naming it, only
  by `storefront.order_kits_remove` (below).

- **A campaign line may have a bulk price, reached by the whole order, and
  kits already paid for get the difference as account credit**
  (`1790110600`, Ian 2026-12-11, mid-buy on Elora & More 2.0: "10+ kits of
  Klowverine/$170 per kit" and four more lines; "Yes, build it" to counting
  add-ons and crediting kits paid for at the higher price).
  `group_buy_products.bulk_min_kits` / `bulk_price_usd` (both or neither,
  the price below the line's own; set in the Products line form, hidden for
  base44; trigger `group_buy_products_bulk_price` holds the shape and FIXES
  the pair once any order line was priced or any credit given with it).
  The ORDER is the member's order to one address with its add-ons
  (`1790109200`): p2collective.app charges a payment's line the bulk price,
  marked `storefront.order_items.bulk_price`, when the product's kits across
  the order's live parts (this payment's included, half kits half) reach
  the minimum; paid parts never re-price. Kits of the order written above
  the bulk price are owed the difference (`storefront.bulk_credit_owed`, the
  one rule), given as the member's account credit only by
  `storefront.bulk_credit_settle` (42010 then 42080; ledger rows `given` /
  `taken_back` naming the order's first part, the running figure in
  `storefront.bulk_price_credits`): the storefront settles with every
  payment it writes or cancels and spends it on that payment first when the
  member uses credit; kits that drop under the minimum take it back. Deferred
  triggers hold every writer at commit (`storefront.assert_bulk_prices`: a
  line written at the bulk price exactly at the minimum, none left at it
  under, the order's credit settled), so an older storefront build fails
  instead of charging the list price (its two whole-order checks stand aside
  for `storefront.order_kits_remove`, which only takes kits off,
  `1790110700`). Orders that qualified before anything
  new was written are listed on Products (`BulkPriceCredits`,
  `public.bulk_price_credits_due`) and credited by the operator's click
  (`public.credit_bulk_prices`, at the total the list showed, emailed,
  audited `bulk_price_credited`); the storefront's own settles are not
  emailed. Ops' product revenue is what each line was charged
  (`v_product_profit.charged_diff_usd`), and the credit, spent on the buy,
  is the member credit Ops already books. Flag a payment priced without its
  order's other parts, a bulk credit worked out outside the database's
  rule, a line write without a settle, or a reader that prices kits at the
  list price after a bulk price; do not propose re-pricing paid parts.

## Verifying changes

Each child doc's Verification section names its checks: the `src/` type check
and lint (`src/AGENTS.md`), rolled-back SQL probes on `snd-gb-ops` main
(`src/actions/AGENTS.md`, `src/migrations/AGENTS.md`), `bun test ./tests/`
(`tests/AGENTS.md`), `bun server/build.ts` (`server/AGENTS.md`). Data loading
rules (`useLoadAction`'s second argument) are in `src/AGENTS.md`.

Every push needs a Codex adversarial review at HEAD that is clean under the
review bar (Ian 2026-12-06): Codex approved, or every finding still open is
follow-up material. A finding holds the push only if, in normal use or after
one ordinary failure (a retry, a double-click, a lost response), it would
charge, credit or pay a wrong amount or move money twice, show a member's data
to someone else or cross a boundary a settled decision above closes, break a
live rule, lose data that can't be rebuilt, or break the migration, build or
deploy. Emails and alerts, retry windows, crash windows between two commits or
two databases, races between tabs on organizer screens and odd data in
evidence-only features are follow-ups, but only when the finding meets none
of the holding criteria: a retry or crash window that defeats a settled
safeguard (the draft-first Shippo label, a lease, a lock, a send-once ledger)
or moves money breaks a live rule and holds the push. Fix follow-ups if
trivial, else list them under "Follow-ups:" in the commit message. Codex's severity label does not
decide it. From round 3 the focus text states the bar; all open findings
follow-ups after round 3 = clean; a holding finding still turning up after
round 5 = stop and ask Ian. The clean sha goes
in the marker `.codex-review/SND GB` in this repo's parent folder, outside
`.git`. Several sessions work this checkout at once: stage by explicit path
(never `git add -A` or a directory), never amend, and check `git status` for
someone else's work before committing.
