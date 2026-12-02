import React from 'react';
import { Link } from 'react-router-dom';
import { useLoadAction } from '@uibakery/data';
import listProducts from '@/actions/products/listProducts';
import listVendors from '@/actions/vendors/listVendors';
import listVendorProductProgress from '@/actions/vendors/listVendorProductProgress';
import { rows } from '@/lib/rows';
import { CampaignProductsPanel, type CampaignProduct, type KitProgress, type Product, type Vendor } from '@/app/pages/products/CampaignProductsPanel';

/**
 * Step 2: what the campaign sells. The same table and form as Products →
 * Campaign products (one component), with a vendor or catalog product added
 * in place. Adjustments, the catalog's weights and the ordering-app sync
 * stay on the Products page.
 */
export function ProductsStep({ groupBuyId, campaign, reloadCampaign }: {
  groupBuyId: number;
  campaign: CampaignProduct[];
  reloadCampaign: () => void;
}) {
  const [rawProducts, , , reloadProducts] = useLoadAction(listProducts, [], {});
  const [rawVendors, , , reloadVendors] = useLoadAction(listVendors, [], {});
  const [rawProgress] = useLoadAction(listVendorProductProgress, [], { group_buy_id: groupBuyId });
  return (
    <div className="space-y-3">
      <CampaignProductsPanel
        groupBuyId={groupBuyId}
        products={rows<Product>(rawProducts)}
        vendors={rows<Vendor>(rawVendors)}
        campaign={campaign}
        progress={rows<KitProgress>(rawProgress).filter(p => campaign.some(c => Number(c.group_buy_product_id) === Number(p.group_buy_product_id)))}
        reloadCampaign={reloadCampaign}
        reloadProducts={reloadProducts}
        reloadVendors={reloadVendors}
      />
      <p className="text-xs text-muted-foreground">
        Admin adjustments, kit weights and the product catalog are on <Link to="/products" className="text-cyan-300 hover:underline">Products</Link>.
      </p>
    </div>
  );
}
