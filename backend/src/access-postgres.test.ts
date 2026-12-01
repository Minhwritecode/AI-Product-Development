import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from './app.js';
import { createPostgresBillingRepository } from './billing/postgres-repository.js';
import { createPostgresOperationsRepository } from './operations/postgres-repository.js';
import { createPostgresRepository } from './platform/postgres-repository.js';
import { createPostgresStationRepository } from './station/postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

if (databaseUrl) {
  it('isolates roles by branch, separates purchasing and receiving, and scopes warehouse reads', async () => {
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

      const attemptReceipt = (auth: { authorization: string }) => app.inject({
        method: 'POST', url: '/api/v1/goods-receipts/confirm', headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { purchaseOrderId: id, branchId: cashier, lines: [{ ingredientId: 'ingredient_chicken', acceptedQuantity: 1, damagedQuantity: 0, rejectedQuantity: 0, unit: 'kg' }] }
      });

      expect((await attemptReceipt(buyerAuth)).statusCode).toBe(403);
      expect((await attemptReceipt(warehouseAuth)).statusCode).toBe(201);

      const stock = await app.inject({ url: `/api/v1/boh/workspace?branchId=${cashier}`, headers: warehouseAuth });
      expect(stock.statusCode).toBe(200);
      expect(stock.json().data.stockBalances).toEqual(expect.arrayContaining([expect.objectContaining({ locationId: 'location_warehouse' })]));
      expect(stock.json().data.stockBalances).not.toEqual(expect.arrayContaining([expect.objectContaining({ locationId: outside })]));

      await setRoles(cashier, member, []);
      expect((await app.inject({ url: `/api/v1/branches/${cashier}/billing`, headers: memberAuth })).statusCode).toBe(403);
      const audited = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'BRANCH_ROLES_SET' AND entity_id = $1", [member]);
      expect(audited.rowCount).toBe(2);
    } finally {
      await app.close();
      await pool.end();
    }
  }, 15_000);
}
