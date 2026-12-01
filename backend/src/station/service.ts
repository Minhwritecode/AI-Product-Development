import { assert, assertPermission, branchAccess } from '../platform/errors.js';
import type { Actor } from '../platform/types.js';
import type { StationCode, StationCommand, StationTicket } from './types.js';

export function assertStationAccess(actor: Actor, scope: StationCode | 'SERVING', write = false, branchId?: string): void {
  const roles = branchId ? branchAccess(actor, branchId).roles : actor.roles;

  if (roles.some((role) => role === 'OWNER' || role === 'ADMIN' || role === 'MANAGER')) {
    assertPermission(actor, write ? 'queue:write' : 'queue:read', branchId);

    return;
  }

  assert(roles.includes(scope === 'SERVING' ? 'SERVER' : scope), 'FORBIDDEN', 'Station role required', 403);
}

const transitions = {
  accept: ['NEW'],
  start: ['NEW', 'ACCEPTED', 'DELAYED'],
  ready: ['ACCEPTED', 'PREPARING'],
  delay: ['NEW', 'ACCEPTED', 'PREPARING'],
  shortage: ['NEW', 'ACCEPTED', 'PREPARING', 'DELAYED'],
  reject: ['NEW', 'ACCEPTED', 'PREPARING', 'DELAYED'],
  handover: ['ACCEPTED', 'PREPARING', 'DELAYED'],
  'pick-up': ['READY'],
  serve: ['READY', 'PICKED_UP']
} satisfies Record<StationCommand['action'], StationTicket['status'][]>;

export function servingCommand(command: StationCommand): boolean {
  return command.action === 'pick-up' || command.action === 'serve';
}

function outstanding(ticket: StationTicket): boolean {
  return !['REJECTED', 'CANCELLED', 'SERVED'].includes(ticket.status);
}

export function servingTickets(tickets: StationTicket[]): StationTicket[] {
  const pendingByOrder = new Map<string, StationCode[]>();

  for (const ticket of tickets) {
    if (ticket.coursePolicy !== 'SERVE_TOGETHER' || !outstanding(ticket) || ['READY', 'PICKED_UP'].includes(ticket.status)) continue;
    const stations = pendingByOrder.get(ticket.orderId) ?? [];
    stations.push(ticket.stationCode);
    pendingByOrder.set(ticket.orderId, stations);
  }

  return tickets.flatMap((ticket) => ['READY', 'PICKED_UP', 'DELAYED', 'REJECTED'].includes(ticket.status)
    ? [{ ...ticket, waitingFor: pendingByOrder.get(ticket.orderId) ?? [] }]
    : []);
}

export function applyStationCommand(
  ticket: StationTicket, round: StationTicket[], command: StationCommand, actor: Actor,
  now: string, recipient?: { id: string; name: string }
): StationTicket[] {
  const allowed: readonly StationTicket['status'][] = transitions[command.action];
  assert(allowed.includes(ticket.status), 'CONFLICT', `Cannot ${command.action} ticket in status ${ticket.status}`, 409);

  if (command.action === 'pick-up' || command.action === 'serve') {
    const group = ticket.coursePolicy === 'SERVE_TOGETHER' ? round.filter(outstanding) : [ticket];
    assert(group.every((item) => item.status === 'READY' || item.status === 'PICKED_UP'), 'GROUP_NOT_READY', 'Các món trong lượt chưa sẵn sàng', 409);

    if (command.action === 'pick-up') {
      return group.filter((item) => item.status === 'READY').map((item) => ({
        ...item, status: 'PICKED_UP', pickedUpBy: actor.id, pickedUpAt: now
      }));
    }

    return group.map((item) => ({
      ...item, status: 'SERVED', pickedUpBy: item.pickedUpBy ?? actor.id, pickedUpAt: item.pickedUpAt ?? now,
      servedBy: actor.id, servedAt: now
    }));
  }

  if (command.action === 'accept') return [{ ...ticket, status: 'ACCEPTED', acceptedBy: actor.id, acceptedAt: now }];

  if (command.action === 'start') return [{ ...ticket, status: 'PREPARING', preparedBy: actor.id, preparedAt: ticket.preparedAt ?? now }];

  if (command.action === 'ready') return [{ ...ticket, status: 'READY', readyAt: now, preparedBy: ticket.preparedBy ?? actor.id, preparedAt: ticket.preparedAt ?? now }];

  assert('reason' in command, 'VALIDATION_ERROR', 'Reason is required', 422);
  const reason = command.reason.trim();
  assert(reason.length > 0 && reason.length <= 200, 'VALIDATION_ERROR', 'Nhập lý do từ 1 đến 200 ký tự', 422);

  if (command.action === 'handover') {
    assert(recipient, 'VALIDATION_ERROR', 'Người nhận cần có phân công hợp lệ tại trạm', 422);
    assert(ticket.handover?.recipientId !== recipient.id, 'CONFLICT', 'Nhân viên này đang phụ trách phiếu', 409);

    return [{ ...ticket, handover: { recipientId: recipient.id, recipientName: recipient.name, actorId: actor.id, at: now, reason } }];
  }

  if (command.action === 'reject') return [{ ...ticket, status: 'REJECTED', rejectedAt: now, rejectReason: reason }];

  if (command.action === 'shortage') {
    const line = ticket.lines[command.lineIndex];
    assert(line && command.quantity <= line.quantity && command.quantity > 0 && Number.isInteger(command.quantity), 'VALIDATION_ERROR', 'Số lượng thiếu phải nằm trong số lượng của dòng món', 422);

    return [{
      ...ticket, status: 'DELAYED', delayedAt: now, delayReason: reason,
      shortage: { lineIndex: command.lineIndex, quantity: command.quantity, reason, actorId: actor.id, at: now }
    }];
  }

  return [{ ...ticket, status: 'DELAYED', delayedAt: now, delayReason: reason }];
}

export const auditActions: Record<StationCommand['action'], string> = {
  accept: 'TICKET_ACCEPTED',
  start: 'TICKET_PREPARING',
  ready: 'TICKET_READY',
  delay: 'TICKET_DELAYED',
  shortage: 'TICKET_SHORTAGE',
  reject: 'TICKET_REJECTED',
  handover: 'TICKET_HANDED_OVER',
  'pick-up': 'TICKET_PICKED_UP',
  serve: 'TICKET_SERVED'
};
