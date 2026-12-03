import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { reportStationShortage } from '../order/branch-availability.js';
import { assert } from '../platform/errors.js';
import { applyStationCommand, assertStationAccess, auditActions, servingCommand, servingTickets } from './service.js';
import type { StationCode, StationRecipient, StationRepository, StationTicket, TicketStatus } from './types.js';

type TicketRow = {
  id: string;
  order_id: string;
  branch_id: string;
  station_code: StationCode;
  status: TicketStatus;
  snapshot: {
    tableLabel?: string;
    roundNumber?: number;
    coursePolicy?: 'AS_READY' | 'SERVE_TOGETHER';
    lines?: import('./types.js').TicketLine[];
  };
  current_table_label?: string;
  created_at: Date;
  accepted_by: string | null;
  accepted_at: Date | null;
  prepared_by: string | null;
  prepared_at: Date | null;
  picked_up_by: string | null;
  picked_up_at: Date | null;
  served_by: string | null;
  served_at: Date | null;
  ready_at: Date | null;
  handover: StationTicket['handover'] | null;
  shortage: StationTicket['shortage'] | null;
  delayed_at: Date | null;
  delay_reason: string | null;
  rejected_at: Date | null;
  reject_reason: string | null;
};

function mapTicket(row: TicketRow): StationTicket {
  const payload = row.snapshot;

  return {
    id: row.id,
    orderId: row.order_id,
    branchId: row.branch_id,
    stationCode: row.station_code,
    status: row.status,
    tableLabel: row.current_table_label ?? payload.tableLabel ?? 'Bàn',
    roundNumber: payload.roundNumber ?? 1,
    coursePolicy: payload.coursePolicy ?? 'AS_READY',
    lines: payload.lines ?? [],
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    acceptedBy: row.accepted_by ?? undefined,
    acceptedAt: row.accepted_at ? (row.accepted_at instanceof Date ? row.accepted_at.toISOString() : String(row.accepted_at)) : undefined,
    preparedBy: row.prepared_by ?? undefined,
    preparedAt: row.prepared_at ? (row.prepared_at instanceof Date ? row.prepared_at.toISOString() : String(row.prepared_at)) : undefined,
    pickedUpBy: row.picked_up_by ?? undefined,
    pickedUpAt: row.picked_up_at ? (row.picked_up_at instanceof Date ? row.picked_up_at.toISOString() : String(row.picked_up_at)) : undefined,
    servedBy: row.served_by ?? undefined,
    servedAt: row.served_at ? (row.served_at instanceof Date ? row.served_at.toISOString() : String(row.served_at)) : undefined,
    readyAt: row.ready_at?.toISOString(),
    handover: row.handover ?? undefined,
    shortage: row.shortage ?? undefined,
    delayedAt: row.delayed_at ? (row.delayed_at instanceof Date ? row.delayed_at.toISOString() : String(row.delayed_at)) : undefined,
    delayReason: row.delay_reason ?? undefined,
    rejectedAt: row.rejected_at ? (row.rejected_at instanceof Date ? row.rejected_at.toISOString() : String(row.rejected_at)) : undefined,
    rejectReason: row.reject_reason ?? undefined
  };
}

function listRecipients(db: pg.Pool | pg.PoolClient, branchId: string, stationCode: StationCode, actorEmail: string) {
  return db.query<StationRecipient>(
    `SELECT DISTINCT staff.id, staff.display_name AS name
       FROM station_assignments assignment JOIN staff_profiles staff
         ON staff.id = assignment.staff_id AND staff.branch_id = assignment.branch_id
      WHERE assignment.branch_id = $1 AND assignment.station_code = $2 AND assignment.role_code = $2
        AND assignment.status = 'ACTIVE' AND assignment.effective_from <= now()
        AND (assignment.effective_to IS NULL OR assignment.effective_to > now())
        AND staff.status = 'ACTIVE' AND lower(staff.email) <> lower($3)
      ORDER BY name, staff.id`,
    [branchId, stationCode, actorEmail]
  );
}

