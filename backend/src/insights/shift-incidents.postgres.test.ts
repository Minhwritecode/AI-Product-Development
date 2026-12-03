import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createPostgresRepository } from '../platform/postgres-repository.js';

const databaseUrl = process.env.ACCESS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)('lists branch source records and receives an incident exactly once on concurrent retry', async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = buildApp({ repository: createPostgresRepository(pool), insightsPool: pool });
  const branch = `incident_branch_${randomUUID()}`;
  const other = `${branch}_other`;
  const task = `stock-day-task_${randomUUID()}`;
  const otherTask = `stock-day-task_${randomUUID()}`;
  const path = `/api/v1/branches/${branch}/shift-incidents`;

  try {
    await pool.query('INSERT INTO branches(id,restaurant_id,name,code) VALUES($1,\'rest_luminex\',$1,$1),($2,\'rest_luminex\',$2,$2)', [branch, other]);
    await pool.query("INSERT INTO branch_memberships(user_id,branch_id) VALUES('usr_owner',$1)", [branch]);
    await pool.query(`INSERT INTO operational_tasks(id,branch_id,title,source_type,required_role)
      VALUES($1,$2,'Hao hụt kiểm thử','EXCEPTION','MANAGER'),($3,$4,'Cảnh báo chi nhánh khác','EXCEPTION','MANAGER')`, [task, branch, otherTask, other]);

    const [area, table, tableToClean, session, order, delayed, shortage, qr, cleaning] = Array.from({ length: 9 }, () => randomUUID());

    await pool.query("INSERT INTO areas(id,branch_id,name) VALUES($1,$2,'Kiểm thử')", [area, branch]);
    await pool.query("INSERT INTO restaurant_tables(id,area_id,label,capacity) VALUES($1,$3,'T01',4),($2,$3,'T02',4)", [table, tableToClean, area]);
    await pool.query(`INSERT INTO service_sessions(id,branch_id,table_id,party_size,source_type,opened_by)
      VALUES($1,$2,$3,2,'WALK_IN','usr_owner')`, [session, branch, table]);
    await pool.query(`INSERT INTO orders(id,branch_id,service_session_id,status,round_number,course_policy,created_by)
      VALUES($1,$2,$3,'SENT',1,'AS_READY','usr_owner')`, [order, branch, session]);
    await pool.query(`INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,status,snapshot,delayed_at,shortage)
      VALUES($1,$3,$4,'KITCHEN','DELAYED','{"tableLabel":"T01"}',now(),NULL),
            ($2,$3,$4,'BAR','DELAYED','{"tableLabel":"T01"}',now(),jsonb_build_object('at',now()))`, [delayed, shortage, order, branch]);
    await pool.query(`INSERT INTO foh_requests(id,branch_id,service_session_id,payload)
      VALUES($1,$2,$3,'{"guestNote":"only-on-original-request"}')`, [qr, branch, session]);
    await pool.query('INSERT INTO cleaning_tasks(id,branch_id,table_id) VALUES($1,$2,$3)', [cleaning, branch, tableToClean]);

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });

    expect(login.statusCode).toBe(200);

    const headers = { authorization: `Bearer ${login.json<{ data: { token: string } }>().data.token}` };

    expect((await app.inject(path)).statusCode).toBe(401);
    expect((await app.inject({ url: path.replace(branch, other), headers })).statusCode).toBe(403);

    const list = await app.inject({ url: path, headers });

    expect(list.statusCode, list.body).toBe(200);

    type IncidentResult = { data: { items: Array<{ id: string; sourceId: string; kind: string; acknowledgedAt: string | null }> } };

    const items = list.json<IncidentResult>().data.items;
    const stock = items.find((entry) => entry.sourceId === task);

    if (!stock) throw new Error('Expected stock alert in branch projection');

    expect(items).toHaveLength(5);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'TICKET_DELAY', sourceId: delayed }),
      expect.objectContaining({ kind: 'TICKET_SHORTAGE', sourceId: shortage }),
      expect.objectContaining({ kind: 'QR_REQUEST', sourceId: qr }),
      expect.objectContaining({ kind: 'CLEANING', sourceId: cleaning })
    ]));
    expect(list.body).not.toContain('only-on-original-request');
    expect(stock).toMatchObject({ kind: 'STOCK_ALERT', acknowledgedAt: null });

    const receive = () => app.inject({ method: 'POST', url: `${path}/${stock.id}/acknowledge`, headers: { ...headers, 'idempotency-key': task } });
    const responses = await Promise.all([receive(), receive()]);

    expect(responses.map((result) => result.statusCode), responses.map((result) => result.body).join('\n')).toEqual([200, 200]);

    const current = await pool.query('SELECT owner_id,status FROM operational_tasks WHERE id=$1', [task]);
    const audits = await pool.query('SELECT 1 FROM audit_logs WHERE entity_id=$1 AND action=\'SHIFT_INCIDENT_ACKNOWLEDGED\'', [stock.id]);

    expect(current.rows).toEqual([{ owner_id: 'usr_owner', status: 'CLAIMED' }]);
    expect(audits.rowCount).toBe(1);

    const fresh = await app.inject({ url: path, headers });

    expect(fresh.json<IncidentResult>().data.items.find((entry) => entry.id === stock.id)?.acknowledgedAt).toBeTruthy();
  } finally {
    await app.close();
    await pool.end();
  }
}, 15_000);
