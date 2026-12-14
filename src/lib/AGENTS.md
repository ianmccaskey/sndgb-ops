# src/lib — shared logic

## Purpose

- The one implementation of every rule SND GB Ops runs in more than one place (pages, app providers, the server pass, tests), plus provider clients and small helpers

## Ownership

| Module | What it is | Used by |
| - | - | - |
| `orderImport.ts` | THE order import (`runOrderImport`): lease, fenced writes, releases, failures, digests | `ImportRunner`, `autoImport`, `server/pass.ts` |
| `autoImport.ts` | the auto-import pass: what is due, what is held for a person | `AutoImport`, `server/pass.ts` |
| `autoRecon.ts` | the auto-reconcile pass: verify, re-point, rail | `AutoRecon`, `server/pass.ts` |
| `autoAdopt.ts` | the ordering-app shipments pass | `AutoAdopt` |
| `railCorrection.ts` | an order's rail correction, local then upstream | order sheet, `autoRecon` |
| `pushShipment.ts` | every ship-state write to the ordering app, under the order's upstream lease | Fulfillment, Ship dialog, order sheet, `autoAdopt` |
| `payout.ts` | per-party payout math | Financials, Dispersion, dashboard |
| `campaignReadiness.ts` | Campaign Setup's done / to do / needs | Campaign Setup page and steps |
| `shippingTiers.ts` | a campaign's shipping steps as Ops edits and shows them (parse, why a typed list would be refused, the members' line); p2collective.app prices them, never this | Campaign step, assistant |
| `shipSpeed.ts` | the label a member paid for (`storefront.orders.ship_speed`, 1790107100): its name, whether a Shippo rate's service token is that label or faster, and the fastest of several orders sharing one box (1790109100); p2collective.app prices the upgrade, never this | Fulfillment, Ship dialog, order sheet |
| `orderPackages.ts` | Fulfillment's rows: a member's orders to one address grouped by box key under the earliest number on every tab, each product summed across them (on Direct ship, the outstanding direct kits per product and vendor, 1790110800); layout only, the database decides who may share a box or a package (`create_shipment_draft`, `mark_direct_lines_shipped`) | Fulfillment |
| `customerBuy.ts` | everything one customer ordered in a campaign, added up across their orders (`listCustomerBuyOrders`): per product ordered, sent and in which orders; cancelled orders apart; shown only | order sheet (`CustomerBuyCard`) |
| `verifyPayment.ts` · `txNet.ts` · `receivingWallet.ts` · `chains.ts` | on-chain lookup of one hash: what our wallet netted per token, against the wallet the order was told to pay; hash shape → networks; `lookupSwap` reads our swap of a native-coin payment by the same netting | Verify buttons, `autoRecon`, assistant, order sheet's Record our swap |
| `relayedSwap.ts` | a 1inch Fusion swap of our native ETH (1790110100): the order hash read from 1inch's own logs in our send and in the fill, the one proof that the two are one swap of ours; pure, fetched by `verifyPayment.ts` | `verifyPayment` (`lookupSwap`, and `lookupTxPayment` so our own fill is never a buyer's payment) |
| `walletArrivals.ts` | money in a storefront buy's wallets with no hash pasted (1790110000): the scan over the providers' wallet histories, what the database holds for each hash, the netting by `fromTransfers`, the dust floor, the owing-order hints; evidence only, never sent to the assistant | Reconciliation's No hash tab |
| `paymentSwaps.ts` | our swap of a native-coin payment (1790109400, `listOrderPaymentSwaps`) as the order sheet shows it under the payment: the sentence, the wallet, other orders it converted, a shortfall of the coin, what it counts as, and what the operator reads before confirming that (1790110300, `previewPaymentSwap`); the share itself is the database's (`payment_swap_share`), never worked out here | order sheet |
| `walletRows.ts` | our wallets as `public.wallets` rows: grouping, EVM twins, pools | Settings, Financials, Planner, Payment options |
| `parseOrderImport.ts` · `mapB44Order.ts` · `mapStorefrontOrder.ts` | paste / base44 / storefront rows → one `ParsedOrder` shape | Import page, the import, the passes |
| `assistant.ts` · `useAssistantTools.ts` · `useAssistantHttp.ts` | the read-only assistant, its read tools, its transport | `AskAssistant`, order sheet, Import, Ship dialog, Settings |
| `base44.ts` | the ordering app's REST client | import, pushes, passes |
| `moralis.ts` · `helius.ts` · `http.ts` | EVM and Solana providers (one hash, with the ETH its calls moved when none of them failed (`internalEthTransfers`); balances, a wallet's incoming transfers `listEvmInbound` / `listSolInbound`, and what an EVM wallet itself sent to one contract `listEvmSentTo`), fetch with backoff | `verifyPayment`, `walletArrivals`, Financials, Planner |
| `shippo.ts` · `useShippoHttp.ts` | the Shippo client and its backend transport | Fulfillment, Receiving, Settings |
| `labelScan.ts` · `imageCapture.ts` · `photoStash.ts` · `photoCoord.ts` · `niimbotPrint.ts` | label scanning, shipment photos, the Niimbot printer helper page | Receiving, Ship dialog, order sheet |
| `coaDetails.ts` | members' COA details (1790107200) as Ops shows them, grouped and filtered by the product each COA is for, and the lab's sheet (one row per order and product, the quantity in its COA column; what goes on it, never the member) | COA Reports, order sheet |
| `coaLines.ts` | a COA line drawn under the product it is for (1790109000): under the row above, or on its own when that product is not in the list; the line a COA's SKU names (the database's own fill) for the line form's start | campaign line table and form, order sheet |
| `paymentSenders.ts` | where each storefront payment came FROM (1790107900, `getOrderPaymentSenders`), grouped under its Ops payment for the order sheet: the address, whether the member saved it, how many other members share it; evidence on screen, never a gate, never sent to the assistant | order sheet |
| `kitRemoval.ts` | kits taken off a p2collective.app order (1790110700) as the order sheet's form builds and shows them: the request from the typed fields, what a removal took off as a sentence; the database decides what comes off and back | order sheet (`StorefrontKitRemoval`) |
| `memberWallets.ts` | a member's saved pay-from wallets (1790107500) as the order sheet shows them, and whether a verified hash's payers include one: evidence on screen, never a gate, never sent to the assistant | order sheet |
| `rows.ts` · `dbText.ts` · `fmt.ts` · `csv.ts` · `explorer.ts` · `trackingUrl.ts` · `useStable.ts` · `userDefaults.ts` · `utils.ts` | result normalizing, `'#'`-guard stripping, formatting, CSV parsing and writing (`toCsv` / `csvCell`, formula-guarded; `CsvText` cells a spreadsheet shows as typed), explorer and tracking links, stable values, per-admin ship-from default, `cn` | across the app |