export function createPostgresStationRepository(pool: pg.Pool): StationRepository {
  return {
    async listTickets(actor, branchId, stationCode, status) {
      assertStationAccess(actor, stationCode, false, branchId);

      const rows = await pool.query<TicketRow>(
        `SELECT * FROM ticket_snapshots
          WHERE branch_id = $1 AND station_code = $2 AND ($3::text IS NULL OR status = $3)
          ORDER BY created_at, id`,
        [branchId, stationCode, status ?? null]
      );

      return rows.rows.map(mapTicket);
    },

    async listRecipients(actor, branchId, stationCode) {
      assertStationAccess(actor, stationCode, true, branchId);

      return (await listRecipients(pool, branchId, stationCode, actor.email)).rows;
    },

    async servingQueue(actor, branchId) {
      assertStationAccess(actor, 'SERVING', false, branchId);

      const rows = await pool.query<TicketRow>(
        `SELECT ticket.*, tables.label AS current_table_label FROM ticket_snapshots ticket
          JOIN orders ON orders.id = ticket.order_id
          JOIN service_sessions session ON session.id = orders.service_session_id
          JOIN restaurant_tables tables ON tables.id = session.table_id
          WHERE ticket.branch_id = $1 AND session.status = 'ACTIVE'
          ORDER BY ticket.created_at, ticket.id`,
        [branchId]
      );

      return servingTickets(rows.rows.map(mapTicket));
    },

    async command(actor, ticketId, command, key, requestId) {
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const found = await client.query<Pick<TicketRow, 'order_id' | 'branch_id' | 'station_code'>>(
          'SELECT order_id, branch_id, station_code FROM ticket_snapshots WHERE id = $1', [ticketId]
        );

        const target = found.rows[0];
        assert(target, 'NOT_FOUND', 'Ticket not found', 404);
        assertStationAccess(actor, servingCommand(command) ? 'SERVING' : target.station_code, true, target.branch_id);

        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['station', actor.id, key])]);
        const fingerprint = JSON.stringify([ticketId, command]);

        const replay = await client.query<{ fingerprint: string; response: StationTicket }>(
          'SELECT fingerprint, response FROM station_command_replays WHERE actor_id = $1 AND idempotency_key = $2',
          [actor.id, key]
        );

        if (replay.rows[0]) {
          assert(replay.rows[0].fingerprint === fingerprint, 'CONFLICT', 'Idempotency key already used for another command', 409);
          await client.query('COMMIT');

          return replay.rows[0].response;
        }

        const rows = await client.query<TicketRow>(
          'SELECT * FROM ticket_snapshots WHERE order_id = $1 AND branch_id = $2 ORDER BY id FOR UPDATE',
          [target.order_id, target.branch_id]
        );

        const round = rows.rows.map(mapTicket);
        const ticket = round.find((item) => item.id === ticketId);
        assert(ticket, 'NOT_FOUND', 'Ticket not found', 404);

        const recipient = command.action === 'handover'
          ? (await listRecipients(client, ticket.branchId, ticket.stationCode, actor.email)).rows.find((item) => item.id === command.recipientId)
          : undefined;

        const updates = applyStationCommand(ticket, round, command, actor, new Date().toISOString(), recipient);
        const reason = 'reason' in command ? command.reason.trim() : null;

        for (const item of updates) {
          await client.query(
            `UPDATE ticket_snapshots SET status = $2, accepted_by = $3, accepted_at = $4,
               prepared_by = $5, prepared_at = $6, ready_at = $7, picked_up_by = $8, picked_up_at = $9,
               served_by = $10, served_at = $11, delayed_at = $12, delay_reason = $13, rejected_at = $14,
               reject_reason = $15, handover = $16, shortage = $17 WHERE id = $1`,
            [item.id, item.status, item.acceptedBy, item.acceptedAt, item.preparedBy, item.preparedAt, item.readyAt,
              item.pickedUpBy, item.pickedUpAt, item.servedBy, item.servedAt, item.delayedAt, item.delayReason,
              item.rejectedAt, item.rejectReason, item.handover, item.shortage]
          );
          await client.query(
            `INSERT INTO audit_logs(branch_id, actor_id, action, entity_type, entity_id, request_id, reason)
             VALUES ($1, $2, $3, 'STATION_TICKET', $4, $5, $6)`,
            [item.branchId, actor.id, auditActions[command.action], item.id, requestId, reason]
          );
        }

        const result = updates.find((item) => item.id === ticketId) ?? ticket;

        if (command.action === 'shortage') await reportStationShortage(client, result);

        if (command.action === 'delay' || command.action === 'shortage' || command.action === 'reject') {
          const label = { delay: 'Báo trễ', shortage: 'Thiếu món', reject: 'Từ chối' }[command.action];
          const line = result.lines[result.shortage?.lineIndex ?? -1];
          const detail = command.action === 'shortage' && line ? ` · ${command.quantity} × ${line.itemName}` : '';
          await client.query(
            `INSERT INTO operational_tasks(id, branch_id, title, source_type, source_id, priority, required_role)
             VALUES ($1, $2, $3, 'EXCEPTION', $4, $5, 'SERVER')`,
            [`task_${randomUUID()}`, ticket.branchId, `${label} · ${ticket.tableLabel}${detail} · ${reason}`, ticket.id, command.action === 'reject' ? 'URGENT' : 'HIGH']
          );
        }

        if (reason) {
          const payload = command.action === 'handover'
            ? { recipientId: recipient?.id, stationCode: ticket.stationCode, actorId: actor.id, reason }
            : { audienceRoles: ['SERVER', 'MANAGER'], stationCode: ticket.stationCode, actorId: actor.id, reason,
                shortage: command.action === 'shortage' ? result.shortage : undefined };

          await client.query(
            `INSERT INTO notification_events(id, branch_id, event_type, entity_type, entity_id, payload)
             VALUES ($1, $2, $3, 'STATION_TICKET', $4, $5)`,
            [`notif_${randomUUID()}`, ticket.branchId, auditActions[command.action], ticket.id, payload]
          );
        }

        await client.query(
          'INSERT INTO station_command_replays(actor_id, idempotency_key, fingerprint, response) VALUES ($1, $2, $3, $4)',
          [actor.id, key, fingerprint, result]
        );
        await client.query('COMMIT');

        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
