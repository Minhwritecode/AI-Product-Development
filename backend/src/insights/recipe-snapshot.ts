import type pg from 'pg';

export async function snapshotOrderRecipes(client: pg.PoolClient, orderId: string) {
  await client.query(
    `WITH candidates AS (
       SELECT line.id, recipe.id AS version_id
       FROM order_lines line
       JOIN LATERAL (
         SELECT r.id FROM recipe_versions r
         WHERE r.menu_item_id=line.menu_item_id AND r.station_code=line.station_code
           AND r.status='PUBLISHED' AND r.published_at <= now()
         ORDER BY r.version DESC LIMIT 1
       ) recipe ON true
       WHERE line.order_id=$1
         AND EXISTS (SELECT 1 FROM recipe_lines WHERE recipe_version_id=recipe.id)
         AND NOT EXISTS (
           SELECT 1 FROM recipe_lines rl WHERE rl.recipe_version_id=recipe.id
             AND (rl.canonical_quantity IS NULL OR rl.canonical_quantity<=0)
         )
     ), frozen AS (
       UPDATE order_lines line SET recipe_version_id=c.version_id
       FROM candidates c WHERE line.id=c.id RETURNING line.id, line.recipe_version_id
     )
     INSERT INTO order_line_recipe_usage(order_line_id,ingredient_id,unit,quantity_per_item)
     SELECT frozen.id, rl.ingredient_id, i.stock_unit, rl.canonical_quantity FROM frozen
     JOIN recipe_lines rl ON rl.recipe_version_id=frozen.recipe_version_id
     JOIN ingredients i ON i.id=rl.ingredient_id`, [orderId]
  );
}