## Local Contracts

- One implementation per rule: callers import the module, never re-derive its rule inline (a second import, payout formula, readiness rule or chain-netting reader is a finding in review)
- The server path imports no React and no `@uibakery/data`: `orderImport`, `autoImport`, `autoRecon` and everything they import are bundled into the Neon Function and run under `bun test`. They reach the database only through injected action functions (`ImportEnv`, `ImportHooks`, `AutoReconDeps`). React hooks live in `use*.ts` files, which stay off that path
- `campaignReadiness.ts` reads what the database holds and gates no write
- A chain lookup is given the order's receiving wallets (`order_receiving_wallets`, parsed by `receivingWallet.ts`); a missing wallet is refused, never replaced by the Settings wallet on the client
- Moralis and Helius are called from the browser with keys from Settings; Shippo and Anthropic only through UI Bakery's backend datasources (`useShippoHttp.ts`, `useAssistantHttp.ts`)

## Work Guidance

## Verification

- `cd src && bun x tsc --noEmit`
- `bun test ./tests/` from the repo root covers `orderImport`, `autoImport`, `autoRecon`, `verifyPayment`, `receivingWallet`, `txNet`, `walletRows`, `shippingTiers`, `shipSpeed`, `orderPackages`, `customerBuy`, `coaDetails`, `coaLines`, `memberWallets`, `paymentSenders`, `paymentSwaps` (with `lookupSwap`, `swapFromTransfers` and `relayedSwap`), `walletArrivals` (with the two wallet-history readers), `kitRemoval`, `csv`'s writer and `moralis`'s internal ETH reader
- `bun server/build.ts` when a module on the server path changed

## Child DOX Index

- None
