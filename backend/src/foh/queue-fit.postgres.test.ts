import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import type { Actor } from '../platform/types.js';
import { createPostgresFohRepository } from './postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('matches queue size against open areas and unheld branch tables in PostgreSQL', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const suffix = randomUUID().slice(0, 8);
  const branchId = 'fit_' + suffix;
  const mainArea = branchId + '_main';
  const closedArea = branchId + '_closed';
  const heldTable = branchId + '_held';
  const repository = createPostgresFohRepository(pool);

  const host: Actor = { id: 'usr_owner', email: 'admin@luminex.local', displayName: 'Host', roles: ['HOST'],
    permissions: ['queue:read', 'queue:write'], branchIds: [branchId], restaurantIds: ['rest_luminex'] };

  try {
    await pool.query('INSERT INTO branches (id, restaurant_id, name, code) VALUES ($1, $2, $3, $1)', [branchId, 'rest_luminex', 'Queue fit fixture']);
    await pool.query(`INSERT INTO areas (id, branch_id, name, status) VALUES
      ($1, $3, 'Main', 'ACTIVE'), ($2, $3, 'Closed', 'INACTIVE')`, [mainArea, closedArea, branchId]);
    await pool.query(`INSERT INTO restaurant_tables (id, area_id, label, capacity, status) VALUES
      ($1, $4, 'B02', 2, 'READY'),
      ($2, $4, 'B06', 6, 'HELD'),
      ($3, $5, 'C08', 8, 'READY')`, [branchId + '_small', heldTable, branchId + '_closed_table', mainArea, closedArea]);
    await pool.query(`INSERT INTO table_holds (id, branch_id, table_id, party_size, expires_at, created_by)
      VALUES ($3, $1, $2, 6, now() + interval '10 minutes', 'usr_owner')`, [branchId, heldTable, branchId + '_hold']);
    await pool.query(`INSERT INTO queue_entries
      (id, branch_id, queue_code, access_token_hash, party_size, time_budget_minutes, language, created_at)
      VALUES ($2, $1, 'L601', $2, 6, 30, 'vi', now() - interval '1 minute'),
        ($3, $1, 'L202', $3, 2, 30, 'vi', now())`, [branchId, branchId + '_six', branchId + '_two']);

    const activeHold = await repository.listQueue(host, branchId);
    expect(activeHold.map((entry) => entry.tableFit)).toEqual([
      { status: 'NO_TABLE' },
      { status: 'RECOMMENDED', table: { label: 'B02', capacity: 2 }, earlierWaiting: [{ queueCode: 'L601', partySize: 6 }] }
    ]);

    await pool.query("UPDATE table_holds SET expires_at = now() - interval '1 second' WHERE id = $1", [branchId + '_hold']);
    const expiredHold = await repository.listQueue(host, branchId);
    expect(expiredHold.map((entry) => entry.tableFit)).toEqual([
      { status: 'RECOMMENDED', table: { label: 'B06', capacity: 6 }, earlierWaiting: [] },
      { status: 'FITS', table: { label: 'B02', capacity: 2 } }
    ]);
    await expect(repository.listQueue(host, 'branch_central')).rejects.toMatchObject({ statusCode: 403 });

    await expect(repository.commandQueue(host, branchId + '_two', 'call', suffix)).rejects.toMatchObject({ statusCode: 422 });
    const reason = 'Khách nhóm nhỏ cần được hỗ trợ trước.';

    await repository.commandQueue(host, branchId + '_two', 'call', suffix, reason);
    const audit = await pool.query<{ reason: string }>("SELECT reason FROM audit_logs WHERE branch_id = $1 AND action = 'QUEUE_CALL'", [branchId]);
    expect(audit.rows).toEqual([{ reason }]);
  } finally {
    await pool.query('DELETE FROM audit_logs WHERE branch_id = $1', [branchId]);
    await pool.query('DELETE FROM queue_entries WHERE branch_id = $1', [branchId]);
    await pool.query('DELETE FROM table_holds WHERE branch_id = $1', [branchId]);
    await pool.query('DELETE FROM restaurant_tables WHERE area_id IN ($1, $2)', [mainArea, closedArea]);
    await pool.query('DELETE FROM areas WHERE branch_id = $1', [branchId]);
    await pool.query('DELETE FROM branches WHERE id = $1', [branchId]);
    await pool.end();
  }
});
