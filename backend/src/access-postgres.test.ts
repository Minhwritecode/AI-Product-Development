import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import { buildApp } from './app.js';
import { createPostgresBillingRepository } from './billing/postgres-repository.js';
import { createPostgresFohRepository } from './foh/postgres-repository.js';
import { createPostgresOperationsRepository } from './operations/postgres-repository.js';
import { createPostgresRepository } from './platform/postgres-repository.js';
import { createPostgresStationRepository } from './station/postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('creates a branch-scoped login and revokes active sessions when deactivated', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool) });
  const path = '/api/v1/branches/branch_central/accounts';

  const input = { email: `new-staff-${randomUUID()}@luminex.local`, displayName: 'Nhân viên thử nghiệm',
    password: 'fixture-password-2026', roles: ['SERVER'] };

  async function login(email: string, password: string) {
    return app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  }

  try {
    const owner = await login('admin@luminex.local', 'luminex-demo');
    expect(owner.statusCode).toBe(200);
    const headers = { authorization: `Bearer ${String(owner.json().data.token)}` };
    const idempotency = randomUUID();

    const create = (payload = input, key = idempotency) => app.inject({ method: 'POST', url: path,
      headers: { ...headers, 'idempotency-key': key }, payload
    });

    const created = await Promise.all([create(), create()]);
    expect(created.map((result) => result.statusCode), created[0].body).toEqual([201, 201]);
    expect(created[0].json().data).toEqual(created[1].json().data);
    expect(created[0].body).not.toContain(input.password);
    const id = String(created[0].json().data.userId);
    expect((await create({ ...input, password: 'different-fixture-password' })).statusCode).toBe(409);
    expect((await create(input, randomUUID())).statusCode).toBe(409);
    const signedIn = await login(input.email, input.password);
    expect(signedIn.statusCode).toBe(200);
    const staff = { authorization: `Bearer ${String(signedIn.json().data.token)}` };
    const access = await app.inject({ url: '/api/v1/auth/me', headers: staff });
    expect(access.json().data.user.branchAccess.branch_central.roles).toEqual(['SERVER']);
    expect((await app.inject({ method: 'POST', url: path, headers: { ...staff, 'idempotency-key': randomUUID() },
      payload: { ...input, email: 'unauthorized-fixture@luminex.local' } })).statusCode).toBe(403);

    const revokeKey = randomUUID();

    const deactivate = () => app.inject({ method: 'POST', url: `${path}/${id}/deactivate`,
      headers: { ...headers, 'idempotency-key': revokeKey }, payload: { reason: 'Kết thúc hợp đồng thử nghiệm' }
    });

    const disabled = await Promise.all([deactivate(), deactivate()]);
    expect(disabled.map((response) => response.statusCode), disabled[0].body).toEqual([200, 200]);
    expect((await login(input.email, input.password)).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: staff })).statusCode).toBe(401);
    const audits = await pool.query("SELECT action FROM audit_logs WHERE entity_id=$1 AND action LIKE 'STAFF_ACCOUNT_%' ORDER BY action", [id]);
    expect(audits.rows.map(({ action }) => action)).toEqual(['STAFF_ACCOUNT_CREATED', 'STAFF_ACCOUNT_DEACTIVATED']);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);

