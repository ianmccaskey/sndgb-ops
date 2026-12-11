# src/app/pages/storefront — Campaign Setup, COA Reports, Polls

## Purpose

- The campaign side of p2collective.app, set up from Ops: Campaign Setup (route `/storefront`), COA Reports (`/coa-reports`), Polls (`/polls`)
- The folder and route keep the name "storefront"; the nav label is "Campaign Setup"

## Ownership

- `StorefrontPage.tsx`: the Campaign Setup page: step rail (`components/SetupSteps.tsx`), the open step, import status
- `steps/`, one file per step, in order:
  1. `CampaignStep.tsx`: create; name, fees, dates, status (every campaign; a base44 campaign shows only this step); the shipping steps by kits we ship (`group_buys.shipping_tiers`, root `AGENTS.md`), saved with the fees and not shown for a base44 campaign; the faster-shipping prices (`group_buys.ups_second_day_air_usd` / `ups_next_day_air_usd`, blank = not offered, sent as `'off'`), saved the same way and likewise hidden for base44; the two direct-ship sizes, at most one of them set (`group_buys.direct_ship_line_over_kits` "Each product, over kits" and `direct_ship_over_kits` "Whole order, over kits", root `AGENTS.md`, blank = none, sent as `'off'`), saved and hidden the same way, with the lines ticked "Vendor ships direct" listed under them (from the page's `listCampaignProducts`) and a warning when none is
  2. `ProductsStep.tsx`: renders `products/CampaignProductsPanel`, the same panel the Products page uses. A line's "Vendor ships direct" tick (`group_buy_products.vendor_ships_direct`, `1790109700`) is what lets members choose direct ship on it; its freight $ / box is separate and may be 0. A line's Description (`group_buy_products.description`, `1790108800`) is what members read under it on p2collective.app: plain text, per campaign line (a new line starts with that product's text from its latest other campaign until typed in), saved with the line by `upsertCampaignProduct`, hidden for a base44 campaign; the CHECK holds it to 1,000 characters, blank = none, and no rule reads it. A line's bulk price (`bulk_min_kits` / `bulk_price_usd`, `1790110600`, root `AGENTS.md`) is saved the same way, hidden for base44, and fixed by the database once an order used it; with any set, `products/BulkPriceCredits` lists the orders still owed credit for kits paid above it
  3. `StorefrontDetailsStep.tsx`: order-number code, page copy, payment instructions, insurance rate, and "NEAR Intents settles to" (`campaign_settings.near_default_rail`: the network whose lowest-id active USDC option every member's "Bitcoin, ETH or another coin" swap pays into; a saved row with none reads "Not offered", a new row starts on Base; p2collective.app offers the swap only to orders placed on that wallet); under it `CampaignMediaCard.tsx`: the campaign's images (card, banner, one per line)
  4. `PaymentStep.tsx`: payment options, each picking an added wallet and asking for ONE token: USDC or USDT, and PYUSD on Ethereum or Solana (never Base, where no verifier counts it); the token list is the table's CHECK (`1790100800`, `1790108900`), which the action and the picker mirror
  5. `TesterPreviewStep.tsx`: the tester list and tester preview
  6. `ReleaseStep.tsx`: the release checklist and "Publish to members"
- `steps/types.ts` (row types, `STOREFRONT_ORIGIN`, `STOREFRONT_MEDIA_ORIGIN` / `campaignMediaUrl` for the media CDN, rail labels), `steps/visibility.tsx` (who sees the campaign, the visibility controls)
- `CoaReportsPage.tsx` (with `CoaDetailsCard.tsx`: members' COA details for the lab), `PollsPage.tsx`

## Local Contracts

- The root `AGENTS.md` settled decisions bind this folder: "This app sets up CAMPAIGNS", "Campaign Setup is ONE guided page, and it adds no rule", "A campaign can be shown to testers only", "A campaign runs on ONE ordering platform", "Campaign images are uploaded with a one-time ticket", "A COA report states the tested mass and the purity", "Every wallet of ours is a `public.wallets` row". In short:
  - Campaign-side only: store admin belongs in P2 Collective Orders, member shops in P2 Seller Portal
  - Each step saves on its own through the action it always used; done / to do comes from `lib/campaignReadiness.ts`, and the database enforces what matters
  - Who sees a campaign changes only through `setStorefrontCampaignVisibility`; "Publish to members" is offered only from tester preview; "Open for orders" is the status-only `openGroupBuyForOrders`
  - A vendor, catalog product or buy wallet a step needs is added in place through its own page's write (`saveVendor`, `addCatalogProduct`, `addReceivingWallet`)
  - Campaign images: each upload is `createCampaignMediaTicket` then a browser `POST` of the file to `${STOREFRONT_ORIGIN}/api/ops/campaign-media` with the ticket; this app never holds a storage key or a shared secret, and its type / size checks only spare a pointless upload (the storefront and `attach_campaign_media` decide). Removing is `clearCampaignMedia`. Images are optional: `campaignReadiness.ts` does not count them
  - Members' COA details (root `AGENTS.md`, `1790107200`): `CoaDetailsCard.tsx` on COA Reports, storefront campaigns only, lists every live order holding a COA (`listCoaDetails`: one row per order and product) grouped by the product each COA is for (`coa_for_line_id`, the link Products draws COA lines under; an order with COAs for two products shows under each; a COA line with no product picked is its own group), with a product filter (Ian 2026-12-07) that narrows the list and "Download" to that product. It locks / reopens them through `setCoaDetailsLocked` only; "Lock for the lab" locks every product, then downloads the whole sheet read at click time (`lib/coaDetails.ts` `coaLabCsv`, one row per order and product, its COA column carrying the quantity); this app never writes the details themselves

## Work Guidance

## Verification

- `cd src && bun x tsc --noEmit`
- The UI Bakery builder Preview at `/storefront` (live database: every save is real)

## Child DOX Index

- None
