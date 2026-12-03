import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { AppError, assert, assertPermission, branchAccess } from '../platform/errors.js';
import type { Actor } from '../platform/types.js';
import { readStockDay, stockDay, type StockDayRow } from './queries.js';
import { incidentLabels, type IncidentCategory, type StockDay, type StockDayCommand } from './types.js';

type Audit = { actor: Actor; branchId: string; requestId: string; day: StockDay };

function assertIncidentReporter(actor: Actor, branchId: string) {
  const access = branchAccess(actor, branchId);

  assert(access.permissions.includes('*') || access.permissions.includes('inventory:count') ||
    access.roles.some((role) => role === 'SERVER' || role === 'KITCHEN' || role === 'BAR'),
    'FORBIDDEN', 'Bạn không có quyền báo sự cố kho tại chi nhánh.', 403);
}

async function createAlert(client: pg.PoolClient, info: Audit, sourceId: string, title: string) {
  const id = `stock-day-task_${randomUUID()}`;
  await client.query(`
    INSERT INTO operational_tasks (id, branch_id, title, source_type, source_id, priority, required_role)
    VALUES ($1, $2, $3, 'EXCEPTION', $4, 'HIGH', 'MANAGER')`, [id, info.branchId, title, sourceId]);
  await client.query(`
    INSERT INTO notification_events (id, branch_id, event_type, entity_type, entity_id, payload)
    VALUES ($1, $2, 'STOCK_DAY_REVIEW', 'OPERATIONAL_TASK', $3, $4)`,
    [`notification_${randomUUID()}`, info.branchId, id, JSON.stringify({ title })]);

  return id;
}

async function recordOpening(client: pg.PoolClient, info: Audit, item: StockDayRow, command: Extract<StockDayCommand, { action: 'record-opening' }>) {
  assert(!item.openedAt, 'CONFLICT', 'Nguyên liệu đã được kiểm đầu ngày.', 409);
  const demand = command.expectedDemand ?? item.expectedDemand;
  const sampleDays = command.expectedDemand === undefined ? item.forecastDays ?? 0 : 0;
  await client.query(`
    INSERT INTO stock_day_lines (branch_id, business_date, ingredient_id, unit, opening_quantity, opened_by,
      expected_demand, forecast_sample_days, reorder_point)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [info.branchId, info.day.business_date, item.ingredientId, item.unit, command.quantity,
      info.actor.id, demand, sampleDays, command.reorderPoint ?? item.reorderPoint]);
}

async function reportIncident(client: pg.PoolClient, info: Audit, item: StockDayRow, command: Extract<StockDayCommand, { action: 'report-incident' }>) {
  const label = incidentLabels[command.category];
  assert(command.note.length >= 3, 'VALIDATION_ERROR', 'Nhập mô tả sự cố.', 422);
  assert(command.category !== 'RUSH' || command.quantity === undefined, 'VALIDATION_ERROR', 'Nhu cầu đông khách được ghi là cảnh báo phục vụ.', 422);
  const id = `stock-day-incident_${randomUUID()}`;
  const wastageId = command.quantity === undefined ? null : `wastage_${randomUUID()}`;

  if (wastageId) {
    await client.query(`
      INSERT INTO wastage_records (id, branch_id, ingredient_id, quantity, unit, reason, standard_price,
        value, status, note, business_date)
      SELECT $1,$2,i.id,$4,$5,$6,i.standard_cost,round($4::numeric / i.purchase_to_stock * i.standard_cost,2),
        'SUBMITTED',$7,$8
      FROM ingredients i WHERE i.id=$3`, [wastageId, info.branchId, item.ingredientId, command.quantity,
      item.unit, label, command.note, info.day.business_date]);
  }

  const taskId = await createAlert(client, info, id, `${label} · ${item.ingredient}`);
  await client.query(`
    INSERT INTO stock_day_incidents (id, branch_id, business_date, ingredient_id, category, note, reported_by, wastage_id, task_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, info.branchId, info.day.business_date, item.ingredientId,
    command.category, command.note, info.actor.id, wastageId, taskId]);

  return id;
}

async function recordClosing(client: pg.PoolClient, info: Audit, item: StockDayRow, quantity: number, sourceId: string) {
  const result = await client.query<{ shortage: boolean }>(`
    UPDATE stock_day_lines SET closing_quantity=$4, closed_at=clock_timestamp(), closed_by=$5,
      served_usage=$6, movement_delta=$7, recorded_waste=$8
    WHERE branch_id=$1 AND business_date=$2 AND ingredient_id=$3
    RETURNING opening_quantity + movement_delta - served_usage - recorded_waste > closing_quantity AS shortage`,
    [info.branchId, info.day.business_date, item.ingredientId, quantity, info.actor.id, item.servedUsage,
      item.movement, item.recordedWaste]);

  if (result.rows[0]?.shortage) await createAlert(client, info, sourceId, `Chênh lệch chưa giải thích · ${item.ingredient}`);
}