it.skipIf(!databaseUrl)('posts approved compensating entries atomically and refuses duplicated reversal or negative stock', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const id = randomUUID();
  const userId = `warehouse_${id}`;
  const restaurant = `restaurant_${id}`;
  const branchId = `branch_${id}`;
  const ingredient = `ingredient_${id}`;
  const location = `location_${id}`;
  const source = `event_${id}`;
  const app = buildApp({ repository: createPostgresRepository(pool), operationsRepository: createPostgresOperationsRepository(pool) });

  try {
    await pool.query(`INSERT INTO users(id,email,display_name,password_hash) SELECT $1,$2,'Warehouse test',password_hash FROM users WHERE id='usr_owner'`, [userId, `${userId}@luminex.local`]);
    await pool.query("INSERT INTO user_roles(user_id,role_code) VALUES($1,'WAREHOUSE')", [userId]);
    await pool.query('INSERT INTO restaurants(id,name) VALUES($1,$1)', [restaurant]);
    await pool.query('INSERT INTO branches(id,restaurant_id,name,code) VALUES($1,$2,$1,$1)', [branchId, restaurant]);
    await pool.query("INSERT INTO branch_memberships(user_id,branch_id) VALUES($1,$2),('usr_owner',$2)", [userId, branchId]);
    await pool.query("INSERT INTO stock_locations(id,kind,label,restaurant_id) VALUES($1,'WAREHOUSE',$1,$2)", [location, restaurant]);
    await pool.query(`INSERT INTO ingredients(id,restaurant_id,name,purchase_unit,stock_unit,purchase_to_stock,standard_cost)
      VALUES($1,$2,$1,'kg','g',1000,100)`, [ingredient, restaurant]);
    await pool.query("INSERT INTO stock_balances(location_id,ingredient_id,quantity,unit) VALUES($1,$2,1200,'g')", [location, ingredient]);
    await pool.query(`INSERT INTO inventory_ledger(id,location_id,ingredient_id,quantity_delta,unit,event_type,source_type,source_id,actor_id)
      VALUES($1,$2,$3,1200,'g','GOODS_RECEIPT_CONFIRMED','GOODS_RECEIPT',$1,'usr_owner')`, [source, location, ingredient]);

    async function login(email: string) {
      const result = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: 'luminex-demo' } });
      expect(result.statusCode).toBe(200);

      return { authorization: `Bearer ${String(result.json().data.token)}` };
    }

    const warehouse = await login(`${userId}@luminex.local`);
    const owner = await login('admin@luminex.local');

    type Authorization = typeof owner;

    const command = (headers: Authorization, path: string, payload?: InjectOptions['payload'], key = randomUUID()) => app.inject({
      method: 'POST', url: '/api/v1/stock-adjustments' + path, headers: { ...headers, 'idempotency-key': key }, payload
    });

    const draft = { branchId, sourceEventId: source, reason: 'Đối soát phiếu nhập' };
    const balance = async () => Number((await pool.query('SELECT quantity FROM stock_balances WHERE location_id=$1 AND ingredient_id=$2', [location, ingredient])).rows[0].quantity);

    type AdjustmentPayload = { kind: 'REVERSAL' } | { kind: 'ADJUSTMENT'; direction: 'DECREASE'; quantity: number; unit: string };

    const create = async (payload: AdjustmentPayload) => {
      const response = await command(warehouse, '', { ...draft, ...payload });
      expect(response.statusCode, response.body).toBe(201);

      return String(response.json().data.id);
    };

    const first = await create({ kind: 'REVERSAL' });
    expect((await command(warehouse, `/${first}/submit`)).statusCode).toBe(200);
    expect((await command(warehouse, `/${first}/approve`)).statusCode).toBe(403);
    expect((await command(warehouse, `/${first}/post`)).statusCode).toBe(409);
    expect((await command(owner, `/${first}/approve`)).statusCode).toBe(200);
    expect(await balance()).toBe(1200);
    const retry = randomUUID();
    const posted = await Promise.all([command(warehouse, `/${first}/post`, undefined, retry), command(warehouse, `/${first}/post`, undefined, retry)]);
    expect(posted.map((response) => response.statusCode), posted[0].body).toEqual([200, 200]);
    expect(posted[0].json().data).toEqual(posted[1].json().data);
    expect(await balance()).toBe(0);
    const events = await pool.query('SELECT quantity_delta::int, source_event_id FROM inventory_ledger WHERE location_id=$1 ORDER BY created_at', [location]);
    expect(events.rows).toEqual([{ quantity_delta: 1200, source_event_id: null }, { quantity_delta: -1200, source_event_id: source }]);

    const refused: AdjustmentPayload[] = [{ kind: 'REVERSAL' }, { kind: 'ADJUSTMENT', direction: 'DECREASE', quantity: 0.5, unit: 'kg' }];

    for (const payload of refused) {
      const next = await create(payload);
      expect((await command(warehouse, `/${next}/submit`)).statusCode).toBe(200);
      expect((await command(owner, `/${next}/approve`)).statusCode).toBe(200);
      expect((await command(warehouse, `/${next}/post`)).statusCode).toBe(409);
    }

    expect(await balance()).toBe(0);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);

