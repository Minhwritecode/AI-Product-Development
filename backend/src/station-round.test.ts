import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { createPostgresFloorRepository } from './floor/postgres-repository.js';
import { createPostgresOrderRepository } from './order/postgres-repository.js';
import { createPostgresRepository } from './platform/postgres-repository.js';
import { createPostgresStationRepository } from './station/postgres-repository.js';
import type { InjectOptions } from 'fastify';
import { hashPassword } from './security/password.js';

const databaseUrl = process.env.STATION_TEST_DATABASE_URL;

const backends = databaseUrl ? ['memory', 'postgres'] : ['memory'];

describe.each(backends)('F-20/F-21 station and serving (%s)', (mode) => {
  it('preserves a held round through handover, shortage, retry and concurrent pickup', async () => {
    const pool = mode === 'postgres' ? new pg.Pool({ connectionString: databaseUrl }) : undefined;

    const app = buildApp(pool && {
      repository: createPostgresRepository(pool),
      floorRepository: createPostgresFloorRepository(pool),
      orderRepository: createPostgresOrderRepository(pool),
      stationRepository: createPostgresStationRepository(pool)
    });

    try {
      if (pool) {
        await pool.query(`INSERT INTO menu_categories(id, restaurant_id, name) VALUES ('category_station_test', 'rest_luminex', 'Station test')`);
        await pool.query(`INSERT INTO menu_items(id, restaurant_id, category_id, name, price, status, station_code) VALUES
          ('item_chicken', 'rest_luminex', 'category_station_test', 'Gà nướng', 185000, 'PUBLISHED', 'KITCHEN'),
          ('item_coffee', 'rest_luminex', 'category_station_test', 'Cà phê sữa', 55000, 'PUBLISHED', 'BAR')`);
        await pool.query(`INSERT INTO modifier_groups(id, menu_item_id, name) VALUES ('coffee_ice', 'item_coffee', 'Đá');
          INSERT INTO modifier_options(id, modifier_group_id, label) VALUES ('less_ice', 'coffee_ice', 'Ít đá')`);
        await pool.query(`INSERT INTO users(id, email, display_name, password_hash) VALUES
          ('usr_station_test', 'cook-test@luminex.local', 'Kitchen test', $1)`, [hashPassword('luminex-demo', 'station-test')]);
        await pool.query(`INSERT INTO user_roles(user_id, role_code) VALUES ('usr_station_test', 'KITCHEN');
          INSERT INTO branch_memberships(user_id, branch_id) VALUES ('usr_station_test', 'branch_central')`);
      }

      async function login(email: string) {
        const result = await app.inject({ method: 'POST', url: '/api/v1/auth/login',
          payload: { email, password: 'luminex-demo' } });

        expect(result.statusCode).toBe(200);

        return String(result.json().data.token);
      }

      const token = await login('admin@luminex.local');
      const headers = { authorization: `Bearer ${token}` };

      async function post(path: string, key: string, payload?: InjectOptions['payload']) {
        return app.inject({ method: 'POST', url: `/api/v1${path}`, headers: { ...headers, 'idempotency-key': key }, payload });
      }

      const seated = await post('/service-sessions', 'round-test-seat', {
        branchId: 'branch_central', tableId: 'table_01', sourceType: 'WALK_IN', partySize: 2
      });

      expect(seated.statusCode).toBe(201);

      const draft = await post(`/service-sessions/${seated.json().data.id}/orders`, 'round-test-draft', {
        branchId: 'branch_central', coursePolicy: 'SERVE_TOGETHER', lines: [
          { menuItemId: 'item_chicken', quantity: 2, allergenNote: 'Không dùng đậu phộng' }, { menuItemId: 'item_coffee', quantity: 1, modifierOptionIds: ['less_ice'] }
        ]
      });

      expect(draft.statusCode).toBe(201);
      const orderId = String(draft.json().data.id);
      const sendPath = `/orders/${orderId}/send`;
      expect((await post(sendPath, 'round-test-send')).statusCode).toBe(200);
      expect((await post(sendPath, 'round-test-send')).statusCode).toBe(200);

      async function getTicket(station: string) {
        const response = await app.inject({ url: `/api/v1/stations/${station}/tickets?branchId=branch_central`, headers });
        expect(response.statusCode).toBe(200);
        expect(response.json().data).toHaveLength(1);

        return String(response.json().data[0].id);
      }

      const qr = pool ? await post('/tables/table_01/qr-token', 'round-table-qr') : undefined;
      const tableToken = qr ? String(qr.json().data.token) : '';

      async function guestStatus() {
        return app.inject({ url: '/api/v1/guest/table-status', headers: { 'x-table-token': tableToken } });
      }

      if (pool) {
        const guest = await guestStatus();
        expect(guest.statusCode).toBe(200);
        expect(guest.headers['cache-control']).toBe('no-store');
        expect(guest.json().data).toEqual({ asOf: expect.any(String), rounds: [{ number: 1, status: 'PREPARING' }] });
      }

      const kitchen = await getTicket('KITCHEN');
      const bar = await getTicket('BAR');
      const kitchenPath = `/tickets/${kitchen}`;
      const barPath = `/tickets/${bar}`;
      expect((await post(`${kitchenPath}/accept`, 'round-kitchen-accept')).statusCode).toBe(200);
      expect((await post(`${kitchenPath}/handover`, 'round-invalid-handover', {
        recipientId: 'staff_bar', reason: 'Đổi ca'
      })).statusCode).toBe(422);
      const handover = await post(`${kitchenPath}/handover`, 'round-valid-handover', { recipientId: 'staff_kitchen', reason: 'Đổi ca' });
      expect(handover.statusCode).toBe(200);
      expect(handover.json().data).toMatchObject({ status: 'ACCEPTED', handover: { recipientId: 'staff_kitchen', reason: 'Đổi ca' } });

      const shortage = { lineIndex: 0, quantity: 1, reason: 'Thiếu một phần gà' };
      expect((await post(`${kitchenPath}/shortage`, 'round-test-too-many', { ...shortage, quantity: 3 })).statusCode).toBe(422);
      const reported = await post(`${kitchenPath}/shortage`, 'round-test-shortage', shortage);
      expect(reported.statusCode).toBe(200);

      if (pool) expect((await guestStatus()).json().data.rounds).toEqual([{ number: 1, status: 'NEEDS_ASSISTANCE' }]);
      expect(reported.json().data).toMatchObject({
        status: 'DELAYED', shortage, lines: [{ quantity: 2, allergenNote: 'Không dùng đậu phộng' }]
      });
      expect((await post(`${kitchenPath}/shortage`, 'round-test-shortage', shortage)).json().data).toEqual(reported.json().data);
      expect((await post(`${kitchenPath}/shortage`, 'round-test-shortage', { ...shortage, quantity: 2 })).statusCode).toBe(409);

      expect((await post(`${barPath}/start`, 'round-bar-start')).statusCode).toBe(200);
      expect((await post(`${barPath}/ready`, 'round-bar-ready')).statusCode).toBe(200);
      const queuePath = '/api/v1/branches/branch_central/serving-queue';
      const queue = await app.inject({ url: queuePath, headers });
      expect(queue.json().data).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: bar, status: 'READY', waitingFor: ['KITCHEN'] })
      ]));
      expect((await post(`${barPath}/pick-up`, 'round-blocked-pickup')).statusCode).toBe(409);

      if (pool) {
        expect(queue.json().data.find((item: { id: string }) => item.id === bar).lines[0].modifierLabels).toEqual(['Ít đá']);
        const cook = await login('cook-test@luminex.local');

        const denied = await app.inject({ method: 'GET', url: '/api/v1/stations/BAR/tickets?branchId=branch_central',
          headers: { authorization: `Bearer ${cook}` } });

        expect(denied.statusCode).toBe(403);
        const events = await pool.query("SELECT event_type FROM notification_events WHERE entity_id = $1 ORDER BY event_type", [kitchen]);
        expect(events.rows.map((row) => row.event_type)).toEqual(['TICKET_HANDED_OVER', 'TICKET_SHORTAGE']);
        const audits = await pool.query("SELECT reason FROM audit_logs WHERE entity_id = $1 AND action = 'TICKET_SHORTAGE'", [kitchen]);
        expect(audits.rows).toEqual([{ reason: shortage.reason }]);
        const tasks = await pool.query('SELECT required_role FROM operational_tasks WHERE source_id = $1', [kitchen]);
        expect(tasks.rows).toEqual([{ required_role: 'SERVER' }]);
      }

      expect((await post(`${kitchenPath}/start`, 'round-kitchen-resume')).statusCode).toBe(200);
      expect((await post(`${kitchenPath}/ready`, 'round-kitchen-ready')).statusCode).toBe(200);

      const pickup = await Promise.all([
        post(`${barPath}/pick-up`, 'round-pickup-first'),
        post(`${kitchenPath}/pick-up`, 'round-pickup-second')
      ]);

      expect(pickup.map((result) => result.statusCode).sort()).toEqual([200, 409]);
      const picked = await app.inject({ url: queuePath, headers });
      expect(picked.json().data.map((item: { status: string }) => item.status)).toEqual(['PICKED_UP', 'PICKED_UP']);
      expect((await post(`${barPath}/serve`, 'round-serve-now')).statusCode).toBe(200);
      const served = await app.inject({ url: queuePath, headers });
      expect(served.json().data).toEqual([]);

      if (pool) {
        expect((await guestStatus()).json().data.rounds).toEqual([{ number: 1, status: 'SERVED' }]);
        const vacated = await post(`/service-sessions/${seated.json().data.id}/vacate`, 'round-test-vacate');
        expect(vacated.statusCode).toBe(200);
        expect((await guestStatus()).statusCode).toBe(401);
      }
    } finally {
      await app.close();
      await pool?.end();
    }
  });
});
