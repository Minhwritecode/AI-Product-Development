import type pg from 'pg';
import type { StockDay } from './types.js';

type Executor = Pick<pg.Pool, 'query'>;

export async function stockDay(executor: Executor, branchId: string, date?: string) {
  const result = await executor.query<StockDay>(`
    SELECT COALESCE($2::date, (now() AT TIME ZONE b.timezone)::date)::text AS business_date,
      (now() AT TIME ZONE b.timezone)::date::text AS local_date, b.timezone,
      COALESCE(p.locked, false) AS locked
    FROM branches b
    LEFT JOIN inventory_periods p ON p.branch_id = b.id
      AND p.business_date = COALESCE($2::date, (now() AT TIME ZONE b.timezone)::date)
    WHERE b.id=$1 AND b.status='ACTIVE'`, [branchId, date]);

  return result.rows[0];
}

// The start boundary is the physical opening count. Earlier transactions are already in that count.
const measurements = `
  SELECT
    CASE WHEN sales.served > 0 AND sales.incomplete = 0 AND NOT COALESCE(usage.mixed, false)
      THEN COALESCE(usage.total, 0) END AS served_usage,
    CASE WHEN NOT COALESCE(moves.mixed, false) THEN COALESCE(moves.total, 0) END AS movement_delta,
    CASE WHEN NOT COALESCE(waste.mixed, false) THEN COALESCE(waste.total, 0) END AS recorded_waste
  FROM (
    SELECT count(*) AS served, count(*) FILTER (WHERE line.recipe_version_id IS NULL) AS incomplete
    FROM ticket_snapshots t
    JOIN order_lines line ON line.order_id = t.order_id AND line.station_code = t.station_code
    WHERE t.branch_id = $1 AND t.status = 'SERVED' AND t.served_at >= d.opened_at
      AND t.served_at < date_end.value
  ) sales
  CROSS JOIN LATERAL (
    SELECT sum(u.quantity_per_item * line.quantity) AS total, bool_or(u.unit <> d.unit) AS mixed
    FROM ticket_snapshots t
    JOIN order_lines line ON line.order_id = t.order_id AND line.station_code = t.station_code
    JOIN order_line_recipe_usage u ON u.order_line_id = line.id AND u.ingredient_id = d.ingredient_id
    WHERE t.branch_id = $1 AND t.status = 'SERVED' AND t.served_at >= d.opened_at
      AND t.served_at < date_end.value
  ) usage
  CROSS JOIN LATERAL (
    SELECT sum(l.quantity_delta) AS total, bool_or(l.unit <> d.unit OR balance.reconciliation_required) AS mixed
    FROM stock_locations location
    JOIN inventory_ledger l ON l.location_id = location.id AND l.ingredient_id = d.ingredient_id
    LEFT JOIN stock_balances balance ON balance.location_id = location.id AND balance.ingredient_id = l.ingredient_id
    WHERE location.branch_id = $1 AND location.kind = 'BRANCH'
      AND l.created_at >= d.opened_at AND l.created_at < date_end.value
      AND l.source_type <> 'WASTAGE'
  ) moves
  CROSS JOIN LATERAL (
    SELECT sum(w.quantity) AS total, bool_or(w.unit <> d.unit) AS mixed
    FROM wastage_records w
    WHERE w.branch_id = $1 AND w.business_date = $2 AND w.ingredient_id = d.ingredient_id
      AND w.status IN ('SUBMITTED','APPROVED','LOCKED') AND w.created_at >= d.opened_at
      AND w.created_at < date_end.value
  ) waste`;

const forecast = `
  SELECT round(avg(history.quantity), 6) AS demand, count(*)::int AS days
  FROM (
    SELECT previous.business_date, previous.served_usage AS quantity
    FROM stock_day_lines previous
    WHERE previous.branch_id=$1 AND previous.ingredient_id=i.id AND previous.unit=i.stock_unit
      AND previous.business_date BETWEEN $2::date - 14 AND $2::date - 1 AND previous.served_usage IS NOT NULL
    UNION ALL
    SELECT count.business_date, line.theoretical_sold_quantity
    FROM daily_counts count JOIN daily_count_lines line ON line.daily_count_id=count.id
    WHERE count.branch_id=$1 AND line.ingredient_id=i.id AND line.unit=i.stock_unit
      AND count.business_date BETWEEN $2::date - 14 AND $2::date - 1
      AND count.status IN ('APPROVED','LOCKED') AND line.theoretical_sold_status='AVAILABLE'
      AND NOT EXISTS (
        SELECT 1 FROM stock_day_lines previous
        WHERE previous.branch_id = count.branch_id AND previous.business_date = count.business_date
          AND previous.ingredient_id = line.ingredient_id AND previous.served_usage IS NOT NULL
      )
  ) history`;

