import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createPostgresRepository } from '../platform/postgres-repository.js';
import { createPostgresOperationsRepository } from './postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('counts comparable stock mismatches and traces the exact documents and served recipe version for a branch day', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool), operationsRepository: createPostgresOperationsRepository(pool), insightsPool: pool });
  const fixture = randomUUID();

  const id = (name: string) => `variance-${name}-${fixture}`;

  const branch = id('branch');
  const otherBranch = id('other-branch');
  const location = id('location');
  const otherLocation = id('other-location');
  const protein = id('protein');
  const greens = id('greens');
  const liquid = id('liquid');
  const day = '2025-02-07';
  const path = `/api/v1/branches/${branch}/inventory-variance`;

  try {
    await pool.query(`INSERT INTO branches(id,restaurant_id,name,code,timezone) VALUES
      ($1,'rest_luminex',$1,$1,'Asia/Ho_Chi_Minh'), ($2,'rest_luminex',$2,$2,'Asia/Ho_Chi_Minh')`, [branch, otherBranch]);
    await pool.query("INSERT INTO branch_memberships(user_id,branch_id) VALUES('usr_owner',$1)", [branch]);
    await pool.query(`INSERT INTO stock_locations(id,branch_id,kind,label,restaurant_id) VALUES
      ($1,$2,'BRANCH','Kho thử nghiệm','rest_luminex'), ($3,$4,'BRANCH','Chi nhánh khác','rest_luminex')`, [location, branch, otherLocation, otherBranch]);
    await pool.query(`INSERT INTO ingredients(id,restaurant_id,name,purchase_unit,stock_unit,purchase_to_stock,standard_cost)
      VALUES ($1,'rest_luminex',$1,'l','ml',1000,1000), ($2,'rest_luminex',$2,'kg','g',1000,1000),
        ($3,'rest_luminex',$3,'kg','g',1000,1000)`, [liquid, protein, greens]);
    await pool.query(`INSERT INTO stock_balances(location_id,ingredient_id,quantity,unit) VALUES
      ($1,$4,151,'g'), ($1,$2,75,'ml'), ($1,$5,9,'g'), ($3,$4,200,'g')`, [location, liquid, otherLocation, protein, greens]);

    await pool.query(`INSERT INTO daily_counts(id,branch_id,business_date,status) VALUES ($1,$2,$3,'APPROVED')`, [id('count'), branch, day]);
    await pool.query(`INSERT INTO daily_count_lines(daily_count_id,ingredient_id,opening_quantity,received_quantity,
      theoretical_sold_quantity,theoretical_sold_status,closing_quantity,variance_quantity,unit) VALUES
      ($1,$3,100,0,5,'AVAILABLE',95,0,'g'), ($1,$2,100,20,10,'AVAILABLE',100,10,'ml'),
      ($1,$4,35,0,NULL,'NOT_AVAILABLE',9,26,'g')`, [id('count'), liquid, protein, greens]);
    await pool.query(`INSERT INTO stock_day_lines(branch_id,business_date,ingredient_id,unit,opening_quantity,opened_at,
      opened_by,closing_quantity,closed_at,closed_by,served_usage,movement_delta,recorded_waste)
      VALUES ($1,$2,$3,'g',150,'2025-02-07T03:00Z','usr_owner',80,'2025-02-07T10:00Z','usr_owner',90,50,20)`, [branch, day, protein]);

    await pool.query(`INSERT INTO purchase_orders(id,restaurant_id,branch_id,supplier_id) VALUES
      ($1,'rest_luminex',$2,'supplier_fresh'), ($3,'rest_luminex',$4,'supplier_fresh')`, [id('po'), branch, id('other-po'), otherBranch]);
    await pool.query(`INSERT INTO goods_receipts(id,branch_id,purchase_order_id,status,confirmed_at) VALUES
      ($1,$2,$3,'CONFIRMED','2025-02-07T04:00Z'), ($4,$5,$6,'CONFIRMED','2025-02-07T04:00Z')`,
    [id('receipt'), branch, id('po'), id('other-receipt'), otherBranch, id('other-po')]);
    await pool.query(`INSERT INTO goods_receipt_lines(goods_receipt_id,ingredient_id,accepted_quantity,damaged_quantity,unit) VALUES
      ($1,$3,50,2,'g'), ($2,$3,25,0,'g')`, [id('receipt'), id('other-receipt'), protein]);

    await pool.query(`INSERT INTO stock_requests(id,from_location_id,to_location_id,status,reason,created_at,updated_at) VALUES
      ($1,'location_warehouse',$2,'CLOSED','Bổ sung bếp','2025-02-06T04:00Z','2025-02-08T04:00Z')`, [id('transfer'), location]);
    await pool.query(`INSERT INTO stock_request_lines(stock_request_id,ingredient_id,requested_quantity,shipped_quantity,received_quantity,unit)
      VALUES ($1,$2,55,55,50,'g')`, [id('transfer'), protein]);
    await pool.query(`INSERT INTO inventory_ledger(id,location_id,ingredient_id,quantity_delta,unit,event_type,source_type,source_id,actor_id,created_at) VALUES
      ($1,$2,$6,50,'g','STOCK_RECEIVED','STOCK_REQUEST',$3,'usr_owner','2025-02-07T05:00Z'),
      ($4,$2,$6,20,'g','STOCK_RECEIVED','STOCK_REQUEST',$3,'usr_owner','2025-02-07T02:00Z'),
      ($5,$2,$7,9,'ml','OPENING','OPENING',$5,'usr_owner','2025-02-07T07:00Z')`,
    [id('movement'), location, id('transfer'), id('before-opening'), id('mixed'), protein, greens]);

    await pool.query(`INSERT INTO wastage_records(id,branch_id,ingredient_id,quantity,unit,reason,standard_price,value,status,created_at) VALUES
      ($1,$2,$6,20,'g','Đổ khay',1,20,'SUBMITTED','2025-02-07T06:00Z'),
      ($3,$2,$6,30,'g','Sau chốt',1,30,'APPROVED','2025-02-07T10:00Z'),
      ($4,$5,$6,11,'g','Chi nhánh khác',1,11,'APPROVED','2025-02-07T06:00Z')`,
    [id('waste'), branch, id('after-closing'), id('other-waste'), otherBranch, protein]);

    await pool.query("INSERT INTO areas(id,branch_id,name) VALUES ($1,$2,'Bếp')", [id('area'), branch]);
    await pool.query("INSERT INTO restaurant_tables(id,area_id,label,capacity) VALUES ($1,$2,'T01',4)", [id('table'), id('area')]);
    await pool.query(`INSERT INTO service_sessions(id,branch_id,table_id,party_size,status,source_type,opened_by)
      VALUES ($1,$2,$3,2,'CLOSED','WALK_IN','usr_owner')`, [id('session'), branch, id('table')]);
    await pool.query(`INSERT INTO orders(id,branch_id,service_session_id,status,round_number,created_by)
      VALUES ($1,$2,$3,'SENT',1,'usr_owner')`, [id('order'), branch, id('session')]);
    await pool.query("INSERT INTO menu_categories(id,restaurant_id,name) VALUES ($1,'rest_luminex',$1)", [id('category')]);
    await pool.query(`INSERT INTO menu_items(id,restaurant_id,category_id,name,price,station_code)
      VALUES ($1,'rest_luminex',$2,'Gà mới',10000,'KITCHEN')`, [id('menu'), id('category')]);
    await pool.query(`INSERT INTO recipe_versions(id,menu_item_id,version,station_code,status) VALUES
      ($1,$3,1,'KITCHEN','RETIRED'), ($2,$3,2,'KITCHEN','PUBLISHED')`, [id('old-recipe'), id('new-recipe'), id('menu')]);
    await pool.query(`INSERT INTO order_lines(id,order_id,menu_item_id,item_name,unit_price,currency,quantity,station_code,recipe_version_id)
      VALUES ($1,$2,$3,'Gà lúc bán',10000,'VND',3,'KITCHEN',$4)`, [id('line'), id('order'), id('menu'), id('old-recipe')]);
    await pool.query(`INSERT INTO order_line_recipe_usage(order_line_id,ingredient_id,unit,quantity_per_item) VALUES
      ($1,$2,'g',30)`, [id('line'), protein]);
    await pool.query(`INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,status,snapshot,served_at)
      VALUES ($1,$2,$3,'KITCHEN','SERVED','{}','2025-02-07T08:00Z')`, [id('ticket'), id('order'), branch]);

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
    const headers = { authorization: `Bearer ${login.json<{ data: { token: string } }>().data.token}` };

    expect((await app.inject(path)).statusCode).toBe(401);
    expect((await app.inject({ url: `/api/v1/branches/${otherBranch}/inventory-variance`, headers })).statusCode).toBe(403);
    const summary = await app.inject({ url: `/api/v1/dashboard/summary?branchId=${branch}`, headers });
    expect(summary.statusCode, summary.body).toBe(200);
    expect(summary.json().data.summary.varianceValue).toEqual({ unit: 'COUNT', value: 2, sourceCount: 2 });
    expect(summary.json().data.discrepancies).toContainEqual(expect.objectContaining({
      ingredientId: greens, branchId: branch, status: 'UNIT_REVIEW', ledgerQuantity: null, varianceQuantity: null
    }));

    const report = await app.inject({ url: `${path}?day=${day}`, headers });
    expect(report.statusCode, report.body).toBe(200);
    expect(report.json().data.items).toHaveLength(3);
    expect(report.json().data.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ ingredientId: protein, source: 'STOCK_DAY', status: 'MISMATCH', variance: '10.000000' }),
      expect.objectContaining({ ingredientId: liquid, source: 'DAILY_COUNT', status: 'MISMATCH', unit: 'ml', variance: '10.000000' }),
      expect.objectContaining({ ingredientId: greens, status: 'INCOMPLETE_THEORY', missingTheory: true, variance: null })
    ]));

    const detailPath = `${path}/${protein}?day=${day}`;
    const detail = await app.inject({ url: detailPath, headers });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().data).toMatchObject({
      timezone: 'Asia/Ho_Chi_Minh', from: '2025-02-07T03:00:00.000Z', to: '2025-02-07T10:00:00.000Z',
      receipts: [expect.objectContaining({ id: id('receipt'), purchaseOrderId: id('po') })],
      transfers: [expect.objectContaining({ id: id('transfer'), received: '50.000000' })],
      waste: [expect.objectContaining({ id: id('waste'), status: 'SUBMITTED' })],
      recipes: [expect.objectContaining({ id: id('old-recipe'), version: 1, dish: 'Gà lúc bán', theoreticalUsage: '90.000000' })],
      movements: [expect.objectContaining({ id: id('movement'), sourceId: id('transfer') })]
    });

    const ledgerScope = await app.inject({ url: `${detailPath}&locationId=${location}`, headers });
    expect(ledgerScope.statusCode, ledgerScope.body).toBe(200);
    expect(ledgerScope.json().data).toMatchObject({ from: '2025-02-06T17:00:00.000Z', count: null });
    expect(ledgerScope.json().data.movements).toHaveLength(2);
    expect((await app.inject({ url: `${detailPath}&locationId=${otherLocation}`, headers })).statusCode).toBe(404);
    expect((await app.inject({ url: `${path}?day=2025-02-31`, headers })).statusCode).toBe(422);
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);
