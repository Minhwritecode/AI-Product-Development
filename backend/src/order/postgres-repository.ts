import { replayIdentity, commandFingerprint } from '../platform/replay-identity.js';
import { snapshotOrderRecipes } from '../insights/recipe-snapshot.js';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { assert, assertBranchScope, assertPermission, branchAccess } from '../platform/errors.js';
import type { Order, OrderRepository } from './types.js';
import type { TicketStatus } from '../station/types.js';
import { guestRoundStatus } from './guest-status.js';
import { issueTableToken, verifyTableToken } from './table-token.js';
import { authorizeMenuAvailability, menuAvailabilityAccess, menuAvailabilityTransition, type BranchMenuAvailabilityItem } from './branch-availability.js';

type OrderRow = { id: string; branch_id: string; service_session_id: string; status: Order['status']; round_number: number; course_policy: Order['coursePolicy'] };

type ItemRow = { id: string; name: string; price: string; currency: string; station_code: 'KITCHEN' | 'BAR'; status: string };

export function createPostgresOrderRepository(pool: pg.Pool, tokenSecret = 'luminex-local-development-secret'): OrderRepository {
  async function transaction<T>(subject: string, key: string, command: string, inputJson: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const identity = replayIdentity('order', subject, key);
    const fingerprint = commandFingerprint(command, inputJson);

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [identity]);
      const previous = await client.query<{ command: string; response: T }>('SELECT command,response FROM guest_idempotency_records WHERE idempotency_key=$1', [identity]);

      if (previous.rows[0]) {
        assert(previous.rows[0].command === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);
        await client.query('COMMIT');

        return previous.rows[0].response;
      }

      const result = await work(client);
      await client.query('INSERT INTO guest_idempotency_records(idempotency_key,command,response) VALUES($1,$2,$3)', [identity, fingerprint, JSON.stringify(result)]);
      await client.query('COMMIT');

      return result;
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }

  async function resourceBranch(resource: 'orders' | 'foh_requests', id: string) {
    const row = await pool.query<{ branch_id: string }>(`SELECT branch_id FROM ${resource} WHERE id=$1`, [id]);
    assert(row.rows[0], 'NOT_FOUND', 'Không tìm thấy dữ liệu món', 404);

    return row.rows[0].branch_id;
  }

  async function readOrder(client: pg.PoolClient, id: string): Promise<Order> {
    const found = await client.query<OrderRow>('SELECT id,branch_id,service_session_id,status,round_number,course_policy FROM orders WHERE id=$1', [id]);
    assert(found.rowCount, 'NOT_FOUND', 'Order not found', 404);
    const lines = await client.query<{ menu_item_id: string; item_name: string; unit_price: string; currency: string; quantity: number; modifiers: string[]; allergen_note: string | null; guest_note: string | null; station_code: 'KITCHEN' | 'BAR' }>('SELECT menu_item_id,item_name,unit_price,currency,quantity,modifiers,allergen_note,guest_note,station_code FROM order_lines WHERE order_id=$1 ORDER BY id', [id]);
    const row = found.rows[0];

    return { id: row.id, branchId: row.branch_id, serviceSessionId: row.service_session_id, status: row.status, roundNumber: row.round_number, coursePolicy: row.course_policy, lines: lines.rows.map((line) => ({ menuItemId: line.menu_item_id, quantity: line.quantity, modifierOptionIds: line.modifiers, allergenNote: line.allergen_note ?? undefined, guestNote: line.guest_note ?? undefined, itemName: line.item_name, unitPrice: Number(line.unit_price), currency: line.currency, stationCode: line.station_code })) };
  }

  async function assertSessionOrdering(client: pg.PoolClient, sessionId: string, branchId: string) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`billing:${branchId}`]);

    const period = await client.query(
      `SELECT 1 FROM billing_day_closes closed JOIN branches b ON b.id=closed.branch_id
       WHERE closed.branch_id=$1 AND closed.business_date=(now() AT TIME ZONE b.timezone)::date
         AND (closed.scope='BRANCH' OR closed.scope=(
           SELECT CASE WHEN count(*)=1 THEN min(id) END FROM shifts
           WHERE branch_id=b.id AND status='OPEN' AND now()>=starts_at AND now()<ends_at))`, [branchId]
    );

    assert(!period.rowCount, 'PERIOD_CLOSED', 'Kỳ vận hành đã chốt', 409);
    const session = await client.query<{ status: string }>('SELECT status FROM service_sessions WHERE id=$1 AND branch_id=$2 FOR UPDATE', [sessionId, branchId]);
    assert(session.rows[0]?.status === 'ACTIVE', 'CONFLICT', 'Phiên phục vụ đã kết thúc', 409);
    const bill = await client.query("SELECT 1 FROM bills WHERE session_id=$1 AND status <> 'VOIDED'", [sessionId]);
    assert(!bill.rowCount, 'CONFLICT', 'Bàn đã mở bill. Liên hệ thu ngân để xử lý món gọi thêm.', 409);
  }

  async function writeLines(client: pg.PoolClient, orderId: string, branchId: string, lines: import('./types.js').OrderLineInput[]) {
    assert(lines.length > 0, 'VALIDATION_ERROR', 'At least one order line is required');
    const menu = await requireAvailableMenu(client, branchId, lines.map((line) => line.menuItemId));

    for (const line of lines) {
      assert(Number.isInteger(line.quantity) && line.quantity > 0, 'VALIDATION_ERROR', 'Quantity must be a positive integer');
      const modifierIds = [...new Set(line.modifierOptionIds ?? [])];
      const selected = menu.get(line.menuItemId);
      assert(selected, 'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409);
      let price = selected.price;

      if (modifierIds.length) {
        const pricing = await client.query<{ count: number; price: string }>(
          `SELECT count(*)::int AS count, ($3::numeric + COALESCE(sum(mo.price_delta),0))::text AS price
           FROM modifier_options mo JOIN modifier_groups mg ON mg.id=mo.modifier_group_id
           WHERE mg.menu_item_id=$1 AND mo.id=ANY($2::text[])`, [line.menuItemId, modifierIds, price]
        );

        assert(pricing.rows[0].count === modifierIds.length, 'VALIDATION_ERROR', 'Modifier does not belong to this menu item');
        price = pricing.rows[0].price;
      }

      await client.query('INSERT INTO order_lines(id,order_id,menu_item_id,item_name,unit_price,currency,quantity,modifiers,allergen_note,guest_note,station_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [`order_line_${randomUUID()}`, orderId, selected.id, selected.name, price, selected.currency, line.quantity, JSON.stringify(modifierIds), line.allergenNote?.trim() || null, line.guestNote?.trim() || null, selected.station_code]);
    }
  }

  async function requireAvailableMenu(client: pg.PoolClient, branchId: string, menuItemIds: string[]) {
    const ids = [...new Set(menuItemIds)];

    const menu = await client.query<ItemRow>(
      `SELECT mi.id,mi.name,mi.price,mi.currency,mi.station_code,mi.status
       FROM menu_items mi JOIN branches b ON b.restaurant_id=mi.restaurant_id
       WHERE b.id=$1 AND mi.id=ANY($2::text[]) ORDER BY mi.id FOR SHARE OF mi`, [branchId, ids]
    );
    // Read branch overrides after obtaining the same item lock used by availability commands.

    const soldOut = await client.query(
      'SELECT 1 FROM branch_menu_availability WHERE branch_id=$1 AND menu_item_id=ANY($2::text[]) AND status=\'SOLD_OUT\' LIMIT 1',
      [branchId, ids]
    );

    assert(menu.rows.length === ids.length && menu.rows.every((item) => item.status === 'PUBLISHED') && !soldOut.rowCount,
      'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409);

    return new Map(menu.rows.map((item) => [item.id, item]));
  }

  type TableQr = { branch_id: string; qr_token_version: number; session_id: string | null };

  function authorizeQrAdmin(actor: Parameters<OrderRepository['issueTableToken']>[0], branchId: string) {
    assert(branchAccess(actor, branchId).roles.some((role) => role === 'ADMIN' || role === 'OWNER'),
      'FORBIDDEN', 'Cần quyền quản trị tại chi nhánh', 403);
  }

  async function readTableQr(executor: Pick<pg.Pool, 'query'>, tableId: string, lock = false) {
    const result = await executor.query<TableQr>(
      `SELECT area.branch_id, t.qr_token_version, session.id AS session_id
       FROM restaurant_tables t JOIN areas area ON area.id = t.area_id
       LEFT JOIN service_sessions session ON session.table_id = t.id AND session.branch_id = area.branch_id AND session.status = 'ACTIVE'
       WHERE t.id = $1 ${lock ? 'FOR UPDATE OF t' : ''}`, [tableId]
    );

    assert(result.rows[0], 'NOT_FOUND', 'Không tìm thấy bàn', 404);

    return result.rows[0];
  }

  function signTableQr(tableId: string, table: TableQr, expiresAt: number) {
    assert(table.session_id, 'CONFLICT', 'Cần xếp khách trước khi tạo mã QR', 409);

    const token = issueTableToken({ tableId, branchId: table.branch_id, version: table.qr_token_version,
      sessionId: table.session_id, expiresAt }, tokenSecret);

    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  return {
    async branchMenuAvailability(actor, branchId) {
      const { canManage, roles } = menuAvailabilityAccess(actor, branchId);

      const result = await pool.query<{
        menu_item_id: string; item_name: string; station_code: BranchMenuAvailabilityItem['stationCode'];
        status: BranchMenuAvailabilityItem['status']; ticket_id: string; reason: string; updated_at: Date;
      }>(`SELECT a.menu_item_id, mi.name AS item_name, ticket.station_code, a.status, a.ticket_id, a.reason, a.updated_at
           FROM branch_menu_availability a JOIN menu_items mi ON mi.id=a.menu_item_id
           JOIN ticket_snapshots ticket ON ticket.id=a.ticket_id AND ticket.branch_id=a.branch_id
           WHERE a.branch_id=$1 AND a.status IN ('PENDING', 'SOLD_OUT') ORDER BY a.updated_at DESC, a.menu_item_id`, [branchId]);

      const postSendRejection = canManage ? (await pool.query<{ rejected: number; sent: number }>(
        `SELECT COALESCE(sum(jsonb_array_length(ticket.snapshot->'lines')) FILTER (WHERE ticket.status='REJECTED'), 0)::int AS rejected,
                COALESCE(sum(jsonb_array_length(ticket.snapshot->'lines')), 0)::int AS sent
         FROM branches b JOIN ticket_snapshots ticket ON ticket.branch_id=b.id
         WHERE b.id=$1 AND ticket.created_at >= date_trunc('day', now(), b.timezone)`, [branchId]
      )).rows[0] : null;

      return {
        unavailableItemIds: result.rows.filter((row) => row.status === 'SOLD_OUT').map((row) => row.menu_item_id),
        canManage,
        items: result.rows.filter((row) => canManage || roles.includes(row.station_code)).map((row) => ({
          menuItemId: row.menu_item_id, itemName: row.item_name, stationCode: row.station_code,
          status: row.status, ticketId: row.ticket_id, reason: row.reason, updatedAt: row.updated_at.toISOString()
        })),
        postSendRejection,
        asOf: new Date().toISOString()
      };
    },
    async commandMenuAvailability(actor, branchId, menuItemId, command, reason, key, requestId) {
      authorizeMenuAvailability(actor, branchId);

      return transaction(actor.id, key, 'BRANCH_MENU_AVAILABILITY', JSON.stringify([branchId, menuItemId, command, reason]), async (client) => {
        const item = await client.query(
          `SELECT mi.id FROM menu_items mi JOIN branches b ON b.restaurant_id=mi.restaurant_id
           WHERE mi.id=$1 AND b.id=$2 FOR NO KEY UPDATE OF mi`, [menuItemId, branchId]
        );

        assert(item.rowCount, 'NOT_FOUND', 'Không tìm thấy món tại chi nhánh.', 404);

        const current = await client.query<{ status: 'PENDING' | 'SOLD_OUT' | 'AVAILABLE' }>(
          'SELECT status FROM branch_menu_availability WHERE branch_id=$1 AND menu_item_id=$2 FOR UPDATE', [branchId, menuItemId]
        );

        const status = menuAvailabilityTransition(current.rows[0]?.status, command);
        await client.query(
          'UPDATE branch_menu_availability SET status=$3, reason=$4, updated_at=now() WHERE branch_id=$1 AND menu_item_id=$2',
          [branchId, menuItemId, status, reason]
        );
        const action = { suspend: 'BRANCH_MENU_SUSPENDED', resume: 'BRANCH_MENU_RESUMED', dismiss: 'BRANCH_MENU_SHORTAGE_DISMISSED' }[command];

        await client.query(
          `INSERT INTO audit_logs(branch_id, actor_id, action, entity_type, entity_id, request_id, reason)
           VALUES ($1, $2, $3, 'MENU_ITEM', $4, $5, $6)`, [branchId, actor.id, action, menuItemId, requestId, reason]
        );

        return { status };
      });
    },
    async createDraft(actor, input, key, requestId) {
      assertPermission(actor, 'queue:write', input.branchId);

      return transaction(actor.id, key, 'ORDER_DRAFT', JSON.stringify(input), async (client) => {
        await assertSessionOrdering(client, input.serviceSessionId, input.branchId);
        const orderId = `order_${randomUUID()}`;
        const round = await client.query<{ value: string }>('SELECT COALESCE(MAX(round_number),0)::text AS value FROM orders WHERE service_session_id=$1', [input.serviceSessionId]);
        await client.query('INSERT INTO orders(id,branch_id,service_session_id,round_number,course_policy,created_by) VALUES($1,$2,$3,$4,$5,$6)', [orderId, input.branchId, input.serviceSessionId, Number(round.rows[0].value) + 1, input.coursePolicy, actor.id]);

        await writeLines(client, orderId, input.branchId, input.lines);

        await client.query('INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id) VALUES($1,$2,$3,$4,$5,$6)', [input.branchId, actor.id, 'ORDER_DRAFT', 'ORDER', orderId, requestId]);

        return readOrder(client, orderId);
      });
    },
    async updateDraft(actor, orderId, input, key, requestId) {
      assertPermission(actor, 'queue:write', await resourceBranch('orders', orderId));

      return transaction(actor.id, key, 'ORDER_DRAFT_UPDATE', JSON.stringify([orderId, input]), async (client) => {
        const found = await client.query<OrderRow>('SELECT id,branch_id,service_session_id,status,round_number,course_policy FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
        assert(found.rowCount, 'NOT_FOUND', 'Order not found', 404);
        const order = found.rows[0];
        assertBranchScope(actor, order.branch_id);
        assert(order.status === 'DRAFT', 'CONFLICT', 'Only draft orders can be changed', 409);
        await assertSessionOrdering(client, order.service_session_id, order.branch_id);
        await client.query('DELETE FROM order_lines WHERE order_id=$1 ORDER BY id', [orderId]);
        await writeLines(client, orderId, order.branch_id, input.lines);
        await client.query('UPDATE orders SET course_policy=$2 WHERE id=$1', [orderId, input.coursePolicy]);
        await client.query('INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id) VALUES($1,$2,$3,$4,$5,$6)', [order.branch_id, actor.id, 'ORDER_DRAFT_UPDATED', 'ORDER', orderId, requestId]);

        return readOrder(client, orderId);
      });
    },
    async send(actor, orderId, key, requestId) {
      assertPermission(actor, 'queue:write', await resourceBranch('orders', orderId));

      return transaction(actor.id, key, 'ORDER_SEND', orderId, async (client) => {
        const found = await client.query<OrderRow>('SELECT id,branch_id,service_session_id,status,round_number,course_policy FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
        assert(found.rowCount, 'NOT_FOUND', 'Order not found', 404); assertPermission(actor, 'queue:write', found.rows[0].branch_id); assert(found.rows[0].status === 'DRAFT', 'CONFLICT', 'Only draft orders can be sent', 409);
        await assertSessionOrdering(client, found.rows[0].service_session_id, found.rows[0].branch_id);
        const lines = await client.query<{ menu_item_id: string; item_name: string; quantity: number; modifiers: string[]; allergen_note: string | null; guest_note: string | null; station_code: 'KITCHEN' | 'BAR' }>('SELECT menu_item_id,item_name,quantity,modifiers,allergen_note,guest_note,station_code FROM order_lines WHERE order_id=$1 ORDER BY id', [orderId]);
        assert(lines.rowCount, 'CONFLICT', 'Order has no lines', 409);
        await requireAvailableMenu(client, found.rows[0].branch_id, lines.rows.map((line) => line.menu_item_id));
        await snapshotOrderRecipes(client, orderId);
        await client.query('UPDATE orders SET status=$2,sent_at=now() WHERE id=$1', [orderId, 'SENT']);

        const sessionTable = await client.query<{ table_label: string }>('SELECT t.label AS table_label FROM service_sessions ss JOIN restaurant_tables t ON t.id=ss.table_id WHERE ss.id=$1', [found.rows[0].service_session_id]);
        const tableLabel = sessionTable.rows[0]?.table_label ?? 'Bàn';

        const modifierIds = [...new Set(lines.rows.flatMap((line) => line.modifiers))];

        const options = modifierIds.length
          ? (await client.query<{ id: string; label: string }>('SELECT id, label FROM modifier_options WHERE id = ANY($1::text[])', [modifierIds])).rows
          : [];

        const modifierLabels = new Map(options.map((option) => [option.id, option.label]));

        for (const stationCode of ['KITCHEN', 'BAR'] as const) {
          const stationLines = lines.rows.filter((line) => line.station_code === stationCode).map((line) => ({
            menuItemId: line.menu_item_id, itemName: line.item_name, quantity: line.quantity, stationCode,
            modifierOptionIds: line.modifiers, modifierLabels: line.modifiers.map((id) => modifierLabels.get(id) ?? id),
            allergenNote: line.allergen_note ?? undefined, guestNote: line.guest_note ?? undefined
          }));

          if (!stationLines.length) continue;
          await client.query('INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,snapshot) VALUES($1,$2,$3,$4,$5)', [`ticket_${randomUUID()}`, orderId, found.rows[0].branch_id, stationCode, JSON.stringify({ orderId, serviceSessionId: found.rows[0].service_session_id, tableLabel, roundNumber: found.rows[0].round_number, coursePolicy: found.rows[0].course_policy, stationCode, lines: stationLines })]);
        }

        await client.query('INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id) VALUES($1,$2,$3,$4,$5,$6)', [found.rows[0].branch_id, actor.id, 'ORDER_SENT', 'ORDER', orderId, requestId]);

        return readOrder(client, orderId);
      });
    }
    ,
    async issueTableToken(actor, tableId) {
      const table = await readTableQr(pool, tableId);
      assertPermission(actor, 'queue:write', table.branch_id);

      return signTableQr(tableId, table, Date.now() + 8 * 60 * 60_000);
    },
    async changeTableToken(actor, tableId, action, reason, key, requestId) {
      const table = await readTableQr(pool, tableId);
      authorizeQrAdmin(actor, table.branch_id);

      const changed = await transaction(actor.id, key, 'TABLE_QR_' + action, JSON.stringify([tableId, reason]), async (client) => {
        const current = await readTableQr(client, tableId, true);
        authorizeQrAdmin(actor, current.branch_id);
        assert(action !== 'rotate' || current.session_id, 'CONFLICT', 'Cần xếp khách trước khi tạo mã QR', 409);

        const updated = await client.query<{ qr_token_version: number }>(
          'UPDATE restaurant_tables SET qr_token_version = qr_token_version + 1 WHERE id = $1 RETURNING qr_token_version', [tableId]
        );

        await client.query(
          `INSERT INTO audit_logs(branch_id, actor_id, action, entity_type, entity_id, request_id, reason)
           VALUES($1,$2,$3,'TABLE',$4,$5,$6)`, [current.branch_id, actor.id, 'TABLE_QR_' + action.toUpperCase(), tableId, requestId, reason]
        );

        return { table: { ...current, qr_token_version: updated.rows[0].qr_token_version }, expiresAt: Date.now() + 8 * 60 * 60_000 };
      });

      if (action === 'revoke') return { revoked: true };

      return { ...signTableQr(tableId, changed.table, changed.expiresAt), revoked: false };
    },
    async guestServiceStatus(token) {
      const payload = verifyTableToken(token, tokenSecret);
      assert(payload.sessionId, 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      const result = await pool.query<{ round_number: number | null; tickets: TicketStatus[] }>(
        `SELECT recent.round_number, array_remove(array_agg(ticket.status), NULL) AS tickets
         FROM service_sessions session
         JOIN restaurant_tables t ON t.id = session.table_id
         LEFT JOIN LATERAL (
           SELECT id, round_number FROM orders
           WHERE service_session_id = session.id AND branch_id = session.branch_id AND status = 'SENT'
           ORDER BY round_number DESC LIMIT 20
         ) recent ON true
         LEFT JOIN ticket_snapshots ticket ON ticket.order_id = recent.id AND ticket.branch_id = session.branch_id
         WHERE session.id = $1 AND session.table_id = $2 AND session.branch_id = $3
           AND session.status = 'ACTIVE' AND t.qr_token_version = $4
         GROUP BY recent.round_number ORDER BY recent.round_number DESC`,
        [payload.sessionId, payload.tableId, payload.branchId, payload.version]
      );

      assert(result.rowCount, 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      return {
        asOf: new Date().toISOString(),
        rounds: result.rows.flatMap((row) => row.round_number === null
          ? [] : [{ number: row.round_number, status: guestRoundStatus(row.tickets) }])
      };
    },

    async guestMenu(token) {
      const payload = verifyTableToken(token, tokenSecret);
      assert(payload.sessionId, 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      const table = await pool.query<{ id: string; label: string }>(
        `SELECT t.id, t.label FROM service_sessions session
         JOIN restaurant_tables t ON t.id = session.table_id
         WHERE session.id=$1 AND t.id=$2 AND session.branch_id=$3
           AND session.status='ACTIVE' AND t.qr_token_version=$4`,
        [payload.sessionId, payload.tableId, payload.branchId, payload.version]
      );

      assert(table.rows[0], 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      const items = await pool.query<{ id: string; name: string; description: string; price: string; currency: string; allergen_codes: string[]; station_code: 'KITCHEN' | 'BAR'; available: boolean }>(
        `SELECT mi.id, mi.name, mi.description, mi.price, mi.currency, mi.allergen_codes, mi.station_code, sold_out.menu_item_id IS NULL AS available
         FROM menu_items mi JOIN branches b ON b.restaurant_id=mi.restaurant_id
         LEFT JOIN branch_menu_availability sold_out ON sold_out.branch_id=b.id AND sold_out.menu_item_id=mi.id AND sold_out.status='SOLD_OUT'
         WHERE b.id=$1 AND mi.status='PUBLISHED' ORDER BY mi.name`, [payload.branchId]
      );

      return { branchId: payload.branchId, tableId: payload.tableId, tableLabel: table.rows[0].label, serviceSessionId: payload.sessionId, items: items.rows.map((item) => ({ id: item.id, name: item.name, description: item.description, price: Number(item.price), currency: item.currency, allergenCodes: item.allergen_codes, stationCode: item.station_code, available: item.available })) };
    },
    async submitGuestRequest(token, lines, key) {
      assert(lines.length > 0, 'VALIDATION_ERROR', 'At least one request line is required');
      const claims = verifyTableToken(token, tokenSecret);
      const guest = await this.guestMenu(token);

      return transaction(`guest:${guest.serviceSessionId}`, key, 'GUEST_ADD_ON', JSON.stringify(lines), async (client) => {
        await assertSessionOrdering(client, guest.serviceSessionId, guest.branchId);

        const table = await client.query(
          `SELECT 1 FROM restaurant_tables t JOIN service_sessions session ON session.table_id = t.id
           WHERE t.id=$1 AND t.qr_token_version=$2 AND session.id=$3 AND session.status='ACTIVE'
           FOR SHARE OF t`, [claims.tableId, claims.version, guest.serviceSessionId]
        );

        assert(table.rowCount, 'UNAUTHENTICATED', 'Table QR is invalid', 401);
        await requireAvailableMenu(client, guest.branchId, lines.map((line) => line.menuItemId));
        const id = `request_${randomUUID()}`;
        const created = await client.query<{ id: string; branch_id: string; service_session_id: string; status: 'SUBMITTED'; payload: { lines: import('./types.js').OrderLineInput[] }; created_at: Date }>('INSERT INTO foh_requests(id,branch_id,service_session_id,payload) VALUES($1,$2,$3,$4) RETURNING id,branch_id,service_session_id,status,payload,created_at', [id, guest.branchId, guest.serviceSessionId, JSON.stringify({ lines })]);
        const row = created.rows[0];

        return { id: row.id, branchId: row.branch_id, serviceSessionId: row.service_session_id, status: row.status, lines: row.payload.lines, createdAt: row.created_at.toISOString() };
      });
    },
    async listRequests(actor, branchId) {
      assertPermission(actor, 'queue:read', branchId);
      const rows = await pool.query<{ id: string; branch_id: string; service_session_id: string; status: 'SUBMITTED' | 'ACKNOWLEDGED' | 'REJECTED' | 'COMPLETED'; payload: { lines: import('./types.js').OrderLineInput[] }; order_id: string | null; created_at: Date }>('SELECT id,branch_id,service_session_id,status,payload,order_id,created_at FROM foh_requests WHERE branch_id=$1 ORDER BY created_at DESC', [branchId]);

      return rows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, serviceSessionId: row.service_session_id, status: row.status, lines: row.payload.lines, orderId: row.order_id ?? undefined, createdAt: row.created_at.toISOString() }));
    },
    async commandRequest(actor, requestId, command, key, auditRequestId) {
      assertPermission(actor, 'queue:write', await resourceBranch('foh_requests', requestId));

      return transaction(actor.id, key, `FOH_REQUEST_${command.toUpperCase()}`, requestId, async (client) => {
        const found = await client.query<{ id: string; branch_id: string; service_session_id: string; status: 'SUBMITTED' | 'ACKNOWLEDGED' | 'REJECTED' | 'COMPLETED'; payload: { lines: import('./types.js').OrderLineInput[] }; order_id: string | null; created_at: Date }>('SELECT id,branch_id,service_session_id,status,payload,order_id,created_at FROM foh_requests WHERE id=$1 FOR UPDATE', [requestId]);
        assert(found.rowCount, 'NOT_FOUND', 'FOH request not found', 404); const current = found.rows[0]; assertBranchScope(actor, current.branch_id);
        const status = command === 'acknowledge' ? 'ACKNOWLEDGED' : command === 'reject' ? 'REJECTED' : 'COMPLETED';
        assert(current.status === 'SUBMITTED' || current.status === 'ACKNOWLEDGED' && command === 'complete', 'CONFLICT', 'Request cannot transition', 409);
        let orderId = current.order_id;

        if (command === 'acknowledge') {
          await assertSessionOrdering(client, current.service_session_id, current.branch_id);
          const session = await client.query<{ status: string; branch_id: string }>('SELECT status,branch_id FROM service_sessions WHERE id=$1 FOR UPDATE', [current.service_session_id]);
          assert(session.rowCount && session.rows[0].status === 'ACTIVE' && session.rows[0].branch_id === current.branch_id, 'CONFLICT', 'Table session is no longer active', 409);
          orderId = `order_${randomUUID()}`;
          const round = await client.query<{ value: string }>('SELECT COALESCE(MAX(round_number),0)::text AS value FROM orders WHERE service_session_id=$1', [current.service_session_id]);
          await client.query('INSERT INTO orders(id,branch_id,service_session_id,round_number,course_policy,created_by) VALUES($1,$2,$3,$4,$5,$6)', [orderId, current.branch_id, current.service_session_id, Number(round.rows[0].value) + 1, 'AS_READY', actor.id]);
          await writeLines(client, orderId, current.branch_id, current.payload.lines);
        }

        const updated = await client.query<{ id: string; branch_id: string; service_session_id: string; status: typeof status; payload: { lines: import('./types.js').OrderLineInput[] }; order_id: string | null; created_at: Date }>('UPDATE foh_requests SET status=$2,order_id=COALESCE($3,order_id),acknowledged_by=CASE WHEN $2=$4 THEN $5 ELSE acknowledged_by END,acknowledged_at=CASE WHEN $2=$4 THEN now() ELSE acknowledged_at END WHERE id=$1 RETURNING id,branch_id,service_session_id,status,payload,order_id,created_at', [requestId, status, orderId, 'ACKNOWLEDGED', actor.id]);
        await client.query('INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id) VALUES($1,$2,$3,$4,$5,$6)', [current.branch_id, actor.id, `FOH_REQUEST_${command.toUpperCase()}`, 'FOH_REQUEST', requestId, auditRequestId]);
        const row = updated.rows[0];

        return { id: row.id, branchId: row.branch_id, serviceSessionId: row.service_session_id, status: row.status, lines: row.payload.lines, orderId: row.order_id ?? undefined, createdAt: row.created_at.toISOString() };
      });
    }
  };
}