it.skipIf(!databaseUrl)('validates local reservation availability, scopes rescheduling and records one audit event per retry', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool), fohRepository: createPostgresFohRepository(pool) });

  try {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      email: 'admin@luminex.local', password: 'luminex-demo'
    } });

    expect(login.statusCode).toBe(200);
    const headers = { authorization: `Bearer ${String(login.json().data.token)}` };

    const start = await app.inject({ method: 'POST', url: '/api/v1/reservations',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: { branchId: 'branch_central', reservedFor: '2099-01-15T12:00:00+07:00', partySize: 2, language: 'vi' }
    });

    expect(start.statusCode, start.body).toBe(201);
    const id = String(start.json().data.id);
    const url = `/api/v1/reservations/${id}/reschedule`;
    const key = randomUUID();

    const post = (reservedFor: string, reason = 'Khách yêu cầu đổi giờ') => app.inject({
      method: 'POST', url, headers: { ...headers, 'idempotency-key': key }, payload: { reservedFor, reason, durationMinutes: 60 }
    });

    expect((await post('2099-01-16T07:00:00+07:00')).statusCode).toBe(409);
    const changed = await Promise.all([post('2099-01-16T12:30:00+07:00'), post('2099-01-16T12:30:00+07:00')]);
    expect(changed.map((response) => response.statusCode), changed[0].body).toEqual([200, 200]);
    expect(changed[0].json().data).toMatchObject({ id, status: 'HELD', reservedFor: '2099-01-16T05:30:00.000Z', durationMinutes: 60 });
    expect(changed[1].json().data).toEqual(changed[0].json().data);
    expect((await post('2099-01-16T13:00:00+07:00')).statusCode).toBe(409);
    const scheduled = await app.inject({ url: '/api/v1/reservations?branchId=branch_central&date=2099-01-16', headers });
    expect(scheduled.json().data).toEqual(expect.arrayContaining([expect.objectContaining({ id })]));
    const audit = await pool.query('SELECT reason FROM audit_logs WHERE action=$1 AND entity_id=$2', ['RESERVATION_RESCHEDULED', id]);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.parse(audit.rows[0].reason)).toMatchObject({ reason: 'Khách yêu cầu đổi giờ' });
  } finally {
    await app.close();
    await pool.end();
  }
});

