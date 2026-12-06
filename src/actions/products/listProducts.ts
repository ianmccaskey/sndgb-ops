import { action } from '@uibakery/data';

function listProducts() {
  return action('listProducts', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT id, external_id, sku_code, name, mass_label, unit_weight_oz, digital, active,
             -- a COA report (1790102000's SKU rule): its campaign line names
             -- the product it is for (1790109000)
             public.is_coa_sku(sku_code) AS is_coa
      FROM products
      ORDER BY name, sku_code
    `,
  });
}

export default listProducts;
