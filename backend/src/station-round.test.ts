import { createPostgresBillingRepository } from './billing/postgres-repository.js';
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
      insightsPool: pool,
      devicePushEnabled: true,
      billingRepository: createPostgresBillingRepository(pool),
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
        await pool.query(`INSERT INTO recipe_versions(id,menu_item_id,version,status,station_code,published_at) VALUES
          ('recipe_chicken_v1','item_chicken',1,'PUBLISHED','KITCHEN',now());
          INSERT INTO recipe_lines(recipe_version_id,ingredient_id,quantity,unit,canonical_quantity)
            VALUES ('recipe_chicken_v1','ingredient_chicken',120,'g',120)`);
        await pool.query(`INSERT INTO modifier_groups(id, menu_item_id, name) VALUES ('coffee_ice', 'item_coffee', 'Đá');
          INSERT INTO modifier_options(id, modifier_group_id, label) VALUES ('less_ice', 'coffee_ice', 'Ít đá')`);
        await pool.query(`INSERT INTO users(id, email, display_name, password_hash) VALUES
          ('usr_station_test', 'cook-test@luminex.local', 'Kitchen test', $1)`, [hashPassword('luminex-demo', 'station-test')]);
        await pool.query(`INSERT INTO users(id,email,display_name,password_hash)
          VALUES ('usr_push_test','push-test@luminex.local','Server test',$1)`, [hashPassword('luminex-demo', 'push-test')]);
        await pool.query(`INSERT INTO user_roles(user_id,role_code) VALUES ('usr_push_test','SERVER');
          INSERT INTO branch_memberships(user_id,branch_id) VALUES ('usr_push_test','branch_central')`);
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

      if (pool) {
        const altered = await post('/service-sessions', 'round-test-seat', {
          branchId: 'branch_central', tableId: 'table_03', sourceType: 'WALK_IN', partySize: 2
        });

        expect(altered.statusCode).toBe(409);
      }

      const draft = await post(`/service-sessions/${seated.json().data.id}/orders`, 'round-test-draft', {
        branchId: 'branch_central', coursePolicy: 'SERVE_TOGETHER', lines: [
          { menuItemId: 'item_chicken', quantity: 2, allergenNote: 'Không dùng đậu phộng' }, { menuItemId: 'item_coffee', quantity: 1, modifierOptionIds: ['less_ice'] }
        ]
      });

      expect(draft.statusCode).toBe(201);

      if (pool) {
        const altered = await post(`/service-sessions/${seated.json().data.id}/orders`, 'round-test-draft', {
          branchId: 'branch_central', coursePolicy: 'AS_READY', lines: [{ menuItemId: 'item_chicken', quantity: 1 }]
        });

        expect(altered.statusCode).toBe(409);
      }

      const orderId = String(draft.json().data.id);
      let mergeTargetId = '';

      if (pool) {
        const target = await post('/service-sessions', 'round-merge-seat', {
          branchId: 'branch_central', tableId: 'table_03', sourceType: 'WALK_IN', partySize: 2
        });

        expect(target.statusCode, target.body).toBe(201);
        mergeTargetId = String(target.json().data.id);
        expect((await post(`/service-sessions/${seated.json().data.id}/merge`, 'round-merge-command', {
          targetSessionId: mergeTargetId, reason: 'Khách ngồi chung'
        })).statusCode).toBe(409);
      }

      const sendPath = `/orders/${orderId}/send`;
      expect((await post(sendPath, 'round-test-send')).statusCode).toBe(200);
      expect((await post(sendPath, 'round-test-send')).statusCode).toBe(200);

      if (pool) {
        await pool.query(`UPDATE recipe_versions SET status='RETIRED' WHERE id='recipe_chicken_v1';
          INSERT INTO recipe_versions(id,menu_item_id,version,status,station_code,published_at) VALUES
            ('recipe_chicken_v2','item_chicken',2,'PUBLISHED','KITCHEN',now());
          INSERT INTO recipe_lines(recipe_version_id,ingredient_id,quantity,unit,canonical_quantity)
            VALUES ('recipe_chicken_v2','ingredient_chicken',180,'g',180)`);
      }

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
        const restricted = { authorization: `Bearer ${cook}` };

        for (const url of ['/api/v1/branches/branch_central/operational-report/export', '/api/v1/audit/logs?branchId=branch_central']) {
          expect((await app.inject({ url, headers: restricted })).statusCode).toBe(403);
        }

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
        const checkout = await post(`/service-sessions/${seated.json().data.id}/bills`, 'round-test-bill');
        expect(checkout.statusCode).toBe(200);
        const billPath = `/bills/${checkout.json().data.id}`;
        expect((await post(`${billPath}/review`, 'round-test-review')).statusCode).toBe(200);

        const paid = await post(`${billPath}/payments`, 'round-test-pay', {
          method: 'CASH', partNumber: 1, amount: checkout.json().data.snapshot.total
        });

        expect(paid.json().data.status).toBe('PAID');
        const reportPath = '/api/v1/branches/branch_central/operational-report';
        const report = await app.inject({ url: reportPath, headers });
        expect(report.statusCode).toBe(200);
        expect(report.json().data.theory).toMatchObject({ mapped: 1, unmapped: 1, status: 'INCOMPLETE',
          ingredients: [{ ingredient: 'ingredient_chicken', quantity: '240.000000', unit: 'g' }] });
        expect(report.json().data.payments).toEqual([{ method: 'CASH', collected: '425000', refunded: '0' }]);
        const exported = await app.inject({ url: `${reportPath}/export`, headers });
        expect(exported.statusCode).toBe(200);
        expect(exported.headers['content-disposition']).toContain('attachment');

        const posPath = '/branches/branch_central/integrations/pos/review';
        const sale = { source: 'DEVICE', eventKey: 'SALE-1', externalItemCode: 'EXT-1', quantity: 2, soldAt: new Date().toISOString() };
        const staged = await post(posPath, 'round-op-pos-stage', sale);
        expect(staged.statusCode).toBe(200);
        expect(staged.json().data.status).toBe('QUARANTINED');
        expect((await post(posPath, 'round-op-pos-duplicate', { ...sale, quantity: 3 })).statusCode).toBe(409);
        const eventId = String(staged.json().data.id);
        const ledgerCountBeforeReplay = (await pool.query('SELECT count(*)::int AS count FROM inventory_ledger')).rows[0].count;
        const replayed = await post(`${posPath}/${eventId}/replay`, 'round-op-pos-replay', { recipeVersionId: 'recipe_chicken_v2' });
        expect(replayed.json().data.status).toBe('READY_FOR_REVIEW');
        const afterReplay = await app.inject({ url: reportPath, headers });
        expect(afterReplay.json().data.theory).toEqual(report.json().data.theory);
        expect((await pool.query('SELECT count(*)::int AS count FROM inventory_ledger')).rows[0].count).toBe(ledgerCountBeforeReplay);

        const suggestion = await post('/ai/recipes/suggest', 'round-insights-suggest', {
          branchId: 'branch_central', menuItemId: 'item_chicken', text: '120g Ức gà'
        });

        expect(suggestion.json().data).toMatchObject({ requiresApproval: true, suggestions: [{ ingredientId: 'ingredient_chicken', confidence: 1 }] });
        const devicePath = '/api/v1/branches/branch_central/notification-device';
        const auth = { authorization: `Bearer ${await login('push-test@luminex.local')}` };
        expect((await app.inject({ url: devicePath, headers })).statusCode).toBe(403);

        const registered = await app.inject({ url: devicePath, method: 'PUT', headers: auth,
          payload: { platform: 'ios', token: 'fixture-token-abcdefghijklmnopqrstuvwxyz' } });

        expect(registered.json().data).toEqual({ enabled: true, registered: true });
        const currentDevice = await app.inject({ url: devicePath, headers: auth });
        expect(currentDevice.json().data).toEqual({ enabled: true, registered: true });
        await app.inject({ url: '/api/v1/auth/logout', method: 'POST', headers: auth });
        expect((await app.inject({ url: devicePath, headers: auth })).statusCode).toBe(401);

        const rotation = { reason: 'Link đã bị chia sẻ' };
        const rotated = await post('/tables/table_01/token/rotate', 'round-qr-rotate', rotation);
        expect(rotated.statusCode, rotated.body).toBe(200);
        expect(rotated.json().data.token).not.toBe(tableToken);
        expect((await post('/tables/table_01/token/rotate', 'round-qr-rotate', rotation)).json().data).toEqual(rotated.json().data);
        expect((await guestStatus()).statusCode).toBe(401);
        const newQrHeaders = { 'x-table-token': String(rotated.json().data.token) };
        expect((await app.inject({ url: '/api/v1/guest/table-menu', headers: newQrHeaders })).statusCode).toBe(200);
        expect((await post('/tables/table_01/token/revoke', 'round-qr-revoke', { reason: 'Kết thúc phục vụ QR' })).json().data).toEqual({ revoked: true });
        expect((await app.inject({ url: '/api/v1/guest/table-menu', headers: newQrHeaders })).statusCode).toBe(401);
        expect((await pool.query("SELECT count(*)::int AS count FROM audit_logs WHERE entity_id='table_01' AND action IN ('TABLE_QR_ROTATE','TABLE_QR_REVOKE')")).rows[0].count).toBe(2);

        const sourceId = String(seated.json().data.id);
        const mergePath = `/service-sessions/${sourceId}/merge`;
        const mergeInput = { targetSessionId: mergeTargetId, reason: 'Khách ngồi chung' };
        const mergers = await Promise.all([post(mergePath, 'round-merge-command', mergeInput), post(mergePath, 'round-merge-command', mergeInput)]);
        expect(mergers.map((result) => result.statusCode), mergers[0].body).toEqual([200, 200]);
        expect(mergers[0].json().data).toMatchObject({ id: mergeTargetId, status: 'ACTIVE', partySize: 4 });
        expect(mergers[1].json().data).toEqual(mergers[0].json().data);

        const history = await pool.query(
          `SELECT session.merged_into_session_id, bill.status AS bill_status,
             clean.status AS cleaning_status, session.status
           FROM service_sessions session JOIN orders o ON o.service_session_id=session.id
           JOIN bills bill ON bill.session_id=session.id JOIN cleaning_tasks clean ON clean.session_id=session.id
           WHERE session.id=$1 AND o.id=$2`, [sourceId, orderId]
        );

        expect(history.rows).toEqual([{ merged_into_session_id: mergeTargetId, bill_status: 'PAID', cleaning_status: 'OPEN', status: 'CLOSED' }]);
        expect((await guestStatus()).statusCode).toBe(401);
      }
    } finally {
      await app.close();
      await pool?.end();
    }
  }, mode === 'postgres' ? 15_000 : 5_000);
});
