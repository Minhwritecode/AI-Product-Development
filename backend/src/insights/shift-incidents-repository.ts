import type pg from 'pg';
import { assert } from '../platform/errors.js';

type IncidentRow = {
  id: string; kind: 'TICKET_DELAY' | 'TICKET_SHORTAGE' | 'QR_REQUEST' | 'CLEANING' | 'STOCK_ALERT';
  source_id: string; target_id: string; occurred_at: Date; station: 'KITCHEN' | 'BAR' | null;
  location: string; detail: string | null; owner: string | null; acknowledged_at: Date | null;
};

const incidentProjection = `WITH sources AS (
  SELECT CASE WHEN (t.shortage->>'at')::timestamptz = t.delayed_at THEN 'TICKET_SHORTAGE' ELSE 'TICKET_DELAY' END AS kind,
    t.id AS source_id, t.id AS target_id, COALESCE(t.delayed_at,t.created_at) AS occurred_at,
    t.station_code AS station, COALESCE(t.snapshot->>'tableLabel','Bàn chưa rõ') AS location,
    t.delay_reason AS detail, NULL::text AS owner_id
  FROM ticket_snapshots t WHERE t.branch_id=$1 AND t.status='DELAYED'
  UNION ALL
  SELECT 'QR_REQUEST', r.id, r.id, r.created_at, NULL, t.label, NULL, NULL
  FROM foh_requests r JOIN service_sessions s ON s.id=r.service_session_id AND s.branch_id=r.branch_id
  JOIN restaurant_tables t ON t.id=s.table_id
  WHERE r.branch_id=$1 AND r.status='SUBMITTED' AND s.status='ACTIVE'
  UNION ALL
  SELECT 'CLEANING', c.id, t.id, c.created_at, NULL, t.label, NULL, c.claimed_by
  FROM cleaning_tasks c JOIN restaurant_tables t ON t.id=c.table_id
  WHERE c.branch_id=$1 AND c.status IN ('OPEN','CLAIMED')
  UNION ALL
  SELECT 'STOCK_ALERT', s.id, COALESCE(s.source_id,s.id), s.created_at, NULL, 'Kho chi nhánh', s.title, s.owner_id
  FROM operational_tasks s WHERE s.branch_id=$1 AND s.source_type='EXCEPTION'
    AND starts_with(s.id,'stock-day-task_') AND s.status IN ('OPEN','CLAIMED','IN_PROGRESS','ESCALATED')
), identified AS (
  SELECT *, 'incident_' || md5(kind || ':' || source_id || ':' || extract(epoch FROM occurred_at)::text) AS id
  FROM sources
)
SELECT i.*, COALESCE(delegated_owner.display_name,task_owner.display_name,source_delegate.display_name,original_owner.display_name) AS owner,
       ack.acknowledged_at
FROM identified i LEFT JOIN shift_incident_acknowledgements ack ON ack.id=i.id AND ack.branch_id=$1
LEFT JOIN operational_tasks task ON task.id=CASE WHEN i.kind='STOCK_ALERT' THEN i.source_id ELSE ack.id END AND task.branch_id=$1
LEFT JOIN users task_owner ON task_owner.id=CASE WHEN task.owner_id IS NULL THEN ack.actor_id ELSE task.owner_id END
LEFT JOIN staff_profiles delegated_owner ON delegated_owner.id=task.owner_id AND delegated_owner.branch_id=$1
LEFT JOIN staff_profiles source_delegate ON source_delegate.id=i.owner_id AND source_delegate.branch_id=$1
LEFT JOIN users original_owner ON original_owner.id=i.owner_id`;

export function createShiftIncidentsRepository(pool: pg.Pool) {
  return {
    async list(branchId: string) {
      const result = await pool.query<IncidentRow>(`${incidentProjection} ORDER BY occurred_at, i.id LIMIT 101`, [branchId]);

      return {
        asOf: new Date().toISOString(), truncated: result.rows.length > 100,
        items: result.rows.slice(0, 100).map((row) => ({
          id: row.id, kind: row.kind, sourceId: row.source_id, targetId: row.target_id,
          station: row.station, location: row.location, detail: row.detail, owner: row.owner,
          occurredAt: row.occurred_at.toISOString(), acknowledgedAt: row.acknowledged_at?.toISOString() ?? null
        }))
      };
    },

    async acknowledge(branchId: string, id: string, actorId: string, key: string, requestId: string) {
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const sameKey = await client.query<{ id: string; branch_id: string }>(
          'SELECT id,branch_id FROM shift_incident_acknowledgements WHERE actor_id=$1 AND idempotency_key=$2', [actorId, key]);

        const replay = sameKey.rows[0];

        assert(!replay || replay.id === id && replay.branch_id === branchId, 'CONFLICT', 'Mã thao tác đã dùng cho sự cố khác.', 409);

        if (replay) {
          await client.query('COMMIT');

          return { id, acknowledged: true };
        }

        const incident = await client.query<IncidentRow>(`${incidentProjection} WHERE i.id=$2`, [branchId, id]);
        const current = incident.rows[0];

        assert(current, 'NOT_FOUND', 'Nguồn sự cố đã đóng hoặc không còn trong chi nhánh.', 404);

        const inserted = await client.query(
          `INSERT INTO shift_incident_acknowledgements(id,branch_id,kind,source_id,occurred_at,actor_id,idempotency_key)
           VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
          [id, branchId, current.kind, current.source_id, current.occurred_at, actorId, key]);

        if (inserted.rowCount) {
          const labels = { TICKET_DELAY: 'Phiếu trễ', TICKET_SHORTAGE: 'Thiếu món', QR_REQUEST: 'Yêu cầu QR', CLEANING: 'Bàn chờ vệ sinh', STOCK_ALERT: 'Cảnh báo kho' };

          if (current.kind === 'STOCK_ALERT') {
            await client.query(
              `UPDATE operational_tasks SET owner_id=COALESCE(owner_id,$3),
               status=CASE WHEN status='OPEN' THEN 'CLAIMED' ELSE status END, updated_at=now()
               WHERE id=$1 AND branch_id=$2 AND status IN ('OPEN','CLAIMED','IN_PROGRESS','ESCALATED')`,
              [current.source_id, branchId, actorId]);
          } else {
            await client.query(
              `INSERT INTO operational_tasks(id,branch_id,title,source_type,source_id,priority,owner_id,status)
               VALUES($1,$2,$3,'EXCEPTION',$4,'HIGH',$5,'CLAIMED')`,
              [id, branchId, `${labels[current.kind]} · ${current.location}`, current.source_id, actorId]);
          }

          await client.query(
            `INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id)
             VALUES($1,$2,'SHIFT_INCIDENT_ACKNOWLEDGED','SHIFT_INCIDENT',$3,$4)`, [branchId, actorId, id, requestId]);
        } else {
          const owner = await client.query<{ actor_id: string; branch_id: string }>(
            'SELECT actor_id,branch_id FROM shift_incident_acknowledgements WHERE id=$1', [id]);

          assert(owner.rows[0]?.actor_id === actorId && owner.rows[0].branch_id === branchId, 'CONFLICT', 'Sự cố đã được người khác nhận hoặc mã thao tác đã được sử dụng.', 409);
        }

        await client.query('COMMIT');

        return { id, acknowledged: true };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
