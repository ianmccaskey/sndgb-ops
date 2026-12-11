import { action } from '@uibakery/data';

/**
 * Records (or replaces) our swap of a member's native-coin payment into a
 * stablecoin on that payment (1790109400, public.record_payment_swap), read
 * on-chain by lib/verifyPayment.ts lookupSwap. `count_usd` is what the
 * operator confirmed it counts as (previewPaymentSwap showed it): the
 * payment becomes verified at its own stablecoins plus that share
 * (1790110300), and the function refuses if the share has moved since. Blank
 * records the swap shown only, and an override says what the order received.
 *
 * The function takes the order's 42001 lock, re-proves that expected_wallet
 * (the wallet the lookup read) is still the order's receiving wallet on the
 * payment's network, refuses a hash that stands as a payment on any order or
 * is the payment's own, and audits `payment_swap_recorded`. `received` is the
 * lookup's stablecoins as JSON text ([{token, amount}]); `native_spent` is
 * blank when the chain showed none. `sent_tx_hash` is a relayed (1inch
 * Fusion) swap's other half, our own transaction that sent the ETH
 * (1790110100); blank for a swap made in one, and held to the same refusals.
 * Every refusal RAISEs a plain sentence.
 */
function recordPaymentSwap() {
  return action('recordPaymentSwap', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT r.payment_id, r.received_usd, r.also_orders
      FROM public.record_payment_swap(
        {{params.payment_id}}::bigint,
        {{params.tx_hash}}::text,
        {{params.expected_wallet}}::text,
        NULLIF({{params.native_spent}}::text, '')::numeric,
        {{params.received}}::text::jsonb,
        {{params.actor}}::text,
        NULLIF({{params.sent_tx_hash}}::text, ''),
        NULLIF({{params.count_usd}}::text, '')::numeric
      ) r
    `,
  });
}

export default recordPaymentSwap;
