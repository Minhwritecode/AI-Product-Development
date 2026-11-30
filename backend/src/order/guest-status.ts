import type { TicketStatus } from '../station/types.js';

export type GuestRoundStatus = 'PREPARING' | 'READY' | 'SERVED' | 'NEEDS_ASSISTANCE';

export type GuestServiceStatus = { asOf: string; rounds: Array<{ number: number; status: GuestRoundStatus }> };

export function guestRoundStatus(tickets: TicketStatus[]): GuestRoundStatus {
  if (tickets.some((status) => ['REJECTED', 'DELAYED', 'CANCELLED'].includes(status))) return 'NEEDS_ASSISTANCE';

  if (tickets.length && tickets.every((status) => status === 'SERVED')) return 'SERVED';

  if (tickets.length && tickets.every((status) => ['READY', 'PICKED_UP', 'SERVED'].includes(status))) return 'READY';

  return 'PREPARING';
}