export function createStockDayRepository(pool: pg.Pool) {
  return {
    async incidentForm(actor: Actor, branchId: string) {
      assertIncidentReporter(actor, branchId);

      const day = await stockDay(pool, branchId);

      assert(day, 'NOT_FOUND', 'Không tìm thấy chi nhánh đang hoạt động.', 404);

      const result = await pool.query<{ ingredientId: string; name: string; unit: string }>(`
        SELECT i.id AS "ingredientId", i.name, line.unit
        FROM stock_day_lines line JOIN ingredients i ON i.id=line.ingredient_id
        WHERE line.branch_id=$1 AND line.business_date=$2 AND line.closed_at IS NULL
        ORDER BY i.name, i.id`, [branchId, day.business_date]);

      return { date: day.business_date, locked: day.locked, ingredients: result.rows };
    },

    async report(actor: Actor, branchId: string, date?: string) {
      assertPermission(actor, 'boh:read', branchId);
      const day = await stockDay(pool, branchId, date);
      assert(day, 'NOT_FOUND', 'Không tìm thấy chi nhánh đang hoạt động.', 404);

      const permissions = branchAccess(actor, branchId).permissions;

      const [items, incidents, locations] = await Promise.all([
        readStockDay(pool, branchId, day),
        pool.query<{ id: string; ingredientId: string; category: IncidentCategory; status: string; reportedAt: Date; quantity: string | null; note: string }>(`
          SELECT incident.id, incident.ingredient_id AS "ingredientId", incident.category, incident.note,
            task.status, incident.reported_at AS "reportedAt", w.quantity::text AS quantity
          FROM stock_day_incidents incident JOIN operational_tasks task ON task.id=incident.task_id
          LEFT JOIN wastage_records w ON w.id=incident.wastage_id
          WHERE incident.branch_id=$1 AND incident.business_date=$2 ORDER BY incident.reported_at DESC, incident.id`,
        [branchId, day.business_date]),
        pool.query<{ id: string; kind: 'BRANCH' | 'WAREHOUSE'; label: string }>(`
          SELECT l.id,l.kind,l.label FROM stock_locations l JOIN branches b ON b.id=$1
          WHERE l.status='ACTIVE' AND ((l.kind='BRANCH' AND l.branch_id=b.id)
            OR (l.kind='WAREHOUSE' AND l.restaurant_id=b.restaurant_id))
          ORDER BY l.kind, l.label, l.id`, [branchId])
      ]);

      return {
        branchId, businessDate: day.business_date, localDate: day.local_date, timezone: day.timezone, locked: day.locked,
        asOf: new Date().toISOString(), canReplenish: permissions.includes('*') || permissions.includes('stock-request:submit'),
        items: items.rows, incidents: incidents.rows, locations: locations.rows
      };
    },

    async command(actor: Actor, branchId: string, date: string, command: StockDayCommand, requestId: string, key: string) {
      if (command.action === 'report-incident') assertIncidentReporter(actor, branchId);
      else assertPermission(actor, 'inventory:count', branchId);
      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        const day = await stockDay(client, branchId, date);
        assert(day, 'NOT_FOUND', 'Không tìm thấy chi nhánh đang hoạt động.', 404);

        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['inventory-period', branchId, day.business_date])]);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['stock-day-replay', key])]);

        if (command.quantity !== undefined) {
          assert(Number(command.quantity.toFixed(6)) === command.quantity,
            'VALIDATION_ERROR', 'Số lượng tối đa 6 chữ số thập phân.', 422);
        }

        if (command.action === 'record-opening') {
          [command.expectedDemand, command.reorderPoint].forEach((value) => {
            assert(value === undefined || Number(value.toFixed(6)) === value,
              'VALIDATION_ERROR', 'Dự kiến dùng và ngưỡng đặt tối đa 6 chữ số thập phân.', 422);
          });
        }

        const fingerprint = JSON.stringify([branchId, date, command]);

        const stored = await client.query<{ actor_id: string; request_fingerprint: string | null; command: string; response: { id: string } }>(
          'SELECT actor_id, request_fingerprint, command, response FROM idempotency_records WHERE idempotency_key=$1', [key]
        );

        const saved = stored.rows[0];

        if (saved) {
          assert(saved.actor_id === actor.id && saved.command === 'STOCK_DAY' && saved.request_fingerprint === fingerprint,
            'CONFLICT', 'Khóa thao tác đã được dùng cho yêu cầu khác.', 409);
          await client.query('COMMIT');

          return saved.response;
        }

        const current = await stockDay(client, branchId, date);
        assert(current && !current.locked, 'PERIOD_LOCKED', 'Kỳ kiểm kê đã khóa.', 409);
        assert(current.local_date === current.business_date, 'CONFLICT', 'Chỉ ghi nhận cho ngày hiện tại của chi nhánh.', 409);
        const item = (await readStockDay(client, branchId, current, command.ingredientId)).rows[0];
        assert(item, 'NOT_FOUND', 'Không tìm thấy nguyên liệu trong nhà hàng.', 404);

        const info = { actor, branchId, requestId, day: current };
        let id = `stock-day:${current.business_date}:${item.ingredientId}`;

        if (command.action === 'record-opening') {
          await recordOpening(client, info, item, command);
        } else {
          assert(item.openedAt && !item.closedAt, 'CONFLICT', 'Nguyên liệu phải có kiểm đầu ngày và chưa chốt.', 409);

          if (command.action === 'report-incident') id = await reportIncident(client, info, item, command);
          else await recordClosing(client, info, item, command.quantity, id);
        }

        const response = { id };
        const action = `STOCK_DAY_${command.action.replace('-', '_').toUpperCase()}`;
        await client.query(`
          INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id, reason)
          VALUES ($1, $2, $3, 'STOCK_DAY', $4, $5, $6)`,
        [branchId, actor.id, action, id, requestId, command.action === 'report-incident' ? command.note : null]);
        await client.query(`
          INSERT INTO idempotency_records (idempotency_key, actor_id, command, response, request_fingerprint)
          VALUES ($1,$2,'STOCK_DAY',$3,$4)`, [key, actor.id, JSON.stringify(response), fingerprint]);
        await client.query('COMMIT');

        return response;
      } catch (error) {
        await client.query('ROLLBACK');

        if (error instanceof Error && 'constraint' in error && error.constraint === 'idempotency_records_pkey') {
          throw new AppError('CONFLICT', 'Khóa thao tác đã được dùng cho yêu cầu khác.', 409);
        }

        throw error;
      } finally {
        client.release();
      }
    }
  };
}
