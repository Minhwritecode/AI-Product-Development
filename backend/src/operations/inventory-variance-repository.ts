import type pg from 'pg';
import { assert, assertPermission } from '../platform/errors.js';
import type { Actor } from '../platform/types.js';
import { stockDay } from '../stock-day/queries.js';
import { inventoryVarianceSources } from './inventory-variance-sources.js';

type CountStatus = 'MISMATCH' | 'MATCHED' | 'UNIT_REVIEW' | 'INCOMPLETE_THEORY' | 'INCOMPLETE_MOVEMENTS';

type CountRow = {
  ingredientId: string; ingredient: string; unit: string; status: CountStatus; missingTheory: boolean;
  source: 'STOCK_DAY' | 'DAILY_COUNT'; sourceId: string; sourceStatus: string;
  opening: string; movement: string | null; usage: string | null; waste: string | null;
  closing: string; variance: string | null; openedAt: Date | null; closedAt: Date | null;
};

// A closed stock-day snapshot takes precedence over a legacy count for the same ingredient and day.
async function measuredCounts(executor: Pick<pg.Pool, 'query'>, branchId: string, day: string, ingredientId?: string) {
  const result = await executor.query<CountRow>(`
    WITH closed AS (
      SELECT * FROM stock_day_lines
      WHERE branch_id = $1 AND business_date = $2::date AND closed_at IS NOT NULL
        AND ($3::text IS NULL OR ingredient_id = $3)
    ), measurements AS (
      SELECT ingredient_id, unit, 'STOCK_DAY' AS source,
        concat('stock-day:', business_date, ':', ingredient_id) AS source_id, 'CLOSED' AS source_status,
        opening_quantity AS opening, movement_delta AS movement, served_usage AS usage, recorded_waste AS waste,
        closing_quantity AS closing, opening_quantity + movement_delta - served_usage - recorded_waste - closing_quantity AS variance,
        opened_at, closed_at
      FROM closed
      UNION ALL
      SELECT l.ingredient_id, l.unit, 'DAILY_COUNT', dc.id, dc.status,
        l.opening_quantity, l.received_quantity,
        CASE WHEN l.theoretical_sold_status = 'AVAILABLE' THEN l.theoretical_sold_quantity END, NULL::numeric,
        l.closing_quantity,
        CASE WHEN l.theoretical_sold_status = 'AVAILABLE'
          THEN l.opening_quantity + l.received_quantity - l.theoretical_sold_quantity - l.closing_quantity END,
        NULL::timestamptz, NULL::timestamptz
      FROM daily_counts dc JOIN daily_count_lines l ON l.daily_count_id = dc.id
      WHERE dc.branch_id = $1 AND dc.business_date = $2::date AND dc.status IN ('SUBMITTED','APPROVED','LOCKED')
        AND ($3::text IS NULL OR l.ingredient_id = $3)
        AND NOT EXISTS (SELECT 1 FROM closed WHERE closed.ingredient_id = l.ingredient_id)
    )
    SELECT m.ingredient_id AS "ingredientId", i.name AS ingredient, m.unit, m.source,
      m.source_id AS "sourceId", m.source_status AS "sourceStatus", m.usage IS NULL AS "missingTheory",
      m.opening::text, m.movement::text, m.usage::text, m.waste::text, m.closing::text,
      CASE WHEN m.unit = i.stock_unit THEN m.variance::text END AS variance,
      m.opened_at AS "openedAt", m.closed_at AS "closedAt",
      CASE WHEN m.unit <> i.stock_unit THEN 'UNIT_REVIEW'
        WHEN m.usage IS NULL THEN 'INCOMPLETE_THEORY' WHEN m.variance IS NULL THEN 'INCOMPLETE_MOVEMENTS'
        WHEN m.variance = 0 THEN 'MATCHED' ELSE 'MISMATCH' END AS status
    FROM measurements m JOIN ingredients i ON i.id = m.ingredient_id
    ORDER BY (m.variance = 0 AND m.unit = i.stock_unit) IS TRUE, i.name, i.id`, [branchId, day, ingredientId]);

  return result.rows;
}

async function reportDay(executor: Pick<pg.Pool, 'query'>, branchId: string, date?: string) {
  const day = await stockDay(executor, branchId, date);

  assert(day, 'NOT_FOUND', 'Không tìm thấy chi nhánh.', 404);

  return { branchId, day: day.business_date, localDay: day.local_date, timezone: day.timezone };
}

export function createInventoryVarianceRepository(pool: pg.Pool) {
  return {
    async report(actor: Actor, branchId: string, date?: string) {
      assertPermission(actor, 'dashboard:read', branchId);

      const scope = await reportDay(pool, branchId, date);
      const items = await measuredCounts(pool, branchId, scope.day);

      return { ...scope, asOf: new Date().toISOString(), items };
    },
    async detail(actor: Actor, branchId: string, ingredientId: string, input: { day?: string; locationId?: string; page: number }) {
      assertPermission(actor, 'dashboard:read', branchId);

      const client = await pool.connect();

      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const scope = await reportDay(client, branchId, input.day);
        const locationId = input.locationId ?? null;

        const { rows: [subject] } = await client.query<{ ingredient: string; location: string | null; start: Date; end: Date; asOf: Date }>(`
          SELECT i.name AS ingredient, sl.label AS location, transaction_timestamp() AS "asOf",
            $3::date::timestamp AT TIME ZONE $4 AS start,
            ($3::date + 1)::timestamp AT TIME ZONE $4 AS end
          FROM branches b JOIN ingredients i ON i.restaurant_id = b.restaurant_id
          LEFT JOIN stock_locations sl ON sl.id = $5 AND sl.branch_id = b.id AND sl.kind = 'BRANCH'
          WHERE b.id = $1 AND i.id = $2 AND ($5::text IS NULL OR EXISTS (
            SELECT 1 FROM stock_balances sb WHERE sb.location_id = sl.id AND sb.ingredient_id = i.id
          ))`, [branchId, ingredientId, scope.day, scope.timezone, locationId]);

        assert(subject, 'NOT_FOUND', 'Không tìm thấy nguyên liệu trong phạm vi báo cáo.', 404);

        const [count] = locationId ? [] : await measuredCounts(client, branchId, scope.day, ingredientId);
        const from = count?.openedAt ?? subject.start;
        const to = count?.closedAt ?? subject.end;

        const sources = await inventoryVarianceSources(client, { ...scope, ingredientId, from, to, locationId, page: input.page });
        await client.query('COMMIT');

        return { ...scope, ingredientId, ingredient: subject.ingredient, location: subject.location,
          asOf: subject.asOf, from, to, count: count ?? null, ...sources };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
