# src/app — shell, providers, pages

## Purpose

- The SND GB Ops screens: routing, navigation, the selected campaign, the app-level passes, and one folder per page

## Ownership

- `app.tsx`: the router and the provider stack, outermost first: `AppProvider` → `AutoReconProvider` → `AutoAdoptProvider` → `ImportRunnerProvider` → `AutoImportProvider` → `AppLayout`
- `AppContext.tsx`: signed-in user, campaign list, the selected campaign (localStorage `sndgb.selectedGroupBuyId`), the `app_settings` map, `platformOf` (storefront / base44 / not set up)
- `layout/AppLayout.tsx`: sidebar and phone navigation labels
- `ImportRunner.tsx`: the only entry to THE import (`startImport` for the Import button, `runQuiet` for the pass)
- `AutoImport.tsx`, `AutoRecon.tsx`, `AutoAdopt.tsx`: run the `lib/` passes on their triggers and hold their state for the cards in `components/`
- `pages/`, one folder per page:

| Route | Nav label | Files | Bound by (root `AGENTS.md` settled decisions) |
| - | - | - | - |
| `/` | Dashboard | `HomePage.tsx`, `DashboardCharts.tsx` | group stock funded equally (`lib/payout.ts`) |
| `/orders` | Orders | `orders/OrdersPage`, `OrderDetailSheet`, `CustomerBuyCard` (everything the customer ordered in the buy), `AddOrderDialog` (manual orders), `MemberOrderDialog` + `StorefrontPlacedNote` + `storefrontOrderTicket` (orders placed on p2collective.app for a customer), `StorefrontShipToEditor` (a p2collective.app order's ship-to, corrected before any box, every payment of it together; members change it themselves too), `StorefrontDirectShip` (a p2collective.app order's direct ship, switched for every payment of it, 1790109800), `StorefrontKitRemoval` (kits taken off a p2collective.app order, on the storefront too, the money back as a refund or account credit; "Add kits for the member" opens `MemberOrderDialog` filled for an add-on, 1790110700) | assistant proposes / operator applies; a storefront order's ship-to corrected before any box, never re-priced; manual orders (`README.md`); Ops places a storefront order for the customer, never writes it; per-order receiving wallet; members' COA details, saved pay-from wallets and where each payment came from (their own loads, never in `getOrder`); direct ship by the line's "Vendor ships direct" tick (`MemberOrderDialog`: on a whole-order campaign direct on every ticked line of a vendor over the size, or none; per line only over the product size when the buy sets one); a COA item under its product; our swap of a native-coin payment, counted as that payment once the operator confirms the figure; a p2collective.app order's lines change only through Take kits off and Add kits, never Edit qty / Remove / Add item |
| `/import` | Import | `orders/ImportPage` | storefront is another upstream; one hash per order; auto-import |
| `/recon` | Reconciliation | `recon/ReconPage`, `WalletArrivals` (the No hash tab: money in a storefront buy's wallets that no payment, claim or swap holds) | auto-reconcile; per-order receiving wallet; money with no hash is listed, never matched |
| `/fulfillment` | Fulfillment | `fulfillment/FulfillmentPage`, `ShippingModal` (the Ship dialog) | paid order ships with a pending hash; cancel shipment + upstream lease; label return address; shipments pass; expedited shipping is flagged; one box may carry several paid orders of one member to one address, and every tab lists those orders as one row under the earliest (`lib/orderPackages.ts`), the Direct ship tab as one vendor package (1790110800); the draft checks the recipient's name it was quoted for (a member can change it until a box exists) |
| `/receiving` | Receiving | `receiving/` (dashboard, import, inventory, transfers, history, addresses tabs) | label return address |
| `/vendors` | Vendors | `vendors/VendorsPage` | vendor payment batches; Other items; kit line price; in-house vendors |
| `/financials` | Financials | `financials/FinancialsPage`, `DispersionTab` | group stock payout; wallets |
| `/planner` | Planner | `planner/PlannerPage` | wallets pool; in-house vendors |
| `/products` | Products | `products/ProductsPage`, `CampaignProductsPanel`, `BulkPriceCredits` (orders owed bulk price credit, credited by one click), `OrderingAppSync` | COA products are digital; a COA line under its product (the line form's "COA for"); campaign lines (panel shared with Campaign Setup); a line's bulk price, reached by the whole order |
| `/storefront` | Campaign Setup | `storefront/` → `pages/storefront/AGENTS.md` | campaigns only; one guided page; tester preview; campaign images by one-time ticket |
| `/coa-reports` | COA Reports | `storefront/CoaReportsPage`, `CoaDetailsCard` | COA report mass, purity, endotoxin, blends; members' COA details locked for the lab |
| `/polls` | Polls | `storefront/PollsPage` | |
| `/settings` | Settings | `settings/SettingsPage` | every wallet is a `wallets` row; campaign create / status live in Campaign Setup, not here |

## Local Contracts

- Pages start imports and passes only through the providers above, never by calling `lib/` pass steps themselves
- A new page is a route in `app.tsx`, an entry in `layout/AppLayout.tsx` and a folder under `pages/`; store admin pages do not belong in this app (root `AGENTS.md`)
- Data loading follows `src/AGENTS.md`

## Work Guidance

## Verification

- `cd src && bun x tsc --noEmit`
- Screens: the UI Bakery builder Preview (live database, so every write is real)

## Child DOX Index

- `pages/storefront/AGENTS.md`: Campaign Setup and its six steps, COA Reports, Polls
