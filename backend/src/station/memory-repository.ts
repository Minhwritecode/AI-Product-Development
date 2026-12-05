import { assert, assertBranchScope } from '../platform/errors.js';
import type { OperationsRepository } from '../operations/types.js';
import { applyStationCommand, assertStationAccess, servingCommand, servingTickets } from './service.js';
import type { StationRepository, StationTicket } from './types.js';

export function createMemoryStationRepository(operations: OperationsRepository): StationRepository {
  const tickets = new Map<string, StationTicket>();
  const replay = new Map<string, { fingerprint: string; result: StationTicket }>();
  const shortageReports: StationTicket[] = [];

  return {
    async listTickets(actor, branchId, stationCode, status) {
      assertStationAccess(actor, stationCode);
      assertBranchScope(actor, branchId);

      return [...tickets.values()].filter((ticket) =>
        ticket.branchId === branchId && ticket.stationCode === stationCode && (!status || ticket.status === status));
    },

    async listRecipients(actor, branchId, stationCode) {
      assertStationAccess(actor, stationCode, true);
      assertBranchScope(actor, branchId);
      const { staff, stationAssignments } = await operations.getStaffWorkspace(actor, branchId);
      const now = Date.now();

      return staff.filter((member) => member.status === 'ACTIVE' && member.email !== actor.email && stationAssignments.some((assignment) =>
        assignment.staffId === member.id && assignment.roleCode === stationCode && assignment.stationCode === stationCode &&
        assignment.status === 'ACTIVE' && Date.parse(assignment.effectiveFrom) <= now &&
        (!assignment.effectiveTo || Date.parse(assignment.effectiveTo) > now)))
        .map((member) => ({ id: member.id, name: member.displayName }));
    },

    async servingQueue(actor, branchId) {
      assertStationAccess(actor, 'SERVING');
      assertBranchScope(actor, branchId);

      return servingTickets([...tickets.values()].filter((ticket) => ticket.branchId === branchId));
    },

    async command(actor, ticketId, command, key) {
      const initial = tickets.get(ticketId);
      assert(initial, 'NOT_FOUND', 'Ticket not found', 404);
      assertBranchScope(actor, initial.branchId);
      assertStationAccess(actor, servingCommand(command) ? 'SERVING' : initial.stationCode, true);

      const recipients = command.action === 'handover' ? await this.listRecipients(actor, initial.branchId, initial.stationCode) : [];
      const replayKey = JSON.stringify([actor.id, key]);
      const fingerprint = JSON.stringify([ticketId, command]);
      const prior = replay.get(replayKey);

      if (prior) {
        assert(prior.fingerprint === fingerprint, 'CONFLICT', 'Idempotency key already used for another command', 409);

        return prior.result;
      }

      const ticket = tickets.get(ticketId) ?? initial;
      const round = [...tickets.values()].filter((item) => item.orderId === ticket.orderId);
      const recipient = command.action === 'handover' ? recipients.find((item) => item.id === command.recipientId) : undefined;
      const updates = applyStationCommand(ticket, round, command, actor, new Date().toISOString(), recipient);

      for (const updated of updates) tickets.set(updated.id, updated);
      const result = tickets.get(ticketId) ?? ticket;

      if (command.action === 'shortage') shortageReports.push(result);
      replay.set(replayKey, { fingerprint, result });

      return result;
    },

    readLocalTicketStatuses(orderId) {
      return [...tickets.values()].flatMap((ticket) => ticket.orderId === orderId ? [ticket.status] : []);
    },

    readLocalBranchTickets(branchId) {
      return [...tickets.values()].filter((ticket) => ticket.branchId === branchId);
    },

    readLocalShortageReports(branchId) {
      return shortageReports.filter((ticket) => ticket.branchId === branchId);
    },

    createTicketDirect(ticket) {
      const key = `${ticket.orderId}:${ticket.stationCode}`;

      if (!tickets.has(key)) tickets.set(key, { ...ticket, id: key });
    }
  };
}
