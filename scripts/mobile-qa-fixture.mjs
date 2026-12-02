import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const output = process.argv[2];

assert(output);

const api = 'http://127.0.0.1:15080/api/v1';

async function post(path, payload, token, expected = 200) {
  const headers = { 'Idempotency-Key': randomUUID() };

  if (token) headers.Authorization = `Bearer ${token}`;

  if (payload) headers['Content-Type'] = 'application/json';

  const response = await fetch(api + path, {
    method: 'POST', headers, body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(10000)
  });

  assert.equal(response.status, expected, path);

  return (await response.json()).data;
}

const admin = await post('/auth/login', { email: 'admin@luminex.local', password: 'luminex-demo' });

const cashier = await post('/branches/branch_central/accounts', {
  email: 'native-cashier@luminex.local', password: 'native-qa-cashier', displayName: 'Thu ngân thử nghiệm', roles: ['CASHIER']
}, admin.token, 201);

await post('/service-sessions', { branchId: 'branch_central', tableId: 'table_01', partySize: 2, sourceType: 'WALK_IN' }, admin.token, 201);

const table = await post('/tables/table_01/qr-token', undefined, admin.token);

const menu = await fetch(`${api}/guest/table-menu`, {
  headers: { 'x-table-token': table.token }, signal: AbortSignal.timeout(10000)
});

const menuBody = await menu.json();

assert.equal(menu.status, 200, `QR fixture menu lookup, request ${menuBody.meta?.requestId ?? 'unknown'}`);

assert.equal(menuBody.data.tableId, 'table_01', 'QR fixture resolves to its assigned table');

await writeFile(join(output, 'table-token'), table.token, { mode: 0o600 });

await writeFile(join(output, 'cashier-id'), cashier.userId, { mode: 0o600 });
