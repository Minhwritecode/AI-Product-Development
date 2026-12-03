import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { assert, assertPermission } from '../platform/errors.js';
import { commandFingerprint, replayIdentity } from '../platform/replay-identity.js';
import type { Actor } from '../platform/types.js';
import { matchQueueTables } from './queue-fit.js';
import type { CreateQueueInput, FohRepository, FrontDoorStatus, OperatingState, QueueEntry, QueueTable, Reservation, ReservationChange } from './types.js';

type QueueRow = { id: string; branch_id: string; queue_code: string; status: QueueEntry['status']; party_size: number; time_budget_minutes: number; language: QueueEntry['language']; nickname?: string; notification_opt_in: boolean; created_at: string; called_at?: string; completed_at?: string };

type ReservationRow = { id: string; branch_id: string; status: Reservation['status']; party_size: number; reserved_for: string; duration_minutes: number; hold_until?: string; language: Reservation['language']; nickname?: string; created_at: string; updated_at: string };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function createPostgresFohRepository(pool: pg.Pool): FohRepository {
  async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');

      throw error;
    } finally {
      client.release();
    }
  }

  async function replay<T extends QueueEntry | Reservation>(key: string, command: string, executor: Pick<pg.Pool, 'query'> = pool): Promise<T | undefined> {
    const result = await executor.query<{ response: T }>('SELECT response FROM guest_idempotency_records WHERE idempotency_key = $1 AND command = $2', [key, command]);

    return result.rowCount ? result.rows[0].response : undefined;
  }

  async function remember(client: pg.PoolClient, key: string, command: string, response: QueueEntry | Reservation): Promise<void> {
    await client.query('INSERT INTO guest_idempotency_records (idempotency_key, command, response) VALUES ($1, $2, $3)', [key, command, JSON.stringify(response)]);
  }

  async function assertReservationSlot(client: pg.PoolClient, branchId: string, partySize: number,
    start: string, duration: number, existingId?: string) {
    const open = await client.query(
      `WITH slot AS (
         SELECT timezone, service_hours, $2::timestamptz AS starts,
                ($2::timestamptz AT TIME ZONE timezone)::date AS local_day
         FROM branches WHERE id=$1 AND status='ACTIVE'
       ), windows AS (
         SELECT starts, timezone, local_day - delta.day AS service_date,
                COALESCE(service_hours -> (ARRAY['monday','tuesday','wednesday','thursday','friday','saturday','sunday'])
                  [extract(isodow FROM local_day - delta.day)::int], service_hours -> 'daily') AS hours
         FROM slot CROSS JOIN (VALUES (0),(1)) AS delta(day)
       )
       SELECT 1 FROM windows WHERE starts >= (service_date + (hours->>'open')::time) AT TIME ZONE timezone
         AND starts + $3 * interval '1 minute' <=
           (service_date + (hours->>'close')::time + CASE WHEN (hours->>'close')::time <= (hours->>'open')::time
             THEN interval '1 day' ELSE interval '0 days' END) AT TIME ZONE timezone LIMIT 1`,
      [branchId, start, duration]
    );

    assert(open.rowCount, 'RESERVATION_UNAVAILABLE', 'Khung giờ nằm ngoài giờ phục vụ của chi nhánh', 409);

    const tables = await client.query<{ capacity: number }>(
      `SELECT t.capacity FROM restaurant_tables t JOIN areas a ON a.id=t.area_id
       WHERE a.branch_id=$1 AND a.status='ACTIVE' AND t.status NOT IN ('BLOCKED','MAINTENANCE','INACTIVE')
         AND NOT EXISTS (SELECT 1 FROM table_holds h WHERE h.table_id=t.id AND h.expires_at>$2::timestamptz)
       ORDER BY t.capacity`, [branchId, start]
    );

    const reservations = await client.query<{ party_size: number }>(
      `SELECT party_size FROM reservations WHERE branch_id=$1 AND ($4::text IS NULL OR id<>$4)
       AND (status IN ('CONFIRMED','ARRIVED') OR (status='HELD' AND hold_until > now()))
       AND reserved_for < ($2::timestamptz + ($3 * interval '1 minute'))
       AND reserved_for + (duration_minutes * interval '1 minute') > $2::timestamptz`,
      [branchId, start, duration, existingId ?? null]
    );

    const parties = [...reservations.rows.map((row) => row.party_size), partySize].sort((left, right) => left - right);
    let party = 0;

    for (const table of tables.rows) {
      if (party < parties.length && table.capacity >= parties[party]) party++;
    }

    assert(party === parties.length, 'RESERVATION_UNAVAILABLE', 'Không còn bàn phù hợp trong khung giờ này', 409);
  }

  function mapQueue(row: QueueRow, accessToken: string): QueueEntry {
    return { id: row.id, branchId: row.branch_id, queueCode: row.queue_code, accessToken, status: row.status, partySize: row.party_size, timeBudgetMinutes: row.time_budget_minutes, language: row.language, nickname: row.nickname ?? undefined, notificationOptIn: row.notification_opt_in, createdAt: row.created_at, calledAt: row.called_at ?? undefined, completedAt: row.completed_at ?? undefined };
  }

  function mapReservation(row: ReservationRow): Reservation {
    return { id: row.id, branchId: row.branch_id, status: row.status, partySize: row.party_size, reservedFor: row.reserved_for, durationMinutes: row.duration_minutes, holdUntil: row.hold_until ?? undefined, language: row.language, nickname: row.nickname ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  const reservationSelect = 'id, branch_id, status, party_size, reserved_for, duration_minutes, hold_until, language, nickname, created_at, updated_at';

  async function status(branchId: string, executor: Pick<pg.Pool, 'query'> = pool): Promise<FrontDoorStatus> {
    const [branch, operating, policy, queue, tables] = await Promise.all([
      executor.query('SELECT id FROM branches WHERE id = $1 AND status = \'ACTIVE\'', [branchId]),
      executor.query<{ state: OperatingState }>('SELECT state FROM branch_operating_states WHERE branch_id = $1', [branchId]),
      executor.query<{ capacity: number; base_wait_minutes: number; wait_step_minutes: number }>('SELECT capacity, base_wait_minutes, wait_step_minutes FROM queue_policies WHERE branch_id = $1', [branchId]),
      executor.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM queue_entries WHERE branch_id = $1 AND status IN (\'WAITING\', \'CALLED\')', [branchId]),
      executor.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM restaurant_tables rt JOIN areas a ON a.id = rt.area_id WHERE a.branch_id = $1 AND rt.status = \'READY\'', [branchId])
    ]);

    assert(branch.rowCount, 'NOT_FOUND', 'Branch not found', 404);
    const state = operating.rows[0]?.state ?? 'OPEN';
    const queueSize = Number(queue.rows[0]?.count ?? 0);
    const availableTables = state === 'OPEN' ? Number(tables.rows[0]?.count ?? 0) : 0;
    const baseWait = Number(policy.rows[0]?.base_wait_minutes ?? 15);
    const waitStep = Number(policy.rows[0]?.wait_step_minutes ?? 10);
    const min = availableTables > 0 ? 0 : baseWait + queueSize * waitStep;

    return { branchId, operatingState: state, availableTables, queueSize, queueCapacity: Number(policy.rows[0]?.capacity ?? 40), estimatedWait: { min, max: availableTables > 0 ? baseWait : min + waitStep * 2, unit: 'MINUTES' }, asOf: new Date().toISOString(), confidence: queueSize < 20 ? 'MEDIUM' : 'LOW', limitations: ['Estimated wait is a range, not a promise.', 'The system does not predict the exact time a guest leaves a table.'] };
  }

  const repository: FohRepository = {
    async getFrontDoorStatus(branchId) { return status(branchId); },

    async joinQueue(input: CreateQueueInput, idempotencyKey) {
      const previous = await replay<QueueEntry>(idempotencyKey, 'QUEUE_JOIN');

      if (previous) return previous;

      return transaction(async (client) => {
        await client.query('SELECT id FROM branches WHERE id = $1 AND status = \'ACTIVE\' FOR UPDATE', [input.branchId]);

        const current = await status(input.branchId, client);

        assert(current.operatingState === 'OPEN', 'QUEUE_NOT_OPEN', 'Queue is not accepting guests', 409);
        assert(input.partySize >= 1 && input.partySize <= 20, 'VALIDATION_ERROR', 'Party size must be between 1 and 20');
        assert(input.timeBudgetMinutes >= 15 && input.timeBudgetMinutes <= 180, 'VALIDATION_ERROR', 'Time budget must be between 15 and 180 minutes');
        assert(!input.notificationOptIn || Boolean(input.contact?.trim()), 'VALIDATION_ERROR', 'Contact is required when notifications are enabled');
        assert(current.queueSize < current.queueCapacity, 'QUEUE_FULL', 'Queue is full', 409);
        const accessToken = randomUUID();
        const id = `queue_${randomUUID().slice(0, 8)}`;
        const code = `L${Math.floor(Math.random() * 900 + 100)}`;
        const result = await client.query<QueueRow>('INSERT INTO queue_entries (id, branch_id, queue_code, access_token_hash, party_size, time_budget_minutes, language, nickname, notification_opt_in, notification_contact) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at', [id, input.branchId, code, hash(accessToken), input.partySize, input.timeBudgetMinutes, input.language, input.nickname?.trim() || null, input.notificationOptIn ?? false, input.contact?.trim() || null]);
        const response = mapQueue(result.rows[0], accessToken);

        await remember(client, idempotencyKey, 'QUEUE_JOIN', response);

        return response;
      });
    },

    async getQueueEntry(queueId, accessToken) {
      const result = await pool.query<QueueRow>('SELECT id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at FROM queue_entries WHERE id = $1 AND access_token_hash = $2', [queueId, hash(accessToken)]);

      assert(result.rowCount, 'NOT_FOUND', 'Queue entry not found', 404);

      return mapQueue(result.rows[0], accessToken);
    },

    async leaveQueue(queueId, accessToken, idempotencyKey) {
      const previous = await replay<QueueEntry>(idempotencyKey, 'QUEUE_LEAVE');

      if (previous) return previous;

      return transaction(async (client) => {
        const result = await client.query<QueueRow>('SELECT id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at FROM queue_entries WHERE id = $1 AND access_token_hash = $2 FOR UPDATE', [queueId, hash(accessToken)]);

        assert(result.rowCount, 'NOT_FOUND', 'Queue entry not found', 404);
        assert(['WAITING', 'CALLED'].includes(result.rows[0].status), 'CONFLICT', 'Queue entry cannot be left in this state', 409);
        const updated = await client.query<QueueRow>('UPDATE queue_entries SET status = \'LEFT\', completed_at = now() WHERE id = $1 RETURNING id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at', [queueId]);
        const response = mapQueue(updated.rows[0], accessToken);

        await remember(client, idempotencyKey, 'QUEUE_LEAVE', response);

        return response;
      });
    },

    async listQueue(actor: Actor, branchId) {
      assertPermission(actor, 'queue:read', branchId);

      const [result, ready] = await Promise.all([
        pool.query<QueueRow>('SELECT id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at FROM queue_entries WHERE branch_id = $1 ORDER BY created_at, id', [branchId]),
        pool.query<QueueTable>(
          `SELECT t.label, t.capacity FROM restaurant_tables t
             JOIN areas a ON a.id = t.area_id
             LEFT JOIN table_holds hold ON hold.table_id = t.id
             WHERE a.branch_id = $1 AND a.status = 'ACTIVE'
               AND (t.status = 'READY' OR (t.status = 'HELD' AND hold.expires_at <= now()))
               AND (hold.table_id IS NULL OR hold.expires_at <= now())`, [branchId]
        )
      ]);

      return matchQueueTables(result.rows.map((row) => mapQueue(row, '')), ready.rows);
    },

    async listReservations(actor, branchId, date) {
      assertPermission(actor, 'reservation:read', branchId);
      await pool.query('UPDATE reservations SET status = \'EXPIRED\', updated_at = now() WHERE branch_id = $1 AND status = \'HELD\' AND hold_until IS NOT NULL AND hold_until <= now()', [branchId]);
      const result = await pool.query<ReservationRow>(`SELECT ${reservationSelect} FROM reservations WHERE branch_id = $1 AND ($2::date IS NULL OR reserved_for >= ($2::timestamp AT TIME ZONE (SELECT timezone FROM branches WHERE id=$1)) AND reserved_for < (($2::date + 1)::timestamp AT TIME ZONE (SELECT timezone FROM branches WHERE id=$1))) ORDER BY reserved_for ASC`, [branchId, date ?? null]);

      return result.rows.map(mapReservation);
    },

    async commandQueue(actor, queueId, command, requestId, reason) {
      return transaction(async (client) => {
        const result = await client.query<QueueRow>('SELECT id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at FROM queue_entries WHERE id = $1 FOR UPDATE', [queueId]);

        assert(result.rowCount, 'NOT_FOUND', 'Queue entry not found', 404);
        assertPermission(actor, 'queue:write', result.rows[0].branch_id);
        assert(command !== 'cancel' || Boolean(reason?.trim()), 'VALIDATION_ERROR', 'Cancellation reason is required');
        const allowed: Record<typeof command, QueueEntry['status']> = { call: 'CALLED', seat: 'SEATED', cancel: 'CANCELLED', expire: 'EXPIRED' };
        assert((command === 'call' && result.rows[0].status === 'WAITING') || (command === 'seat' && result.rows[0].status === 'CALLED') || (command === 'cancel' && ['WAITING', 'CALLED'].includes(result.rows[0].status)) || (command === 'expire' && ['WAITING', 'CALLED'].includes(result.rows[0].status)), 'CONFLICT', 'Queue entry cannot transition from this state', 409);

        if (command === 'call' && (reason?.length ?? 0) < 3) {
          const firstWaiting = await client.query<{ id: string }>(
            "SELECT id FROM queue_entries WHERE branch_id = $1 AND status = 'WAITING' ORDER BY created_at, id LIMIT 1",
            [result.rows[0].branch_id]
          );

          assert(firstWaiting.rows[0]?.id === queueId, 'VALIDATION_ERROR', 'Nhập lý do khi gọi nhóm đến sau.', 422);
        }

        const updated = await client.query<QueueRow>(`UPDATE queue_entries SET status = $2, called_at = CASE WHEN $2 = 'CALLED' THEN now() ELSE called_at END, completed_at = CASE WHEN $2 IN ('SEATED', 'CANCELLED', 'EXPIRED') THEN now() ELSE completed_at END WHERE id = $1 RETURNING id, branch_id, queue_code, status, party_size, time_budget_minutes, language, nickname, notification_opt_in, created_at, called_at, completed_at`, [queueId, allowed[command]]);

        await client.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)', [result.rows[0].branch_id, actor.id, `QUEUE_${command.toUpperCase()}`, 'QUEUE_ENTRY', queueId, requestId, reason ?? null]);

        return mapQueue(updated.rows[0], '');
      });
    },

    async createReservation(actor, input, idempotencyKey, requestId) {
      assertPermission(actor, 'reservation:write', input.branchId);
      assert(input.partySize >= 1 && input.partySize <= 20, 'VALIDATION_ERROR', 'Party size must be between 1 and 20');
      assert(Number.isFinite(new Date(input.reservedFor).getTime()), 'VALIDATION_ERROR', 'Reservation time is invalid');
      const identity = replayIdentity('reservation-create', JSON.stringify([actor.id, input.branchId]), idempotencyKey);

      const fingerprint = commandFingerprint('RESERVATION_CREATE', JSON.stringify([
        input.reservedFor, input.partySize, input.durationMinutes, input.language, input.nickname?.trim()
      ]));

      return transaction(async (client) => {
        const branch = await client.query('SELECT id FROM branches WHERE id = $1 AND status = \'ACTIVE\' FOR UPDATE', [input.branchId]);
        assert(branch.rowCount, 'NOT_FOUND', 'Branch not found', 404);

        const recorded = await client.query<{ command: string; response: Reservation }>(
          'SELECT command, response FROM guest_idempotency_records WHERE idempotency_key=$1', [identity]
        );

        if (recorded.rows[0]) {
          assert(recorded.rows[0].command === fingerprint, 'CONFLICT', 'Idempotency key already used', 409);

          return recorded.rows[0].response;
        }

        const previous = await replay<Reservation>(idempotencyKey, 'RESERVATION_CREATE', client);

        if (previous) {
          assert(previous.branchId === input.branchId, 'CONFLICT', 'Idempotency key already used', 409);

          return previous;
        }

        assert(Date.parse(input.reservedFor) > Date.now(), 'VALIDATION_ERROR', 'Reservation must start in the future');
        await client.query('UPDATE reservations SET status = \'EXPIRED\', updated_at = now() WHERE branch_id = $1 AND status = \'HELD\' AND hold_until IS NOT NULL AND hold_until <= now()', [input.branchId]);
        const policy = await client.query<{ slot_minutes: number; hold_minutes: number }>('SELECT slot_minutes, hold_minutes FROM reservation_policies WHERE branch_id = $1', [input.branchId]);
        const durationMinutes = input.durationMinutes ?? Number(policy.rows[0]?.slot_minutes ?? 90);
        assert(durationMinutes >= 15 && durationMinutes <= 360, 'VALIDATION_ERROR', 'Reservation duration must be between 15 and 360 minutes');
        await assertReservationSlot(client, input.branchId, input.partySize, input.reservedFor, durationMinutes);
        const id = `reservation_${randomUUID().slice(0, 8)}`;
        const holdMinutes = Number(policy.rows[0]?.hold_minutes ?? 10);
        const result = await client.query<ReservationRow>(`INSERT INTO reservations (id, branch_id, party_size, reserved_for, duration_minutes, hold_until, language, nickname) VALUES ($1, $2, $3, $4, $5, now() + ($6 * interval '1 minute'), $7, $8) RETURNING ${reservationSelect}`, [id, input.branchId, input.partySize, input.reservedFor, durationMinutes, holdMinutes, input.language, input.nickname?.trim() || null]);

        await client.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id) VALUES ($1, $2, $3, $4, $5, $6)', [input.branchId, actor.id, 'RESERVATION_CREATED', 'RESERVATION', id, requestId]);
        const response = mapReservation(result.rows[0]);

        await remember(client, identity, fingerprint, response);

        return response;
      });
    },

    async rescheduleReservation(actor, reservationId, input: ReservationChange, key, requestId) {
      const target = await pool.query<{ branch_id: string }>('SELECT branch_id FROM reservations WHERE id=$1', [reservationId]);
      assert(target.rows[0], 'NOT_FOUND', 'Reservation not found', 404);
      const branchId = target.rows[0].branch_id;
      assertPermission(actor, 'reservation:write', branchId);
      const identity = replayIdentity('reservation-reschedule', JSON.stringify([actor.id, branchId]), key);
      const fingerprint = commandFingerprint('RESERVATION_RESCHEDULE', JSON.stringify([reservationId, input]));

      return transaction(async (client) => {
        await client.query('SELECT 1 FROM branches WHERE id=$1 FOR UPDATE', [branchId]);

        const previous = await client.query<{ command: string; response: Reservation }>(
          'SELECT command, response FROM guest_idempotency_records WHERE idempotency_key=$1', [identity]
        );

        if (previous.rows[0]) {
          assert(previous.rows[0].command === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

          return previous.rows[0].response;
        }

        const found = await client.query<ReservationRow>(`SELECT ${reservationSelect} FROM reservations WHERE id=$1 AND branch_id=$2 FOR UPDATE`, [reservationId, branchId]);
        const current = found.rows[0];
        assert(current, 'NOT_FOUND', 'Reservation not found', 404);
        assert(current.status === 'CONFIRMED' || (current.status === 'HELD' && current.hold_until && Date.parse(current.hold_until) > Date.now()),
          'CONFLICT', 'Chỉ đổi lịch giữ chỗ còn hạn hoặc đã xác nhận', 409);
        assert(Date.parse(input.reservedFor) > Date.now(), 'VALIDATION_ERROR', 'Giờ mới phải ở tương lai', 422);
        const duration = input.durationMinutes ?? current.duration_minutes;
        await assertReservationSlot(client, branchId, current.party_size, input.reservedFor, duration, reservationId);

        const updated = await client.query<ReservationRow>(
          `UPDATE reservations SET reserved_for=$2, duration_minutes=$3, updated_at=now()
           WHERE id=$1 RETURNING ${reservationSelect}`, [reservationId, input.reservedFor, duration]
        );

        const reason = JSON.stringify({ reason: input.reason, previous: current.reserved_for, next: updated.rows[0].reserved_for });
        await client.query(
          `INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id,reason)
           VALUES($1,$2,'RESERVATION_RESCHEDULED','RESERVATION',$3,$4,$5)`, [branchId, actor.id, reservationId, requestId, reason]
        );
        const response = mapReservation(updated.rows[0]);
        await remember(client, identity, fingerprint, response);

        return response;
      });
    },

    async commandReservation(actor, reservationId, command, idempotencyKey, requestId) {
      return transaction(async (client) => {
        const current = await client.query<ReservationRow>(`SELECT ${reservationSelect} FROM reservations WHERE id = $1 FOR UPDATE`, [reservationId]);

        assert(current.rowCount, 'NOT_FOUND', 'Reservation not found', 404);
        assertPermission(actor, 'reservation:write', current.rows[0].branch_id);
        const previous = await replay<Reservation>(idempotencyKey, 'RESERVATION_COMMAND', client);

        if (previous) {
          assert(previous.id === reservationId && previous.branchId === current.rows[0].branch_id, 'CONFLICT', 'Idempotency key already used', 409);

          return previous;
        }

        if (current.rows[0].status === 'HELD' && current.rows[0].hold_until && Date.parse(current.rows[0].hold_until) <= Date.now()) {
          await client.query('UPDATE reservations SET status = \'EXPIRED\', updated_at = now() WHERE id = $1', [reservationId]);
          current.rows[0].status = 'EXPIRED';
        }

        const next: Record<typeof command, Reservation['status']> = { confirm: 'CONFIRMED', arrive: 'ARRIVED', cancel: 'CANCELLED', 'no-show': 'NO_SHOW' };
        const allowed: Record<Reservation['status'], Reservation['status'][]> = { HELD: ['CONFIRMED', 'CANCELLED'], CONFIRMED: ['ARRIVED', 'CANCELLED', 'NO_SHOW'], ARRIVED: [], CANCELLED: [], NO_SHOW: [], EXPIRED: [] };

        assert(allowed[current.rows[0].status].includes(next[command]), 'CONFLICT', 'Reservation cannot transition from this state', 409);
        const updated = await client.query<ReservationRow>(`UPDATE reservations SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${reservationSelect}`, [reservationId, next[command]]);

        await client.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id) VALUES ($1, $2, $3, $4, $5, $6)', [current.rows[0].branch_id, actor.id, `RESERVATION_${command.toUpperCase()}`, 'RESERVATION', reservationId, requestId]);
        const response = mapReservation(updated.rows[0]);

        await remember(client, idempotencyKey, 'RESERVATION_COMMAND', response);

        return response;
      });
    },

    async setOperatingState(actor, branchId, state, reason, requestId) {
      assertPermission(actor, 'queue:write', branchId);
      assert(reason.trim().length >= 3, 'VALIDATION_ERROR', 'Operating state reason is required');

      await transaction(async (client) => {
        await client.query('INSERT INTO branch_operating_states (branch_id, state, reason, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (branch_id) DO UPDATE SET state = EXCLUDED.state, reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = now()', [branchId, state, reason.trim(), actor.id]);
        await client.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)', [branchId, actor.id, 'OPERATING_STATE_UPDATED', 'BRANCH', branchId, requestId, reason.trim()]);
      });

      return status(branchId);
    }
  };

  return repository;
}
