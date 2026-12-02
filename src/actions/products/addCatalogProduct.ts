import { action } from '@uibakery/data';

/**
 * "New catalog product" beside a product picker (Campaign Setup → Products,
 * Products → Campaign products): INSERT ONLY. saveProduct is an upsert (the
 * ordering-app sync and the catalog tab rename through it), so a dialog
 * that means "add" must not ride on it: a SKU another operator added a
 * moment ago would be renamed and reactivated for every campaign. Returns
 * no row when the SKU already exists or the weight is malformed; the caller
 * re-reads the catalog and says which.
 */
function addCatalogProduct() {
  return action('addCatalogProduct', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      INSERT INTO products (sku_code, name, mass_label, unit_weight_oz, active)
      SELECT
        TRIM({{params.sku_code}}::text),
        TRIM({{params.name}}::text),
        NULLIF(TRIM({{params.mass_label}}::text), ''),
        NULLIF({{params.unit_weight_oz}}::text, '')::numeric,
        true
      WHERE TRIM({{params.sku_code}}::text) <> ''
        AND TRIM({{params.name}}::text) <> ''
        AND ({{params.unit_weight_oz}}::text = ''
             OR {{params.unit_weight_oz}}::text ~ '^[0-9]+(\.[0-9]{1,2})?$')
      ON CONFLICT (sku_code) DO NOTHING
      RETURNING id
    `,
  });
}

export default addCatalogProduct;
