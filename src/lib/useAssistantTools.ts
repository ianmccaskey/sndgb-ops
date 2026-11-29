import { useMemo } from 'react';
import { useMutateAction } from '@uibakery/data';
import readAuditTrail from '@/actions/orders/readAuditTrail';
import listOrderRecon from '@/actions/recon/listOrderRecon';
import getReceivingWallets from '@/actions/payments/getReceivingWallets';
import { useApp } from '@/app/AppContext';
import { lookupTxPayment } from '@/lib/verifyPayment';
import { parseReceivingWallets, WALLETS_UNREAD } from '@/lib/receivingWallet';
import { firstRow } from '@/lib/rows';
import type { AssistantTools, CryptoMethod, ReconRail, ReconStatus } from './assistant';

/**
 * The assistant's READ tools, pinned to one campaign. The load actions are
 * invoked imperatively (the getOrderTxRefs precedent); the campaign id is
 * closed over here, so the model can only ever name an order number or a
 * status — never a campaign. No campaign → no tools.
 * lookup_tx is the Verify button's on-chain lookup (Moralis / Helius with
 * the keys from Settings) minus its write: it reads the chain and returns
 * what it found, nothing more. The wallet it nets against is read at call
 * time (public.order_receiving_wallets, 1790105800): on the order sheet
 * (`orderId`) that order's, exactly what Verify there checks; elsewhere the
 * wallet of the order in this campaign that holds the hash, else the
 * Settings wallet.
 */
export function useAssistantTools(groupBuyId: number | null, orderId: number | null = null): AssistantTools {
  const { settings } = useApp();
  const [doTrail] = useMutateAction(readAuditTrail);
  const [doRecon] = useMutateAction(listOrderRecon);
  const [doWallets] = useMutateAction(getReceivingWallets);
  return useMemo<AssistantTools>(() => {
    if (groupBuyId == null) return {};
    return {
      get_order_timeline: (orderNumber: string) => doTrail({ order_number: orderNumber, group_buy_id: groupBuyId }),
      list_recon: (status: ReconStatus, rail: ReconRail) => doRecon({ group_buy_id: groupBuyId, recon: status, rail }),
      lookup_tx: async (method: CryptoMethod, txHash: string) => {
        const w = firstRow<{ order_number: string | null; holders: number | string; wallets: unknown }>(
          await doWallets({ group_buy_id: groupBuyId, order_id: orderId ?? '', tx_hash: orderId == null ? txHash : '' }),
        );
        if (!w) throw new Error(WALLETS_UNREAD);
        // on the sheet the wallet must be THIS order's — never a silent
        // Settings fallback for an order the campaign read did not find
        if (orderId != null && !w.order_number) throw new Error(WALLETS_UNREAD);
        if (Number(w.holders) > 1) throw new Error('That hash is on more than one order in this campaign, so there is no one wallet to check it against — open the order and ask there.');
        return lookupTxPayment(method, txHash, settings, parseReceivingWallets(w.wallets));
      },
    };
  }, [doTrail, doRecon, doWallets, groupBuyId, orderId, settings]);
}
