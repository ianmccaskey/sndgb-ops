import { action } from '@uibakery/data';

/**
 * Writes the result of an on-chain lookup (Moralis/Helius) onto a payment:
 * the observed USD amount, any native-token details, and verified/mismatch.
 * Only PENDING rows are written — a payment rejected (or otherwise resolved)
 * between the lookup starting and finishing must not be overwritten by the
 * stale result. Zero rows returned = the row was no longer pending.
 *
 * Takes the per-order advisory lock (class 42001) shared with write-offs,
 * manual payments, and overrides: a write-off's shortfall cap must never be
 * computed while this verification is landing money on the same order.
 *
 * expected_wallet (required, 1790105800) is the address the lookup netted
 * the transaction against. The row is written only while that is STILL the
 * order's receiving wallet on the payment's network, and expected_ours_digest
 * (the list of our wallets the lookup judged the signers against) is still
 * that list. After the order lock, public.lock_order_receiving_wallet locks
 * what both depend on (the order rows FOR SHARE; app_settings, wallets and
 * campaign_payment_options IN SHARE MODE) and reads them again on a fresh
 * snapshot, so a lookup judged against a wallet the order no longer names,
 * or before a wallet of ours was registered — even one committing while this
 * statement waits — writes nothing, and no such change lands until this one
 * has. The audit row names the wallet and whether it was the order's own or
 * Settings'.
 */
function recordChainVerification() {
  return action('recordChainVerification', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      WITH lck AS MATERIALIZED (
        SELECT p.order_id,
               COALESCE(NULLIF({{params.expected_method}}::text, ''), p.method::text) AS network,
               pg_advisory_xact_lock(42001, p.order_id::int) AS locked
        FROM payments p
        WHERE p.id = {{params.payment_id}}::bigint
      ), wl AS MATERIALIZED (
        -- after the order lock: the wallet the order names NOW, its rows locked
        SELECT lck.network, public.lock_order_receiving_wallet(lck.order_id, lck.network) AS w
        FROM lck
      ), upd AS (
        UPDATE payments p SET
          amount_usd = {{params.amount_usd}}::numeric,
          native_amount = NULLIF({{params.native_amount}}::text, '')::numeric,
          native_symbol = NULLIF({{params.native_symbol}}::text, ''),
          value_at_pay_usd = NULLIF({{params.value_at_pay_usd}}::text, '')::numeric,
          status = {{params.status}}::payment_status,
          verify_source = 'auto',
          verified_at = now(),
          notes = NULLIF({{params.notes}}::text, '')
        FROM lck, wl
        WHERE p.id = {{params.payment_id}}::bigint
          AND p.status = 'pending'
          AND (COALESCE({{params.expected_method}}::text, '') = '' OR p.method = {{params.expected_method}}::text::payment_method)
          -- the wallet was locked and read for THIS network
          AND p.method::text = wl.network
          -- the wallet the lookup netted against is still this order's on
          -- this network; no wallet given = no write
          AND COALESCE({{params.expected_wallet}}::text, '') <> ''
          AND wl.w ->> 'address' = {{params.expected_wallet}}::text
          -- and the list of our wallets its signers were judged against is
          -- still the list (a wallet of ours registered meanwhile = no write)
          AND COALESCE({{params.expected_ours_digest}}::text, '') <> ''
          AND wl.w ->> 'ours_digest' = {{params.expected_ours_digest}}::text
        RETURNING p.id, p.order_id, p.amount_usd, p.status
      ), wo_clear AS (
        -- money (or a real-but-unpriced native tx) just landed: a standing
        -- write-off no longer describes reality — auto-clear it, audited.
        -- Data-modifying CTEs run even when unreferenced by the final query.
        DELETE FROM order_writeoffs w
        USING upd
        WHERE w.order_id = upd.order_id
        RETURNING w.id, w.order_id, w.amount_usd
      ), wo_audit AS (
        INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
        SELECT 'order_writeoffs', wo_clear.id::text, 'writeoff_auto_cleared', {{params.actor}}::text,
               jsonb_build_object('order_id', wo_clear.order_id, 'amount_usd', wo_clear.amount_usd, 'trigger', 'chain_verify')
        FROM wo_clear
        RETURNING row_pk
      )
      INSERT INTO audit_log (table_name, row_pk, action, actor, new_data)
      SELECT 'payments', upd.id::text, 'chain_verify', {{params.actor}}::text,
             jsonb_build_object('order_id', upd.order_id, 'amount_usd', upd.amount_usd, 'status', upd.status,
                                'wallet', wl.w ->> 'address', 'wallet_source', wl.w ->> 'source')
      FROM upd, wl
      RETURNING row_pk AS id
    `,
  });
}

export default recordChainVerification;
