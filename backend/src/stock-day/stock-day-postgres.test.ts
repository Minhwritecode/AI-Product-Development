import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createPostgresRepository } from '../platform/postgres-repository.js';

const databaseUrl = process.env.STOCK_DAY_TEST_DATABASE_URL ?? process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('keeps stock-day opening, reported losses and closing discrepancy scoped and replay-safe', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool), insightsPool: pool });
  const fixture = randomUUID();
  const branchId = `stock-day-fixture-${fixture}`;
  const ingredientId = `stock-day-item-${fixture}`;
  const locationId = `stock-day-location-${fixture}`;
  const path = `/api/v1/branches/${branchId}/stock-day`;

  try {
    await pool.query("INSERT INTO branches (id,restaurant_id,name,code) VALUES ($1,'rest_luminex',$1,$1)", [branchId]);
    await pool.query("INSERT INTO branch_memberships (user_id,branch_id) VALUES ('usr_owner',$1)", [branchId]);
    await pool.query(`INSERT INTO ingredients (id,restaurant_id,name,purchase_unit,stock_unit,purchase_to_stock,standard_cost)
      VALUES ($1,'rest_luminex',$1,'kg','g',1000,100000)`, [ingredientId]);
    await pool.query(`INSERT INTO stock_locations(id, branch_id, kind, label, restaurant_id)
      VALUES ($1,$2,'BRANCH',$1,'rest_luminex')`, [locationId, branchId]);
    await pool.query("INSERT INTO stock_reorder_points(location_id,ingredient_id,reorder_point,unit) VALUES ($1,$2,250,'g')", [locationId, ingredientId]);

    const login = async (email: string, password: string) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
      expect(response.statusCode, response.body).toBe(200);

      return { authorization: `Bearer ${String(response.json().data.token)}` };
    };

    const headers = await login('admin@luminex.local', 'luminex-demo');
    const read = () => app.inject({ url: path, headers });
    const initial = await read();
    expect(initial.statusCode, initial.body).toBe(200);
    const date = String(initial.json().data.businessDate);

    const command = (action: string, payload: Record<string, number | string>, key: string = randomUUID(), access = headers) => app.inject({
      method: 'POST', url: `${path}/${action}`, headers: { ...access, 'idempotency-key': key },
      payload: { date, ingredientId, ...payload }
    });

    const fresh = (await read()).json().data;
    expect(fresh.items).toContainEqual(expect.objectContaining({ ingredientId, opening: null, reorderPoint: '250.000000' }));
    expect((await command('record-closing', { quantity: 100 })).statusCode).toBe(409);

    const open = await command('record-opening', { quantity: 450, expectedDemand: 400 });
    expect(open.statusCode, open.body).toBe(200);
    const opened = (await read()).json().data;
    expect(opened.items).toContainEqual(expect.objectContaining({ ingredientId, opening: '450.000000', expectedDemand: '400.000000', suggestedQuantity: '0' }));
    expect((await command('record-opening', { quantity: 400 })).statusCode).toBe(409);

    const kitchenEmail = `stock-day-kitchen-${fixture}@luminex.local`;

    const kitchenAccount = await app.inject({ method: 'POST', url: `/api/v1/branches/${branchId}/accounts`,
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: { displayName: 'Bếp kiểm thử', email: kitchenEmail, password: 'test-stock-day-password', roles: ['KITCHEN'] } });

    expect(kitchenAccount.statusCode, kitchenAccount.body).toBe(201);

    const kitchen = await login(kitchenEmail, 'test-stock-day-password');
    const form = await app.inject({ url: `${path}/incident-form`, headers: kitchen });

    expect(form.statusCode, form.body).toBe(200);
    expect(form.json().data).toEqual({ date, locked: false, ingredients: [{ ingredientId, name: ingredientId, unit: 'g' }] });
    expect((await app.inject({ url: path, headers: kitchen })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/v1/branches/branch_central/stock-day/incident-form', headers: kitchen })).statusCode).toBe(403);

    const incidentKey = randomUUID();
    const incident = { category: 'SPILL_BREAKAGE', quantity: 90, note: 'Đổ khay tại khu sơ chế' };
    const attempts = await Promise.all([command('report-incident', incident, incidentKey, kitchen), command('report-incident', incident, incidentKey, kitchen)]);
    expect(attempts.map((response) => response.statusCode), attempts[0].body).toEqual([200, 200]);
    expect(attempts[0].json().data).toEqual(attempts[1].json().data);
    expect((await command('report-incident', { ...incident, quantity: 95 }, incidentKey, kitchen)).statusCode).toBe(409);
    const reported = (await read()).json().data;
    expect(reported.items).toContainEqual(expect.objectContaining({ ingredientId, servedUsage: null, recordedWaste: '90.000000' }));
    expect(reported.incidents).toHaveLength(1);

    const result = await pool.query(`
      SELECT t.title,w.quantity::text,w.status
      FROM stock_day_incidents i JOIN operational_tasks t ON t.id=i.task_id JOIN wastage_records w ON w.id=i.wastage_id
      WHERE i.branch_id=$1`, [branchId]);

    expect(result.rows).toEqual([{ title: `Đổ, vỡ · ${ingredientId}`, quantity: '90.000000', status: 'SUBMITTED' }]);

    const noSalesId = `stock-day-idle-${fixture}`;
    await pool.query(`INSERT INTO ingredients(id,restaurant_id,name,purchase_unit,stock_unit,purchase_to_stock,standard_cost)
      VALUES ($1,'rest_luminex',$1,'kg','g',1000,100000)`, [noSalesId]);
    await pool.query("INSERT INTO daily_counts(id,branch_id,business_date,status) VALUES ($1,$2,$3::date-1,'APPROVED')", [fixture, branchId, date]);
    await pool.query(`INSERT INTO daily_count_lines(daily_count_id,ingredient_id,opening_quantity,received_quantity,
      theoretical_sold_quantity,theoretical_sold_status,closing_quantity,variance_quantity,unit)
      VALUES ($1,$2,700,0,600,'AVAILABLE',100,0,'g')`, [fixture, noSalesId]);

    expect((await command('record-opening', { ingredientId: noSalesId, quantity: 500, reorderPoint: 650 })).statusCode).toBe(200);
    expect((await read()).json().data.items).toContainEqual(expect.objectContaining({ ingredientId: noSalesId,
      expectedDemand: '600.000000', forecastDays: 1, reorderPoint: '650.000000', suggestedQuantity: '150.000000' }));
    expect((await command('record-closing', { ingredientId: noSalesId, quantity: 460 })).statusCode).toBe(200);
    expect((await read()).json().data.items).toContainEqual(expect.objectContaining({ ingredientId: noSalesId,
      closing: '460.000000', servedUsage: null, unexplained: null }));

    const [areaId, tableId, sessionId, orderId, lineId, recipeId, ticketId, menuId, categoryId] = Array.from({ length: 9 }, () => randomUUID());
    await pool.query("INSERT INTO areas(id,branch_id,name) VALUES ($1,$2,'Stock day')", [areaId, branchId]);
    await pool.query("INSERT INTO restaurant_tables(id,area_id,label,capacity) VALUES ($1,$2,'T01',4)", [tableId, areaId]);
    await pool.query(`INSERT INTO service_sessions(id,branch_id,table_id,party_size,status,source_type,opened_by)
      VALUES ($1,$2,$3,2,'CLOSED','WALK_IN','usr_owner')`, [sessionId, branchId, tableId]);
    await pool.query(`INSERT INTO orders(id,branch_id,service_session_id,status,round_number,created_by)
      VALUES ($1,$2,$3,'SENT',1,'usr_owner')`, [orderId, branchId, sessionId]);
    await pool.query("INSERT INTO menu_categories(id,restaurant_id,name) VALUES ($1,'rest_luminex',$1)", [categoryId]);
    await pool.query(`INSERT INTO menu_items(id,restaurant_id,category_id,name,price,station_code)
      VALUES ($1,'rest_luminex',$2,'Gà',10000,'KITCHEN')`, [menuId, categoryId]);
    await pool.query("INSERT INTO recipe_versions(id,menu_item_id,version,station_code) VALUES ($1,$2,1,'KITCHEN')", [recipeId, menuId]);
    await pool.query(`INSERT INTO order_lines(id,order_id,menu_item_id,item_name,unit_price,currency,quantity,station_code,recipe_version_id)
      VALUES ($1,$2,$3,'Gà',10000,'VND',3,'KITCHEN',$4)`, [lineId, orderId, menuId, recipeId]);
    await pool.query(`INSERT INTO order_line_recipe_usage(order_line_id,ingredient_id,unit,quantity_per_item)
      VALUES ($1,$2,'g',140)`, [lineId, ingredientId]);
    await pool.query(`INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,status,snapshot,served_at)
      VALUES ($1,$2,$3,'KITCHEN','SERVED','{}',clock_timestamp())`, [ticketId, orderId, branchId]);
    await pool.query(`INSERT INTO inventory_ledger(id,location_id,ingredient_id,quantity_delta,unit,event_type,source_type,source_id,actor_id)
      VALUES ($1,$2,$3,100,'g','STOCK_RECEIVED','STOCK_REQUEST',$1,'usr_owner')`, [fixture, locationId, ingredientId]);

    const live = (await read()).json().data;
    expect(live.items).toContainEqual(expect.objectContaining({ ingredientId, servedUsage: '420.000000', remaining: '40.000000', risk: 'ABOVE_FORECAST' }));
    const close = await command('record-closing', { quantity: 20 });
    expect(close.statusCode, close.body).toBe(200);
    const final = (await read()).json().data;
    expect(final.items).toContainEqual(expect.objectContaining({ ingredientId, movement: '100.000000', closing: '20.000000', unexplained: '20.000000', risk: null }));

    const workerEmail = `stock-day-${fixture}@luminex.local`;

    const account = await app.inject({ method: 'POST', url: '/api/v1/branches/branch_central/accounts',
       headers: { ...headers, 'idempotency-key': randomUUID() },
       payload: { displayName: 'Thu ngân kiểm thử', email: workerEmail, password: 'test-stock-day-password', roles: ['CASHIER'] } });

    expect(account.statusCode, account.body).toBe(201);
    const worker = await login(workerEmail, 'test-stock-day-password');
    expect((await app.inject({ url: path, headers: worker })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/v1/branches/branch_central/stock-day/record-opening',
      headers: { ...worker, 'idempotency-key': randomUUID() }, payload: { date, ingredientId, quantity: 2 } })).statusCode).toBe(403);

    const alerts = await pool.query("SELECT count(*)::int AS total FROM operational_tasks WHERE branch_id=$1 AND required_role='MANAGER'", [branchId]);
    expect(alerts.rows[0].total).toBe(2);
    expect((await command('report-incident', { category: 'RUSH', note: 'Khách đông hơn dự kiến' })).statusCode).toBe(409);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);