const threshold = `
  SELECT COALESCE((
    SELECT CASE WHEN NOT COALESCE(bool_or(point.unit <> i.stock_unit), false) THEN sum(point.reorder_point) END
    FROM stock_reorder_points point JOIN stock_locations location ON location.id = point.location_id
    WHERE location.branch_id = $1 AND location.kind = 'BRANCH' AND location.status = 'ACTIVE'
      AND point.ingredient_id = i.id
  ), (
    SELECT previous.reorder_point FROM stock_day_lines previous
    WHERE previous.branch_id=$1 AND previous.ingredient_id=i.id AND previous.business_date < $2
      AND previous.unit=i.stock_unit AND previous.reorder_point IS NOT NULL
    ORDER BY previous.business_date DESC LIMIT 1
  )) AS value`;

export async function readStockDay(executor: Executor, branchId: string, day: StockDay, ingredientId?: string) {
  return executor.query<StockDayRow>(`
    SELECT i.id AS "ingredientId", i.name AS ingredient, COALESCE(d.unit, i.stock_unit) AS unit,
      d.opening_quantity::text AS opening, d.opened_at AS "openedAt",
      CASE WHEN d.opened_at IS NULL THEN f.demand ELSE d.expected_demand END::text AS "expectedDemand",
      CASE WHEN d.opened_at IS NULL THEN f.days ELSE d.forecast_sample_days END AS "forecastDays",
      CASE WHEN d.opened_at IS NULL THEN threshold.value ELSE d.reorder_point END::text AS "reorderPoint",
      d.closing_quantity::text AS closing, d.closed_at AS "closedAt",
      CASE WHEN d.closed_at IS NULL THEN m.served_usage ELSE d.served_usage END::text AS "servedUsage",
      CASE WHEN d.closed_at IS NULL THEN m.movement_delta ELSE d.movement_delta END::text AS movement,
      CASE WHEN d.closed_at IS NULL THEN m.recorded_waste ELSE d.recorded_waste END::text AS "recordedWaste",
      CASE WHEN d.closed_at IS NULL THEN (d.opening_quantity + m.movement_delta - m.served_usage - m.recorded_waste)
        ELSE (d.opening_quantity + d.movement_delta - d.served_usage - d.recorded_waste) END::text AS remaining,
      (d.opening_quantity + d.movement_delta - d.served_usage - d.recorded_waste - d.closing_quantity)::text AS unexplained,
      CASE WHEN m.served_usage > d.expected_demand THEN 'ABOVE_FORECAST'
        WHEN d.opening_quantity + m.movement_delta - m.served_usage - m.recorded_waste <= COALESCE(d.reorder_point, 0)
          THEN 'AT_OR_BELOW_REORDER' END AS risk,
      CASE WHEN d.opening_quantity IS NOT NULL AND d.expected_demand IS NOT NULL
        THEN greatest(d.expected_demand - d.opening_quantity, COALESCE(d.reorder_point - d.opening_quantity, 0), 0)
        WHEN d.opening_quantity IS NOT NULL AND d.reorder_point IS NOT NULL
        THEN greatest(d.reorder_point - d.opening_quantity, 0)
      END::text AS "suggestedQuantity"
    FROM branches b
    JOIN ingredients i ON i.restaurant_id=b.restaurant_id
    LEFT JOIN stock_day_lines d ON d.branch_id=b.id AND d.business_date=$2 AND d.ingredient_id=i.id
    CROSS JOIN LATERAL (SELECT LEAST(clock_timestamp(), (($2::date+1)::timestamp AT TIME ZONE $3)) AS value) date_end
    LEFT JOIN LATERAL (${forecast}) f ON d.opened_at IS NULL
    LEFT JOIN LATERAL (${threshold}) threshold ON d.opened_at IS NULL
    LEFT JOIN LATERAL (${measurements}) m ON d.opened_at IS NOT NULL AND d.closed_at IS NULL
    WHERE b.id=$1 AND ($4::text IS NULL OR i.id=$4)
      AND (i.status='ACTIVE' OR d.opened_at IS NOT NULL)
    ORDER BY i.name,i.id`, [branchId, day.business_date, day.timezone, ingredientId]);
}

export type StockDayRow = {
  ingredientId: string; ingredient: string; unit: string; opening: string | null;
  openedAt: Date | null; expectedDemand: string | null; forecastDays: number;
  reorderPoint: string | null; closing: string | null; closedAt: Date | null;
  servedUsage: string | null; movement: string | null; recordedWaste: string | null;
  remaining: string | null; unexplained: string | null; suggestedQuantity: string | null;
  risk: 'ABOVE_FORECAST' | 'AT_OR_BELOW_REORDER' | null;
};
