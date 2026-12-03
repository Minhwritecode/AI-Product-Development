import type { Actor } from '../platform/types.js';

export type StationCode = 'KITCHEN' | 'BAR';

export type TicketStatus =
  | 'NEW'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'PICKED_UP'
  | 'SERVED'
  | 'DELAYED'
  | 'REJECTED'
  | 'CANCELLED';

export type TicketLine = {
  id?: string;
  menuItemId: string;
  itemName: string;
  quantity: number;
  modifierOptionIds?: string[];
  modifierLabels?: string[];
  allergenNote?: string;
  guestNote?: string;
  stationCode: StationCode;
};

export type StationTicket = {
  id: string;
  orderId: string;
  branchId: string;
  stationCode: StationCode;
  status: TicketStatus;
  tableLabel: string;
  roundNumber: number;
  coursePolicy: 'AS_READY' | 'SERVE_TOGETHER';
  lines: TicketLine[];
  createdAt: string;
  acceptedBy?: string;
  acceptedAt?: string;
  preparedBy?: string;
  preparedAt?: string;
  pickedUpBy?: string;
  pickedUpAt?: string;
  servedBy?: string;
  servedAt?: string;
  readyAt?: string;
  waitingFor?: StationCode[];
  handover?: { recipientId: string; recipientName: string; actorId: string; at: string; reason: string };
  shortage?: { lineIndex: number; quantity: number; reason: string; actorId: string; at: string };
  delayedAt?: string;
  delayReason?: string;
  rejectedAt?: string;
  rejectReason?: string;
};

export type StationCommand =
  | { action: 'accept' | 'start' | 'ready' | 'pick-up' | 'serve' }
  | { action: 'delay' | 'reject'; reason: string }
  | { action: 'shortage'; reason: string; lineIndex: number; quantity: number }
  | { action: 'handover'; reason: string; recipientId: string };

export type StationRecipient = { id: string; name: string };

export type StationRepository = {
  listTickets(actor: Actor, branchId: string, stationCode: StationCode, status?: TicketStatus): Promise<StationTicket[]>;
  listRecipients(actor: Actor, branchId: string, stationCode: StationCode): Promise<StationRecipient[]>;
  servingQueue(actor: Actor, branchId: string): Promise<StationTicket[]>;
  command(actor: Actor, ticketId: string, command: StationCommand, key: string, requestId: string): Promise<StationTicket>;
  readLocalTicketStatuses?(orderId: string): TicketStatus[];
  readLocalBranchTickets?(branchId: string): StationTicket[];
  readLocalShortageReports?(branchId: string): StationTicket[];
  createTicketDirect?(ticket: StationTicket): void;
};