it.skipIf(!databaseUrl)('isolates roles by branch, separates purchasing and receiving, and scopes warehouse reads', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const prefix = 'access_' + randomUUID();
  const kitchen = prefix + '_kitchen';
  const cashier = prefix + '_cashier';
  const member = prefix + '_member';
  const buyer = prefix + '_buyer';
  const warehouse = prefix + '_warehouse';
  const outside = prefix + '_outside';

  const app = buildApp({
    repository: createPostgresRepository(pool), operationsRepository: createPostgresOperationsRepository(pool),
    billingRepository: createPostgresBillingRepository(pool), stationRepository: createPostgresStationRepository(pool)
  });

  async function login(email: string) {
    const response = await app.inject({ url: '/api/v1/auth/login', method: 'POST', payload: { email, password: 'luminex-demo' } });
    expect(response.statusCode).toBe(200);

    return { authorization: `Bearer ${String(response.json().data.token)}` };
  }

  try {
    await pool.query('INSERT INTO restaurants (id, name) VALUES ($1, $1)', [outside]);
    await pool.query(
      'INSERT INTO branches(id, restaurant_id, name, code) VALUES ($1, $4, $1, $1), ($2, $4, $2, $2), ($3, $3, $3, $3)',
      [kitchen, cashier, outside, 'rest_luminex']
    );
    await pool.query(`INSERT INTO users (id, email, display_name, password_hash)
      SELECT fixture, fixture || '@luminex.local', fixture, password_hash
      FROM unnest($1::text[]) AS fixture CROSS JOIN users WHERE users.id = 'usr_owner'`, [[member, buyer, warehouse]]);
    await pool.query(
      'INSERT INTO branch_memberships(user_id, branch_id) VALUES ($1,$4), ($1,$5), ($2,$5), ($3,$5), ($6,$4), ($6,$5)',
      [member, buyer, warehouse, kitchen, cashier, 'usr_owner']
    );
    await pool.query("INSERT INTO user_roles VALUES ($1,'CASHIER')", [member]);
    await pool.query(
      "INSERT INTO stock_locations(id, kind, label, restaurant_id) VALUES ($1, 'WAREHOUSE', $1, $1)", [outside]
    );
    await pool.query(`INSERT INTO ingredients (id, restaurant_id, name, purchase_unit, stock_unit, purchase_to_stock, standard_cost)
      VALUES ($1, $1, $1, 'kg', 'kg', 1, 100)`, [outside]);
    await pool.query("INSERT INTO stock_balances (location_id, ingredient_id, quantity, unit) VALUES ($1, $1, 50, 'kg')", [outside]);

    const owner = await login('admin@luminex.local');

    async function setRoles(branch: string, user: string, roles: string[]) {
      const response = await app.inject({
        method: 'POST', url: `/api/v1/branches/${branch}/memberships/${user}/set-roles`,
        headers: owner, payload: { roles }
      });

      expect(response.statusCode).toBe(200);
    }

    await setRoles(kitchen, member, ['KITCHEN']);
    await setRoles(cashier, buyer, ['PURCHASING']);
    await setRoles(cashier, warehouse, ['WAREHOUSE']);
    const memberAuth = await login(`${member}@luminex.local`);
    const buyerAuth = await login(`${buyer}@luminex.local`);
    const warehouseAuth = await login(`${warehouse}@luminex.local`);
    const access = await app.inject({ url: '/api/v1/auth/me', headers: memberAuth });
    expect(access.json().data.user.branchAccess[kitchen].roles).toEqual(['KITCHEN']);
    expect(access.json().data.user.branchAccess[cashier].roles).toEqual(['CASHIER']);

    expect((await app.inject({ url: `/api/v1/branches/${cashier}/billing`, headers: memberAuth })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/v1/branches/${kitchen}/billing`, headers: memberAuth })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/v1/stations/KITCHEN/tickets?branchId=${kitchen}`, headers: memberAuth })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/v1/stations/KITCHEN/tickets?branchId=${cashier}`, headers: memberAuth })).statusCode).toBe(403);

    const membershipPath = `/api/v1/branches/${cashier}/memberships`;
    const revokePayload = { reason: 'Kết thúc công việc tại chi nhánh' };
    const revokeHeaders = { ...owner, 'idempotency-key': randomUUID() };

    const revoke = () => app.inject({ method: 'POST', url: `${membershipPath}/${member}/revoke`,
      headers: revokeHeaders, payload: revokePayload
    });

    expect((await app.inject({ url: membershipPath, headers: memberAuth })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `${membershipPath}/usr_owner/revoke`, headers: revokeHeaders, payload: revokePayload })).statusCode).toBe(403);
    const revoked = await Promise.all([revoke(), revoke()]);
    expect(revoked.map((response) => response.statusCode), revoked[0].body).toEqual([200, 200]);
    expect((await app.inject({ url: `/api/v1/branches/${cashier}/billing`, headers: memberAuth })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/v1/stations/KITCHEN/tickets?branchId=${kitchen}`, headers: memberAuth })).statusCode).toBe(200);
    const remaining = await app.inject({ url: membershipPath, headers: owner });
    expect(remaining.statusCode, remaining.body).toBe(200);
    expect(remaining.json().data).not.toEqual(expect.arrayContaining([expect.objectContaining({ userId: member })]));

    const grant = await app.inject({ method: 'POST', url: `${membershipPath}/grant`,
      headers: { ...owner, 'idempotency-key': randomUUID() },
      payload: { email: `${member}@luminex.local`, roles: ['CASHIER'], reason: 'Bổ sung vào ca thu ngân' }
    });

    expect(grant.statusCode, grant.body).toBe(200);
    expect((await app.inject({ url: `/api/v1/branches/${cashier}/billing`, headers: memberAuth })).statusCode).toBe(200);

    const lifecycleAudit = await pool.query(`SELECT action, reason FROM audit_logs
      WHERE entity_id=$1 AND action IN ('BRANCH_MEMBERSHIP_GRANTED','BRANCH_MEMBERSHIP_REVOKED') ORDER BY occurred_at`, [member]);

    expect(lifecycleAudit.rows.map(({ action, reason }) => [action, JSON.parse(reason)])).toEqual([
      ['BRANCH_MEMBERSHIP_REVOKED', { before: ['CASHIER'], after: [], reason: revokePayload.reason }],
      ['BRANCH_MEMBERSHIP_GRANTED', { before: [], after: ['CASHIER'], reason: 'Bổ sung vào ca thu ngân' }]
    ]);

    const po = {
      branchId: cashier, supplierId: 'supplier_fresh',
      lines: [{ ingredientId: 'ingredient_chicken', orderedQuantity: 2, unit: 'kg' }]
    };

    const attemptPo = (auth: { authorization: string }) => app.inject({
      method: 'POST', url: '/api/v1/purchase-orders', headers: { ...auth, 'idempotency-key': randomUUID() }, payload: po
    });

    expect((await attemptPo(warehouseAuth)).statusCode).toBe(403);
    const created = await attemptPo(buyerAuth);
    expect(created.statusCode).toBe(201);
    const id = String(created.json().data.id);
    expect((await app.inject({
      method: 'POST', url: `/api/v1/purchase-orders/${id}/send`,
      headers: { ...buyerAuth, 'idempotency-key': randomUUID() }
    })).statusCode).toBe(200);

    const receiptPayload = { purchaseOrderId: id, branchId: cashier,
      lines: [{ ingredientId: 'ingredient_chicken', acceptedQuantity: 750, damagedQuantity: 250, rejectedQuantity: 0, unit: 'g' }] };

    const receiptKey = randomUUID();

    const attemptReceipt = (auth: { authorization: string }, key: string, payload = receiptPayload) => app.inject({
      method: 'POST', url: '/api/v1/goods-receipts/confirm', headers: { ...auth, 'idempotency-key': key }, payload
    });

    expect((await attemptReceipt(buyerAuth, randomUUID())).statusCode).toBe(403);
    const received = await Promise.all([attemptReceipt(warehouseAuth, receiptKey), attemptReceipt(warehouseAuth, receiptKey)]);
    expect(received.map((result) => result.statusCode)).toEqual([201, 201]);
    expect(received[0].json().data.id).toBe(received[1].json().data.id);
    expect((await attemptReceipt(warehouseAuth, receiptKey, { ...receiptPayload,
      lines: [{ ...receiptPayload.lines[0], acceptedQuantity: 1000 }]
    })).statusCode).toBe(409);

    const stock = await app.inject({ url: `/api/v1/boh/workspace?branchId=${cashier}`, headers: warehouseAuth });
    expect(stock.statusCode).toBe(200);
    expect(stock.json().data.purchaseOrders).toEqual([expect.objectContaining({
      status: 'PARTIALLY_RECEIVED', lines: [expect.objectContaining({ receivedQuantity: 1, unit: 'kg' })]
    })]);
    expect(stock.json().data.stockBalances).toEqual(expect.arrayContaining([
      expect.objectContaining({ locationId: 'location_warehouse', quantity: 42750, unit: 'g' })
    ]));
    expect(stock.json().data.stockBalances).not.toEqual(expect.arrayContaining([expect.objectContaining({ locationId: outside })]));
    expect(stock.json().data.ledger).toContainEqual(expect.objectContaining({ sourceId: received[0].json().data.id, quantityDelta: 750, unit: 'g' }));

    function command(path: string, payload?: Record<string, string | number | Array<Record<string, string | number>>>) {
      return app.inject({ method: 'POST', url: '/api/v1/' + path, headers: { ...owner, 'idempotency-key': randomUUID() }, payload });
    }

    const transferInput = { fromLocationId: 'location_warehouse', toLocationId: 'location_branch_central',
      reason: 'Chuyển nguyên liệu cho ca', lines: [{ ingredientId: 'ingredient_chicken', requestedQuantity: 30, unit: 'kg' }] };

    const transferRequests = await Promise.all([command('stock-requests', transferInput), command('stock-requests', transferInput)]);
    expect(transferRequests.map((result) => result.statusCode)).toEqual([201, 201]);
    const transfers = transferRequests.map((result) => String(result.json().data.id));
    const approvals = await Promise.all(transfers.map((id) => command('stock-requests/' + id + '/approve', {})));
    expect(approvals.map((result) => result.statusCode)).toEqual([200, 200]);
    const deliveries = await Promise.all(transfers.map((id) => command('stock-requests/' + id + '/ship', {})));
    expect(deliveries.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    const shipped = transfers[deliveries.findIndex((result) => result.statusCode === 200)];
    expect((await command('stock-requests/' + shipped + '/accept', {})).statusCode).toBe(200);

    const balances = await pool.query(`SELECT location_id, quantity::float8, unit FROM stock_balances
      WHERE ingredient_id = 'ingredient_chicken' ORDER BY location_id`);

    expect(balances.rows).toEqual([
      { location_id: 'location_branch_central', quantity: 38000, unit: 'g' },
      { location_id: 'location_warehouse', quantity: 12750, unit: 'g' }
    ]);

    const today = await pool.query<{ day: string }>('SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM branches WHERE id=$1', [cashier]);
    const businessDate = today.rows[0].day;

    const dailyCount = await command('daily-counts', { branchId: cashier, businessDate,
      lines: [{ ingredientId: 'ingredient_chicken', openingQuantity: 1, receivedQuantity: 0.25, closingQuantity: 1, unit: 'kg' }] });

    expect(dailyCount.statusCode).toBe(201);
    expect(dailyCount.json().data.lines[0]).toMatchObject({ openingQuantity: 1000, closingQuantity: 1000,
      receivedQuantity: 250, theoreticalSoldStatus: 'INCOMPLETE_THEORY', unit: 'g' });

    const loss = { branchId: cashier, ingredientId: 'ingredient_chicken', quantity: 0.5, unit: 'kg', reason: 'Hỏng sơ chế' };
    expect((await command('wastage', { ...loss, unit: 'ml' })).statusCode).toBe(422);
    const wastage = await command('wastage', loss);
    expect(wastage.statusCode).toBe(201);
    expect(wastage.json().data).toMatchObject({ quantity: 500, unit: 'g', standardPrice: 125000, value: 62500 });

    const periodPath = `branches/${cashier}/inventory-periods/${businessDate}`;
    const reason = { reason: 'Chốt kiểm kê sau đối soát' };
    expect((await command(`${periodPath}/lock`, reason)).statusCode).toBe(409);
    const countPath = `daily-counts/${dailyCount.json().data.id}`;
    const wastagePath = `wastage/${wastage.json().data.id}`;
    expect((await command(`${countPath}/submit`)).statusCode).toBe(200);
    expect((await command(`${wastagePath}/submit`)).statusCode).toBe(200);
    expect((await command(`${wastagePath}/reject`, { reason: '  ' })).statusCode).toBe(422);
    expect((await command(`${wastagePath}/reject`, { reason: 'Cần đối chiếu chứng từ' })).json().data.status).toBe('REJECTED');
    expect((await command(`${wastagePath}/submit`)).statusCode).toBe(200);
    const reportUrl = `/api/v1/dashboard/summary?branchIds=${cashier}`;
    const pendingReport = await app.inject({ url: reportUrl, headers: owner });
    expect(pendingReport.json().data.summary).toMatchObject({ pendingWastage: { value: 1 }, wastageValue: { value: 0 } });
    expect((await command(`${wastagePath}/approve`)).json().data.status).toBe('APPROVED');
    expect((await command(`${countPath}/approve`)).json().data.status).toBe('APPROVED');
    const closed = await command(`${periodPath}/lock`, reason);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().data).toMatchObject({ locked: true, businessDate });
    expect((await command('wastage', loss)).json().error.code).toBe('PERIOD_LOCKED');

    const frozen = await pool.query(
      'SELECT status FROM daily_counts WHERE branch_id=$1 UNION ALL SELECT status FROM wastage_records WHERE branch_id=$1', [cashier]
    );

    expect(frozen.rows.map(({ status }) => status)).toEqual(['LOCKED', 'LOCKED']);
    const postedReport = await app.inject({ url: reportUrl, headers: owner });
    expect(postedReport.json().data.summary).toMatchObject({ pendingWastage: { value: 0 }, wastageValue: { value: 62500 } });
    expect((await command(`${periodPath}/reopen`, { reason: 'Mở lại theo duyệt vận hành' })).json().data).toMatchObject({ locked: false });
    expect((await command('wastage', loss)).statusCode).toBe(201);

    await setRoles(cashier, member, []);
    expect((await app.inject({ url: `/api/v1/branches/${cashier}/billing`, headers: memberAuth })).statusCode).toBe(403);
    const audited = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'BRANCH_ROLES_SET' AND entity_id = $1", [member]);
    expect(audited.rowCount).toBe(2);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);
