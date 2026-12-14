# tests — bun unit tests

## Purpose

- Pin the rules of the import, the passes, wallet handling and the server without a database or a network
- They sit outside `src/` so UI Bakery never compiles them

## Ownership

| File | Pins |
| - | - |
| `order-import.test.ts` | `lib/orderImport.ts`: the order of writes and what is never written |
| `auto-import.test.ts` | `lib/autoImport.ts`: what the pass hands the import and what it holds for a person |
| `order-receiving-wallet.test.ts` | `lib/receivingWallet.ts`, `lib/verifyPayment.ts`, `lib/autoRecon.ts`: checks against the wallet the order was told to pay |
| `wallet-rows.test.ts` | `lib/walletRows.ts`: grouping, EVM twins, pools |
| `shipping-tiers.test.ts` | `lib/shippingTiers.ts`: reading the stored steps, sorting and refusing a typed list, what members are told |
| `ship-speed.test.ts` | `lib/shipSpeed.ts`: reading the paid-for speed, which UPS rates meet it, and the fastest of a shared box's orders |
| `order-packages.test.ts` | `lib/orderPackages.ts`: a member's orders to one address as one Fulfillment row led by the earliest number, orders with no box key apart, the queue's order kept, split kits summed exactly, each vendor named when several ship, a row's products summed on the tabs we pack |
| `customer-buy.test.ts` | `lib/customerBuy.ts`: a customer's orders added up per product, cancelled ones apart, what was sent, digital lines, half kits and cents |
| `coa-details.test.ts` | `lib/coaDetails.ts`, `lib/csv.ts` writer: grouping by product (an order under each of its products), the product filter, counts by order, the lab's sheet carries no member identity, formula-guarded cells, every name a text cell a spreadsheet shows as typed, website links |
| `coa-lines.test.ts` | `lib/coaLines.ts`: a COA drawn under its product only right below it or a sibling COA, on its own otherwise; the line a COA's SKU names |
| `payment-senders.test.ts` | `lib/paymentSenders.ts`: the order sheet's "paid from" rows grouped under each Ops payment |
| `member-wallets.test.ts` | `lib/memberWallets.ts`, `payersOf` in `lib/verifyPayment.ts`: who paid into the receiving wallet, and what the order sheet says about the member's saved wallet |
| `payment-swaps.test.ts` | `swapFromTransfers`, `lookupSwap` and `lookupTxPayment` in `lib/verifyPayment.ts`, `lib/relayedSwap.ts`, `lib/paymentSwaps.ts`: what counts as our swap into a stablecoin, a 1inch swap proved by its order hash from either transaction (and never counted as a payment, nor a customer's payment taken for one), a swap older than the payment refused, and what the order sheet says about it and asks to confirm |
| `internal-eth.test.ts` | `internalEthTransfers` in `lib/moralis.ts`, with `lookupTxPayment` / `lookupSwap`: ETH a contract sent inside a transaction (a Coinbase batch withdrawal) read as the customer's; the transaction's own call never counted twice; only plain value CALLs; nothing internal counted when any call failed, two value calls are identical or the list is malformed, and Verify saying why; uncounted ETH to the wallet or from another wallet of ours put to a person, and our swap with such ETH refused (the 1inch path in `payment-swaps.test.ts`); a Moralis that refuses the parameter read as before; a router's ETH refund not counted as spent |
| `wallet-arrivals.test.ts` | `lib/walletArrivals.ts`, `listSolInbound` / `listEvmInbound`: what the no-hash scan lists, hides as held, ours or dust, reads side by side and goes on from its cache; the order hints; the two wallet-history readers over a faked fetch |
| `kit-removal.test.ts` | `lib/kitRemoval.ts`: the request the Take kits off form sends (half steps, never more than the line has, nothing beside a refused field) and the sentence of what came off |
| `server-auto-import.test.ts` | `server/`: SQL compiled as UI Bakery binds it, the passes wired as the browser wires them, the trigger-only handler |

## Local Contracts

- Tests import `src/lib` and `server/` and drive them through fake actions (and a faked `fetch` for chain lookups); none opens a database connection or reaches a real provider

## Work Guidance

## Verification

- `bun test ./tests/` from the repo root (a bare `tests` filter also runs the separate Discord bot's `Discord/tests`); `bun install --cwd server` first, or `server-auto-import.test.ts` fails on the missing `pg` package

## Child DOX Index

- None
