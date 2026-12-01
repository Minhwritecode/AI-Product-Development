import type pg from 'pg';

export async function getOperationalReport(pool: pg.Pool, branchId: string, day?: string, shiftId?: string) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

    const scope = await client.query<{ timezone: string; day: string; as_of: Date }>(
      `SELECT timezone, COALESCE($2::date,(now() AT TIME ZONE timezone)::date)::text AS day, now() AS as_of
       FROM branches WHERE id=$1`, [branchId, day ?? null]
    );

    const branch = scope.rows[0];

    if (!branch) {
      await client.query('ROLLBACK');

      return null;
    }

    const params = [branchId, branch.day, branch.timezone, shiftId ?? null];

    const window = `WITH scope AS (
      SELECT ($2::date::timestamp AT TIME ZONE $3) AS starts,
             (($2::date+1)::timestamp AT TIME ZONE $3) AS ends,
             $4::text AS shift
    )`;

    const service = await client.query<{
      occupied: number; tables: number; visits: number; turnover_minutes: number | null; reservations: number;
      no_shows: number; queue_entries: number; queue_left: number; tickets: number; delayed: number;
      average_ready_minutes: number | null; average_served_minutes: number | null;
    }>(
      `${window}
      SELECT
       (SELECT count(*)::int FROM service_sessions WHERE branch_id=$1 AND status='ACTIVE') AS occupied,
       (SELECT count(*)::int FROM restaurant_tables t JOIN areas a ON a.id=t.area_id
        WHERE a.branch_id=$1 AND t.status NOT IN ('INACTIVE','BLOCKED','MAINTENANCE')) AS tables,
       (SELECT count(*)::int FROM service_sessions WHERE branch_id=$1 AND opened_at>=starts AND opened_at<ends) AS visits,
       (SELECT round(avg(EXTRACT(epoch FROM closed_at-opened_at)/60),1)::float FROM service_sessions
        WHERE branch_id=$1 AND closed_at>=starts AND closed_at<ends) AS turnover_minutes,
       (SELECT count(*)::int FROM reservations WHERE branch_id=$1 AND reserved_for>=starts AND reserved_for<ends) AS reservations,
       (SELECT count(*)::int FROM reservations WHERE branch_id=$1 AND status='NO_SHOW' AND reserved_for>=starts AND reserved_for<ends) AS no_shows,
       (SELECT count(*)::int FROM queue_entries WHERE branch_id=$1 AND created_at>=starts AND created_at<ends) AS queue_entries,
       (SELECT count(*)::int FROM queue_entries WHERE branch_id=$1 AND status IN ('LEFT','EXPIRED') AND created_at>=starts AND created_at<ends) AS queue_left,
       (SELECT count(*)::int FROM ticket_snapshots WHERE branch_id=$1 AND created_at>=starts AND created_at<ends) AS tickets,
       (SELECT count(*)::int FROM ticket_snapshots WHERE branch_id=$1 AND created_at>=starts AND created_at<ends AND delayed_at IS NOT NULL) AS delayed,
       (SELECT round(avg(EXTRACT(epoch FROM ready_at-created_at)/60),1)::float FROM ticket_snapshots
        WHERE branch_id=$1 AND created_at>=starts AND created_at<ends) AS average_ready_minutes,
       (SELECT round(avg(EXTRACT(epoch FROM served_at-created_at)/60),1)::float FROM ticket_snapshots
        WHERE branch_id=$1 AND created_at>=starts AND created_at<ends) AS average_served_minutes
      FROM scope`, params
    );

    const stations = await client.query<{ station: string; tickets: number; delayed: number; readyMinutes: number | null }>(
      `${window}
       SELECT station_code AS station,count(*)::int AS tickets,count(*) FILTER (WHERE delayed_at IS NOT NULL)::int AS delayed,
        round(avg(EXTRACT(epoch FROM ready_at-created_at)/60),1)::float AS "readyMinutes"
       FROM ticket_snapshots,scope WHERE branch_id=$1 AND created_at>=starts AND created_at<ends
       GROUP BY station_code ORDER BY station_code`, params
    );

    const operations = await client.query<{ overdueTasks: number; failedNotifications: number }>(
      `SELECT
        (SELECT count(*)::int FROM operational_tasks WHERE branch_id=$1 AND due_at<now()
          AND status NOT IN ('RESOLVED','CANCELLED')) AS "overdueTasks",
        (SELECT count(*)::int FROM notification_events WHERE branch_id=$1 AND status='FAILED') AS "failedNotifications"`, [branchId]
    );

    const money = await client.query<{ method: string; collected: string; refunded: string }>(
      `SELECT method, sum(collected)::text AS collected, sum(refunded)::text AS refunded FROM (
        SELECT method,amount AS collected,0 AS refunded FROM payments
        WHERE branch_id=$1 AND business_date=$2 AND ($3::text IS NULL OR shift_id=$3) AND status='SUCCEEDED'
        UNION ALL SELECT p.method,0,r.amount FROM payment_refunds r JOIN payments p ON p.id=r.payment_id
        WHERE r.branch_id=$1 AND r.business_date=$2 AND ($3::text IS NULL OR r.shift_id=$3) AND r.status='SUCCEEDED'
       ) cashflow GROUP BY method ORDER BY method`, [branchId, branch.day, shiftId ?? null]
    );

    const bills = await client.query<{ id: string; status: string; label: string; total: string; discount: string; shiftId: string | null }>(
      `SELECT b.id,b.status,t.label,b.snapshot->>'total' AS total,b.snapshot->>'discount' AS discount,b.shift_id AS "shiftId"
       FROM bills b JOIN service_sessions ss ON ss.id=b.session_id JOIN restaurant_tables t ON t.id=ss.table_id
       WHERE b.branch_id=$1 AND ($3::text IS NULL OR b.shift_id=$3)
          AND (b.business_date=$2 OR (b.business_date<$2 AND b.status IN ('OPEN','REVIEW','PARTIALLY_PAID')))
       ORDER BY (b.status IN ('OPEN','REVIEW','PARTIALLY_PAID')) DESC,b.created_at DESC,b.id LIMIT 100`, [branchId, branch.day, shiftId ?? null]
    );

    const financial = await client.query<{ unpaid: number; voided: number; discount: string }>(
      `SELECT
         count(*) FILTER (WHERE business_date <= $2 AND status IN ('OPEN','REVIEW','PARTIALLY_PAID'))::int AS unpaid,
         count(*) FILTER (WHERE business_date = $2 AND status='VOIDED')::int AS voided,
         COALESCE(sum((snapshot->>'discount')::numeric) FILTER (WHERE business_date=$2 AND status <> 'VOIDED'),0)::text AS discount
       FROM bills WHERE branch_id=$1 AND business_date <= $2 AND ($3::text IS NULL OR shift_id=$3)`, [branchId, branch.day, shiftId ?? null]
    );

    const shifts = await client.query<{ id: string; label: string }>(
      `SELECT id,label FROM shifts WHERE branch_id=$1 AND
        $2::date BETWEEN (starts_at AT TIME ZONE $3)::date AND (ends_at AT TIME ZONE $3)::date ORDER BY starts_at`, params.slice(0, 3)
    );

    const theory = await client.query<{ mapped: number; unmapped: number }>(
      `${window}
       SELECT count(*) FILTER (WHERE line.recipe_version_id IS NOT NULL)::int AS mapped,
              count(*) FILTER (WHERE line.recipe_version_id IS NULL)::int AS unmapped
       FROM scope, ticket_snapshots ticket
       JOIN order_lines line ON line.order_id=ticket.order_id AND line.station_code=ticket.station_code
       WHERE ticket.branch_id=$1 AND ticket.status='SERVED' AND ticket.served_at>=starts AND ticket.served_at<ends`, params
    );

    const usage = await client.query<{ ingredient: string; name: string; unit: string; quantity: string; sourceLines: number }>(
      `${window}
       SELECT u.ingredient_id AS ingredient,i.name,u.unit,
              sum(u.quantity_per_item*line.quantity)::text AS quantity, count(*)::int AS "sourceLines"
       FROM scope,ticket_snapshots ticket
       JOIN order_lines line ON line.order_id=ticket.order_id AND line.station_code=ticket.station_code
       JOIN order_line_recipe_usage u ON u.order_line_id=line.id
       JOIN ingredients i ON i.id=u.ingredient_id
       WHERE ticket.branch_id=$1 AND ticket.status='SERVED' AND ticket.served_at>=starts AND ticket.served_at<ends
       GROUP BY u.ingredient_id,i.name,u.unit ORDER BY i.name,u.ingredient_id,u.unit LIMIT 100`, params
    );

    const missing = await client.query<{ orderId: string; lineId: string; name: string }>(
      `${window}
       SELECT ticket.order_id AS "orderId",line.id AS "lineId",line.item_name AS name
       FROM scope,ticket_snapshots ticket JOIN order_lines line ON line.order_id=ticket.order_id AND line.station_code=ticket.station_code
       WHERE ticket.branch_id=$1 AND ticket.status='SERVED' AND ticket.served_at>=starts AND ticket.served_at<ends
         AND line.recipe_version_id IS NULL ORDER BY ticket.served_at DESC,line.id LIMIT 100`, params
    );

    const inventory = await client.query<{ balances: number; countLines: number; incompleteCounts: number; wastageValue: string }>(
      `SELECT
        (SELECT count(*)::int FROM stock_balances b JOIN stock_locations l ON l.id=b.location_id WHERE l.branch_id=$1) AS balances,
        (SELECT count(*)::int FROM daily_count_lines l JOIN daily_counts c ON c.id=l.daily_count_id WHERE c.branch_id=$1 AND c.business_date=$2) AS "countLines",
        (SELECT count(*)::int FROM daily_count_lines l JOIN daily_counts c ON c.id=l.daily_count_id
         WHERE c.branch_id=$1 AND c.business_date=$2 AND l.theoretical_sold_status <> 'AVAILABLE') AS "incompleteCounts",
        (SELECT COALESCE(sum(value),0)::text FROM wastage_records WHERE branch_id=$1
         AND created_at>=($2::date::timestamp AT TIME ZONE $3)
         AND created_at<(($2::date+1)::timestamp AT TIME ZONE $3) AND status='SUBMITTED') AS "wastageValue"`, params.slice(0, 3)
    );

    const counts = await client.query<{ countId: string; ingredient: string; unit: string; actual: string; variance: string | null }>(
      `SELECT c.id AS "countId",i.name AS ingredient,d.unit,d.closing_quantity::text AS actual,
        CASE WHEN d.theoretical_sold_status='AVAILABLE' THEN d.variance_quantity::text END AS variance
       FROM daily_count_lines d JOIN daily_counts c ON c.id=d.daily_count_id JOIN ingredients i ON i.id=d.ingredient_id
       WHERE c.branch_id=$1 AND c.business_date=$2 AND c.status='SUBMITTED' ORDER BY i.name,c.id,i.id LIMIT 100`, params.slice(0, 2)
    );

    await client.query('COMMIT');
    const coverage = theory.rows[0];

    return {
      branchId, day: branch.day, timezone: branch.timezone, asOf: branch.as_of.toISOString(), freshness: 'LIVE', shiftId,
      service: service.rows[0], stations: stations.rows, operations: operations.rows[0], payments: money.rows, financial: financial.rows[0], bills: bills.rows, shifts: shifts.rows,
      theory: { ...coverage, status: coverage.unmapped ? 'INCOMPLETE' : coverage.mapped ? 'AVAILABLE' : 'NO_SERVED_SALES',
        ingredients: usage.rows, missing: missing.rows },
      inventory: { ...inventory.rows[0], counts: counts.rows },
      sources: { service: 'service_sessions/reservations/queue_entries/ticket_snapshots',
        money: 'bills/payments/payment_refunds', usage: 'order_line_recipe_usage/ticket_snapshots',
        inventory: 'stock_balances/daily_counts/wastage_records' }
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
