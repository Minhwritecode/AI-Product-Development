import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../platform/types.js';
import { createPostgresStationRepository } from '../station/postgres-repository.js';
import { createPostgresOrderRepository } from './postgres-repository.js';

const databaseUrl = process.env.STATION_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('PRD-PROD-FR-020 branch menu availability', () => {
  it('keeps shortages pending until approval and blocks every new order path at just that branch', async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const order = createPostgresOrderRepository(pool);
    const station = createPostgresStationRepository(pool);
    const prefix = 'availability_' + randomUUID();
    const branchA = prefix + '_a';
    const branchB = prefix + '_b';
    const menuId = prefix + '_menu';
    const item = { menuItemId: menuId, quantity: 2 };
    const reason = 'Kho quầy đã hết nguyên liệu';

    const owner: Actor = {
      id: 'usr_owner', email: 'admin@luminex.local', displayName: 'Fixture owner', roles: ['OWNER'],
      permissions: ['*'], restaurantIds: ['rest_luminex'], branchIds: [branchA, branchB]
    };

    const kitchen: Actor = { ...owner, roles: ['KITCHEN'], permissions: [], branchIds: [branchA] };

    async function fixtureBranch(branchId: string) {
      const area = branchId + '_area';
      const table = branchId + '_table';
      const session = branchId + '_session';

      await pool.query("INSERT INTO branches(id, restaurant_id, name, code) VALUES ($1, 'rest_luminex', $1, $1)", [branchId]);
      await pool.query('INSERT INTO areas(id, branch_id, name) VALUES ($1, $2, $1)', [area, branchId]);
      await pool.query("INSERT INTO restaurant_tables(id, area_id, label, capacity) VALUES ($1, $2, 'TX', 4)", [table, area]);
      await pool.query("INSERT INTO service_sessions(id, branch_id, table_id, party_size, source_type, opened_by) VALUES($1, $2, $3, 2, 'WALK_IN', 'usr_owner')", [session, branchId, table]);

      return { session, qr: (await order.issueTableToken(owner, table, randomUUID())).token };
    }

    function draft(branchId: string, serviceSessionId: string) {
      return order.createDraft(owner, { branchId, serviceSessionId, coursePolicy: 'AS_READY', lines: [item] }, randomUUID(), randomUUID());
    }

    try {
      await pool.query("INSERT INTO menu_categories(id, restaurant_id, name) VALUES($1, 'rest_luminex', $1)", [prefix]);
      await pool.query("INSERT INTO menu_items(id, restaurant_id, category_id, name, price, status, station_code) VALUES ($1, 'rest_luminex', $2, 'Món bán theo chi nhánh', 80000, 'PUBLISHED', 'KITCHEN')", [menuId, prefix]);
      const a = await fixtureBranch(branchA);
      const b = await fixtureBranch(branchB);
      const original = await draft(branchA, a.session);
      await order.send(owner, original.id, randomUUID(), randomUUID());
      const pendingDraft = await draft(branchA, a.session);
      const pendingRequest = await order.submitGuestRequest(a.qr, [item], randomUUID());
      const [ticket] = await station.listTickets(kitchen, branchA, 'KITCHEN');

      await station.command(kitchen, ticket.id, { action: 'shortage', reason, lineIndex: 0, quantity: 1 }, randomUUID(), randomUUID());
      expect(await order.branchMenuAvailability(kitchen, branchA)).toMatchObject({
        canManage: false, unavailableItemIds: [], items: [expect.objectContaining({ menuItemId: menuId, status: 'PENDING', ticketId: ticket.id })]
      });
      expect((await order.guestMenu(a.qr)).items.find((row) => row.id === menuId)?.available).toBe(true);
      await expect(order.commandMenuAvailability(kitchen, branchA, menuId, 'suspend', reason, randomUUID(), randomUUID()))
        .rejects.toMatchObject({ statusCode: 403 });
      await expect(order.branchMenuAvailability(kitchen, branchB)).rejects.toMatchObject({ statusCode: 403 });

      const commandKey = randomUUID();
      expect(await order.commandMenuAvailability(owner, branchA, menuId, 'suspend', reason, commandKey, randomUUID())).toEqual({ status: 'SOLD_OUT' });
      expect(await order.commandMenuAvailability(owner, branchA, menuId, 'suspend', reason, commandKey, randomUUID())).toEqual({ status: 'SOLD_OUT' });
      expect((await order.guestMenu(a.qr)).items.find((row) => row.id === menuId)?.available).toBe(false);
      expect((await order.guestMenu(b.qr)).items.find((row) => row.id === menuId)?.available).toBe(true);
      expect(await order.branchMenuAvailability(owner, branchB)).toMatchObject({ unavailableItemIds: [], items: [] });
      await expect(draft(branchA, a.session)).rejects.toMatchObject({ code: 'ITEM_UNAVAILABLE' });
      await expect(order.send(owner, pendingDraft.id, randomUUID(), randomUUID())).rejects.toMatchObject({ code: 'ITEM_UNAVAILABLE' });
      await expect(order.submitGuestRequest(a.qr, [item], randomUUID())).rejects.toMatchObject({ code: 'ITEM_UNAVAILABLE' });
      await expect(order.commandRequest(owner, pendingRequest.id, 'acknowledge', randomUUID(), randomUUID())).rejects.toMatchObject({ code: 'ITEM_UNAVAILABLE' });
      expect(await order.listRequests(owner, branchA)).toEqual([expect.objectContaining({ id: pendingRequest.id, status: 'SUBMITTED' })]);

      expect((await station.listTickets(kitchen, branchA, 'KITCHEN'))[0]).toMatchObject({
        id: ticket.id, status: 'DELAYED', lines: [expect.objectContaining({ menuItemId: menuId, quantity: 2 })]
      });
      const bDraft = await draft(branchB, b.session);

      await expect(order.send(owner, bDraft.id, randomUUID(), randomUUID())).resolves.toMatchObject({ status: 'SENT' });
      await station.command(kitchen, ticket.id, { action: 'reject', reason }, randomUUID(), randomUUID());
      expect(await order.branchMenuAvailability(owner, branchA)).toMatchObject({ postSendRejection: { sent: 1, rejected: 1 } });

      await order.commandMenuAvailability(owner, branchA, menuId, 'resume', 'Đã nhận bổ sung nguyên liệu', randomUUID(), randomUUID());
      expect((await order.guestMenu(a.qr)).items.find((row) => row.id === menuId)?.available).toBe(true);

      const audit = await pool.query<{ action: string }>(
        "SELECT action FROM audit_logs WHERE branch_id=$1 AND entity_id=$2 AND action LIKE 'BRANCH_MENU_%' ORDER BY action", [branchA, menuId]
      );

      expect(audit.rows).toEqual([{ action: 'BRANCH_MENU_RESUMED' }, { action: 'BRANCH_MENU_SUSPENDED' }]);
    } finally {
      await pool.end();
    }
  }, 12000);
});
