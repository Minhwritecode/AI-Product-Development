import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createPostgresRepository } from '../platform/postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('publishes bilingual prep estimates per branch and excludes sold-out dishes', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool), insightsPool: pool });
  const [branchA, branchB, outsider, category, menuItem, area, table, session, order, ticket] = Array.from({ length: 10 }, () => randomUUID());
  const path = (branchId: string) => `/api/v1/branches/${branchId}/quick-menu`;
  const guest = (branchId: string) => app.inject(`/api/v1/guest/front-door/quick-menu?branchId=${branchId}`);

  try {
    await pool.query("INSERT INTO branches(id,restaurant_id,name,code) SELECT id,'rest_luminex',id,id FROM unnest($1::text[]) id", [[branchA, branchB, outsider]]);
    await pool.query("INSERT INTO branch_memberships(user_id,branch_id) VALUES('usr_owner',$1),('usr_owner',$2)", [branchA, branchB]);
    await pool.query("INSERT INTO menu_categories(id,restaurant_id,name) VALUES($1,'rest_luminex',$1)", [category]);
    await pool.query(`INSERT INTO menu_items(id,restaurant_id,category_id,name,price,status,station_code)
      VALUES($1,'rest_luminex',$2,'Gỏi',65000,'PUBLISHED','KITCHEN')`, [menuItem, category]);

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
    const headers = { authorization: `Bearer ${login.json<{ data: { token: string } }>().data.token}` };
    const settings = { nameVi: 'Gỏi gà', nameEn: 'Chicken salad', prepMinMinutes: 5, prepMaxMinutes: 10, enabled: true, version: 0 };

    const save = (key: string, payload = settings, branch = branchA) => app.inject({
      method: 'POST', url: `${path(branch)}/${menuItem}/save`, headers: { ...headers, 'idempotency-key': key }, payload
    });

    expect((await app.inject(path(branchA))).statusCode).toBe(401);
    expect((await app.inject({ url: path(outsider), headers })).statusCode).toBe(403);
    expect((await save(randomUUID(), { ...settings, prepMaxMinutes: 4 })).statusCode).toBe(422);

    const key = randomUUID();
    const writes = await Promise.all([save(key), save(key)]);

    expect(writes.map((result) => result.statusCode), writes[0].body).toEqual([200, 200]);
    expect(writes[0].json().data.version).toBe(1);
    expect((await save(key, { ...settings, prepMaxMinutes: 12 })).statusCode).toBe(409);
    expect((await save(randomUUID(), settings)).statusCode).toBe(409);
    expect((await save(randomUUID(), { ...settings, prepMaxMinutes: 22 }, branchB)).statusCode).toBe(200);

    const config = await app.inject({ url: path(branchA), headers });

    expect(config.statusCode, config.body).toBe(200);
    expect(config.json().data.items).toContainEqual(expect.objectContaining({ menuItemId: menuItem, settings: { ...settings, version: 1 } }));

    const listed = await guest(branchA);

    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.json().data.items).toEqual([{ menuItemId: menuItem, nameVi: 'Gỏi gà', nameEn: 'Chicken salad',
      prepMinMinutes: 5, prepMaxMinutes: 10, price: '65000.00', currency: 'VND' }]);

    await pool.query("INSERT INTO areas(id,branch_id,name) VALUES($1,$2,'Test')", [area, branchA]);
    await pool.query("INSERT INTO restaurant_tables(id,area_id,label,capacity) VALUES($1,$2,'T01',4)", [table, area]);
    await pool.query(`INSERT INTO service_sessions(id,branch_id,table_id,party_size,source_type,opened_by)
      VALUES($1,$2,$3,2,'WALK_IN','usr_owner')`, [session, branchA, table]);
    await pool.query("INSERT INTO orders(id,branch_id,service_session_id,round_number,course_policy,created_by) VALUES($1,$2,$3,1,'AS_READY','usr_owner')", [order, branchA, session]);
    await pool.query("INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,snapshot) VALUES($1,$2,$3,'KITCHEN','{}')", [ticket, order, branchA]);
    await pool.query(`INSERT INTO branch_menu_availability(branch_id,menu_item_id,status,ticket_id,reason)
      VALUES($1,$2,'SOLD_OUT',$3,'Hết nguyên liệu')`, [branchA, menuItem, ticket]);

    expect((await guest(branchA)).json().data.items).toEqual([]);
    expect((await guest(branchB)).json().data.items[0].prepMaxMinutes).toBe(22);
    expect((await save(randomUUID(), { ...settings, version: 1, enabled: false }, branchB)).statusCode).toBe(200);
    expect((await guest(branchB)).json().data.items).toEqual([]);

    const audits = await pool.query("SELECT 1 FROM audit_logs WHERE branch_id=$1 AND action='QUICK_MENU_SAVE' AND entity_id=$2", [branchA, menuItem]);

    expect(audits.rowCount).toBe(1);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);
