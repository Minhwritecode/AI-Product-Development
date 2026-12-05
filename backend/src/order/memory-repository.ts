import { randomUUID } from 'node:crypto';
import { assert, assertBranchScope, assertPermission, branchAccess } from '../platform/errors.js';
import type { Order, OrderRepository } from './types.js';
import type { StationRepository } from '../station/types.js';
import { guestRoundStatus } from './guest-status.js';
import { issueTableToken, verifyTableToken } from './table-token.js';
import { authorizeMenuAvailability, menuAvailabilityAccess, menuAvailabilityTransition, type BranchMenuAvailabilityItem } from './branch-availability.js';

export function createMemoryOrderRepository(station?: StationRepository): OrderRepository {
  const orders = new Map<string, Order>();
  const replay = new Map<string, Order>();
  const menu = new Map([['item_chicken', { itemName: 'Gà nướng thảo mộc', unitPrice: 185000, currency: 'VND', stationCode: 'KITCHEN' as const, status: 'PUBLISHED' }], ['item_coffee', { itemName: 'Cà phê sữa', unitPrice: 55000, currency: 'VND', stationCode: 'BAR' as const, status: 'PUBLISHED' }]]);
  const requests = new Map<string, { id: string; branchId: string; serviceSessionId: string; status: 'SUBMITTED' | 'ACKNOWLEDGED' | 'REJECTED' | 'COMPLETED'; lines: import('./types.js').OrderLineInput[]; orderId?: string; createdAt: string }>();
  const qrCommands = new Map<string, { action: string; reason: string; response: { token?: string; expiresAt?: string; revoked: boolean } }>();
  const table = { id: 'table_02', branchId: 'branch_central', label: 'T02', version: 1, serviceSessionId: 'service_demo' };
  const secret = 'luminex-local-development-secret';
  const availability = new Map<string, BranchMenuAvailabilityItem>();
  const availabilityReplay = new Map<string, { fingerprint: string; status: 'SOLD_OUT' | 'AVAILABLE' }>();
  const shortageCursor = new Map<string, number>();

  function availabilityKey(branchId: string, itemId: string) {
    return JSON.stringify([branchId, itemId]);
  }

  function syncShortages(branchId: string) {
    const reports = station?.readLocalShortageReports?.(branchId) ?? [];
    const firstNew = shortageCursor.get(branchId) ?? 0;

    for (const report of reports.slice(firstNew)) {
      if (!report.shortage) continue;
      const line = report.lines[report.shortage.lineIndex];
      const key = availabilityKey(branchId, line.menuItemId);

      if (availability.get(key)?.status !== 'SOLD_OUT') availability.set(key, {
        menuItemId: line.menuItemId, itemName: line.itemName, stationCode: report.stationCode, status: 'PENDING',
        ticketId: report.id, reason: report.shortage.reason, updatedAt: report.shortage.at
      });
    }

    shortageCursor.set(branchId, reports.length);
  }

  function available(branchId: string, itemId: string) {
    return availability.get(availabilityKey(branchId, itemId))?.status !== 'SOLD_OUT';
  }

  return {
    async branchMenuAvailability(actor, branchId) {
      const { canManage, roles } = menuAvailabilityAccess(actor, branchId);
      syncShortages(branchId);

      const rows = [...menu.keys()].flatMap((itemId) => {
        const record = availability.get(availabilityKey(branchId, itemId));

        return record ? [record] : [];
      });

      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });
      const today = day.format(new Date());
      const tickets = station?.readLocalBranchTickets?.(branchId).filter((ticket) => day.format(new Date(ticket.createdAt)) === today) ?? [];

      return {
        unavailableItemIds: rows.flatMap((item) => item.status === 'SOLD_OUT' ? [item.menuItemId] : []),
        canManage,
        items: rows.filter((item) => canManage || roles.includes(item.stationCode)),
        postSendRejection: canManage ? {
          sent: tickets.reduce((count, ticket) => count + ticket.lines.length, 0),
          rejected: tickets.filter((ticket) => ticket.status === 'REJECTED').reduce((count, ticket) => count + ticket.lines.length, 0)
        } : null,
        asOf: new Date().toISOString()
      };
    },
    async commandMenuAvailability(actor, branchId, menuItemId, command, reason, key) {
      authorizeMenuAvailability(actor, branchId);
      const identity = JSON.stringify([actor.id, key]);
      const fingerprint = JSON.stringify([branchId, menuItemId, command, reason]);
      const replayed = availabilityReplay.get(identity);

      if (replayed) {
        assert(replayed.fingerprint === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

        return { status: replayed.status };
      }

      syncShortages(branchId);
      const itemKey = availabilityKey(branchId, menuItemId);
      const item = availability.get(itemKey);
      const status = menuAvailabilityTransition(item?.status, command);
      assert(item, 'NOT_FOUND', 'Không tìm thấy báo thiếu.', 404);

      if (status === 'AVAILABLE') availability.delete(itemKey);
      else availability.set(itemKey, { ...item, status, reason, updatedAt: new Date().toISOString() });
      availabilityReplay.set(identity, { fingerprint, status });

      return { status };
    },
    async createDraft(actor, input, key) {
      assertPermission(actor, 'queue:write'); assertBranchScope(actor, input.branchId); const prior = replay.get(key);

 if (prior) return prior;
      assert(input.lines.length > 0, 'VALIDATION_ERROR', 'At least one order line is required');

      const lines = input.lines.map((line) => {
        const item = menu.get(line.menuItemId);
        assert(item?.status === 'PUBLISHED' && available(input.branchId, line.menuItemId), 'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409);
        assert(line.quantity > 0, 'VALIDATION_ERROR', 'Quantity must be positive');

        return { ...line, itemName: item.itemName, unitPrice: item.unitPrice, currency: item.currency, stationCode: item.stationCode };
      });

      const order: Order = { id: `order_${randomUUID()}`, branchId: input.branchId, serviceSessionId: input.serviceSessionId, status: 'DRAFT', roundNumber: 1 + [...orders.values()].filter((item) => item.serviceSessionId === input.serviceSessionId).length, coursePolicy: input.coursePolicy, lines };
      orders.set(order.id, order); replay.set(key, order);

 return order;
    },
    async updateDraft(actor, orderId, input, key) {
      assertPermission(actor, 'queue:write'); const prior = replay.get(key);

      if (prior) return prior;
      const order = orders.get(orderId); assert(order, 'NOT_FOUND', 'Order not found', 404); assertBranchScope(actor, order.branchId); assert(order.status === 'DRAFT', 'CONFLICT', 'Only draft orders can be changed', 409);
      assert(input.lines.length > 0, 'VALIDATION_ERROR', 'At least one order line is required');
      order.coursePolicy = input.coursePolicy;
      order.lines = input.lines.map((line) => {
        const item = menu.get(line.menuItemId); assert(item?.status === 'PUBLISHED' && available(order.branchId, line.menuItemId), 'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409); assert(Number.isInteger(line.quantity) && line.quantity > 0, 'VALIDATION_ERROR', 'Quantity must be a positive integer');

        return { ...line, modifierOptionIds: [...new Set(line.modifierOptionIds ?? [])], itemName: item.itemName, unitPrice: item.unitPrice, currency: item.currency, stationCode: item.stationCode };
      });
      replay.set(key, order);

      return order;
    },
    async send(actor, orderId, key) { assertPermission(actor, 'queue:write'); const prior = replay.get(key);

      if (prior) return prior;
      const order = orders.get(orderId);
      assert(order, 'NOT_FOUND', 'Order not found', 404);
      assertBranchScope(actor, order.branchId);
      assert(order.status === 'DRAFT', 'CONFLICT', 'Only draft orders can be sent', 409);
      assert(order.lines.every((line) => available(order.branchId, line.menuItemId)), 'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409);
      order.status = 'SENT';
      replay.set(key, order);

 return order; }
    ,
    async issueTableToken(actor, tableId) {
      assertPermission(actor, 'queue:write'); assertBranchScope(actor, table.branchId); assert(tableId === table.id, 'NOT_FOUND', 'Table not found', 404);
      const expiresAt = new Date(Date.now() + 8 * 60 * 60_000);

      return { token: issueTableToken({ tableId, branchId: table.branchId, version: table.version, sessionId: table.serviceSessionId, expiresAt: expiresAt.getTime() }, secret), expiresAt: expiresAt.toISOString() };
    },
    async changeTableToken(actor, tableId, action, _reason, key) {
      assert(tableId === table.id, 'NOT_FOUND', 'Table not found', 404);
      assert(branchAccess(actor, table.branchId).roles.some((role) => role === 'OWNER' || role === 'ADMIN'), 'FORBIDDEN', 'Branch administrator required', 403);
      const existing = qrCommands.get(actor.id + ':' + key);

      if (existing) {
        assert(existing.action === action && existing.reason === _reason, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

        return existing.response;
      }

      table.version++;
      const expiresAt = new Date(Date.now() + 8 * 60 * 60_000);

      const response = action === 'revoke' ? { revoked: true } : {
        revoked: false, expiresAt: expiresAt.toISOString(),
        token: issueTableToken({ tableId, branchId: table.branchId, version: table.version,
          sessionId: table.serviceSessionId, expiresAt: expiresAt.getTime() }, secret)
      };

      qrCommands.set(actor.id + ':' + key, { action, reason: _reason, response });

      return response;
    },
    async guestServiceStatus(token) {
      const payload = verifyTableToken(token, secret);
      assert(payload.tableId === table.id && payload.branchId === table.branchId && payload.version === table.version &&
        payload.sessionId === table.serviceSessionId, 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      return {
        asOf: new Date().toISOString(),
        rounds: [...orders.values()].filter((order) => order.serviceSessionId === table.serviceSessionId && order.status === 'SENT')
          .slice(-20).reverse().map((order) => ({
            number: order.roundNumber, status: guestRoundStatus(station?.readLocalTicketStatuses?.(order.id) ?? [])
          }))
      };
    },

    async guestMenu(token) {
      const payload = verifyTableToken(token, secret);
      assert(payload.tableId === table.id && payload.branchId === table.branchId && payload.version === table.version && payload.sessionId === table.serviceSessionId, 'UNAUTHENTICATED', 'Table QR is invalid', 401);

      return { branchId: table.branchId, tableId: table.id, tableLabel: table.label, serviceSessionId: table.serviceSessionId, items: [...menu.entries()].map(([id, item]) => ({ id, name: item.itemName, description: '', price: item.unitPrice, currency: item.currency, allergenCodes: [], stationCode: item.stationCode, available: available(table.branchId, id) })) };
    },
    async submitGuestRequest(token, lines) {
      const guest = await this.guestMenu(token); assert(lines.length > 0, 'VALIDATION_ERROR', 'At least one request line is required');
      assert(lines.every((line) => menu.has(line.menuItemId) && available(guest.branchId, line.menuItemId)), 'ITEM_UNAVAILABLE', 'Món đã tạm hết hoặc ngừng bán. Vui lòng chọn món khác.', 409);
      const request = { id: `request_${randomUUID()}`, branchId: guest.branchId, serviceSessionId: guest.serviceSessionId, status: 'SUBMITTED' as const, lines, createdAt: new Date().toISOString() };
      requests.set(request.id, request);

 return request;
    },
    async listRequests(actor, branchId) { assertPermission(actor, 'queue:read'); assertBranchScope(actor, branchId);

 return [...requests.values()].filter((request) => request.branchId === branchId); },
    async commandRequest(actor, requestId, command, key, auditRequestId) {
      assertPermission(actor, 'queue:write');
      const request = requests.get(requestId);
      assert(request, 'NOT_FOUND', 'FOH request not found', 404);
      assertBranchScope(actor, request.branchId);
      assert(request.status === 'SUBMITTED' || command === 'complete' && request.status === 'ACKNOWLEDGED', 'CONFLICT', 'Request cannot transition', 409);

      if (command === 'acknowledge') {
        const order = await this.createDraft(actor, { branchId: request.branchId, serviceSessionId: request.serviceSessionId, coursePolicy: 'AS_READY', lines: request.lines }, `foh-ack:${key}`, auditRequestId);
        request.orderId = order.id;
      }

      request.status = command === 'acknowledge' ? 'ACKNOWLEDGED' : command === 'reject' ? 'REJECTED' : 'COMPLETED';

      return request;
    }
  };
}
