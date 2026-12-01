import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { assert } from '../platform/errors.js';

export type Sale = { source: string; eventKey: string; externalItemCode: string; soldAt: string; quantity: number };

type Review = {
  id: string; source: string; event_key: string; external_item_code: string; sold_at: Date; quantity: number;
  status: 'QUARANTINED' | 'READY_FOR_REVIEW'; issue: string | null; matched_recipe_version_id: string | null;
};

export function createPosReview(pool: pg.Pool) {
  async function write(branchId: string, actorId: string, key: string, requestId: string, action: 'stage' | 'replay', input: Sale | { id: string; recipeVersionId: string }) {
    const client = await pool.connect();
    const replayKey = JSON.stringify(['pos-review', actorId, key]);
    const fingerprint = JSON.stringify([branchId, action, input]);

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [replayKey]);

      const prior = await client.query<{ command: string; response: Review }>(
        'SELECT command,response FROM idempotency_records WHERE idempotency_key=$1 AND actor_id=$2', [replayKey, actorId]
      );

      if (prior.rows[0]) {
        assert(prior.rows[0].command === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho dữ liệu khác', 409);
        await client.query('COMMIT');

        return prior.rows[0].response;
      }

      let row: Review;

      if ('source' in input) {
        const inserted = await client.query<Review>(
          `INSERT INTO pos_sales_review(id,branch_id,source,event_key,external_item_code,sold_at,quantity,status,issue)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'QUARANTINED','UNMAPPED_EXTERNAL_ITEM')
           ON CONFLICT (branch_id,source,event_key) DO NOTHING RETURNING *`,
          [`pos_${randomUUID()}`, branchId, input.source, input.eventKey, input.externalItemCode, input.soldAt, input.quantity]
        );

        const existing = inserted.rows[0] ?? (await client.query<Review>(
          'SELECT * FROM pos_sales_review WHERE branch_id=$1 AND source=$2 AND event_key=$3',
          [branchId, input.source, input.eventKey]
        )).rows[0];

        assert(existing.external_item_code === input.externalItemCode && existing.sold_at.getTime() === Date.parse(input.soldAt) &&
          existing.quantity === input.quantity, 'CONFLICT', 'Mã sự kiện đã có nội dung khác', 409);
        row = existing;
      } else {
        const found = await client.query<Review>('SELECT * FROM pos_sales_review WHERE id=$1 AND branch_id=$2 FOR UPDATE', [input.id, branchId]);
        assert(found.rows[0], 'NOT_FOUND', 'Không tìm thấy sự kiện', 404);

        const recipe = await client.query(
          `SELECT 1 FROM branches b JOIN menu_items mi ON mi.restaurant_id=b.restaurant_id
           JOIN recipe_versions rv ON rv.menu_item_id=mi.id AND rv.station_code=mi.station_code
           WHERE b.id=$1 AND rv.id=$2 AND rv.status='PUBLISHED' AND rv.published_at<=now()
             AND EXISTS (SELECT 1 FROM recipe_lines WHERE recipe_version_id=rv.id)
             AND NOT EXISTS (SELECT 1 FROM recipe_lines WHERE recipe_version_id=rv.id AND (canonical_quantity IS NULL OR canonical_quantity<=0))`,
          [branchId, input.recipeVersionId]
        );

        assert(recipe.rowCount, 'INVALID_MAPPING', 'Chọn recipe đã xuất bản có định lượng chuẩn cùng nhà hàng', 422);

        const checked = await client.query<Review>(
          `UPDATE pos_sales_review SET matched_recipe_version_id=$3,status='READY_FOR_REVIEW',issue=NULL,updated_at=now()
           WHERE id=$1 AND branch_id=$2 RETURNING *`, [input.id, branchId, input.recipeVersionId]
        );

        row = checked.rows[0];
      }

      await client.query(
        `INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id)
         VALUES ($1,$2,$3,'POS_SALE',$4,$5)`, [branchId, actorId, `POS_${action.toUpperCase()}`, row.id, requestId]
      );
      await client.query('INSERT INTO idempotency_records(idempotency_key,actor_id,command,response) VALUES ($1,$2,$3,$4)', [replayKey, actorId, fingerprint, row]);
      await client.query('COMMIT');

      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    write,
    async list(branchId: string) {
      const result = await pool.query<Review>('SELECT * FROM pos_sales_review WHERE branch_id=$1 ORDER BY updated_at DESC,id LIMIT 100', [branchId]);

      return result.rows;
    }
  };
}
