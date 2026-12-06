import { action } from '@uibakery/data';

/**
 * Per catalog product, the description its line carried in the most recent
 * OTHER campaign that gave it one (1790108800). The line form offers it as
 * the starting text of a new line for that product; nothing is written until
 * the operator saves the line.
 */
function listLastLineDescriptions() {
  return action('listLastLineDescriptions', 'SQL', {
    datasourceName: 'SND GB DB',
    query: `
      SELECT DISTINCT ON (gbp.product_id)
             gbp.product_id, gbp.description, gb.name AS group_buy_name
      FROM group_buy_products gbp
      JOIN group_buys gb ON gb.id = gbp.group_buy_id
      WHERE gbp.description IS NOT NULL
        AND gbp.group_buy_id <> {{params.group_buy_id}}::bigint
      ORDER BY gbp.product_id, gbp.group_buy_id DESC
    `,
  });
}

export default listLastLineDescriptions;
