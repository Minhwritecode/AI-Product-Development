import type pg from 'pg';
import { assert, branchAccess } from '../platform/errors.js';
import type { Actor, RoleCode } from '../platform/types.js';
import type { StationCode, StationTicket } from '../station/types.js';

export type AvailabilityCommand = 'suspend' | 'resume' | 'dismiss';

export type BranchMenuAvailabilityItem = {
  menuItemId: string;
  itemName: string;
  stationCode: StationCode;
  status: 'PENDING' | 'SOLD_OUT';
  ticketId: string;
  reason: string;
  updatedAt: string;
};

export type BranchMenuAvailability = {
  unavailableItemIds: string[];
  canManage: boolean;
  items: BranchMenuAvailabilityItem[];
  postSendRejection: { rejected: number; sent: number } | null;
  asOf: string;
};

const managerRoles: RoleCode[] = ['OWNER', 'ADMIN', 'MANAGER'];

export function menuAvailabilityAccess(actor: Actor, branchId: string) {
  const { roles, permissions } = branchAccess(actor, branchId);
  const canManage = roles.some((role) => managerRoles.includes(role)) && (permissions.includes('*') || permissions.includes('queue:write'));

  assert(canManage || roles.includes('KITCHEN') || roles.includes('BAR') || permissions.includes('*') || permissions.includes('queue:read'),
    'FORBIDDEN', 'Bạn không có quyền xem tình trạng món tại chi nhánh.', 403);

  return { canManage, roles };
}

export function authorizeMenuAvailability(actor: Actor, branchId: string): void {
  assert(menuAvailabilityAccess(actor, branchId).canManage, 'FORBIDDEN', 'Cần quyền quản lý tại chi nhánh.', 403);
}

export function menuAvailabilityTransition(current: 'PENDING' | 'SOLD_OUT' | 'AVAILABLE' | undefined, command: AvailabilityCommand) {
  if (command === 'resume') {
    assert(current === 'SOLD_OUT', 'CONFLICT', 'Món chưa tạm hết tại chi nhánh này.', 409);

    return 'AVAILABLE' as const;
  }

  assert(current === 'PENDING', 'CONFLICT', 'Báo thiếu này đã được xử lý hoặc không còn hiệu lực.', 409);

  return command === 'suspend' ? 'SOLD_OUT' as const : 'AVAILABLE' as const;
}

export async function reportStationShortage(client: pg.PoolClient, ticket: StationTicket): Promise<void> {
  if (!ticket.shortage) return;

  const line = ticket.lines[ticket.shortage.lineIndex];

  await client.query(
    `INSERT INTO branch_menu_availability(branch_id, menu_item_id, ticket_id, status, reason, updated_at)
     VALUES($1, $2, $3, 'PENDING', $4, $5)
     ON CONFLICT(branch_id, menu_item_id) DO UPDATE
       SET status='PENDING', ticket_id=EXCLUDED.ticket_id, reason=EXCLUDED.reason, updated_at=EXCLUDED.updated_at
       WHERE branch_menu_availability.status <> 'SOLD_OUT' AND branch_menu_availability.updated_at <= EXCLUDED.updated_at`,
    [ticket.branchId, line.menuItemId, ticket.id, ticket.shortage.reason, ticket.shortage.at]
  );
}
