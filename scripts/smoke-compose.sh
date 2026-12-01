#!/usr/bin/env bash
set -euo pipefail

# Never read the operator's credentials or connect this suite to a persistent DB.
export DATABASE_URL=postgresql://postgres:smoke-test-only@postgres:5432/luminex_smoke
export JWT_SECRET=luminex-isolated-docker-smoke-test-secret
export DOCKER_VITE_API_BASE_URL=/api
export VITE_PUBLIC_WEB_ORIGIN=
export FRONTEND_BIND_ADDRESS=127.0.0.1
export FRONTEND_PORT=${SMOKE_FRONTEND_PORT:-13000}
export BACKEND_PORT=${SMOKE_BACKEND_PORT:-15000}

compose=(docker compose --env-file /dev/null -p "luminex-smoke-$$" -f docker-compose.yml -f docker-compose.smoke.yml)
cleanup() {
  local result=$?
  if [[ $result != 0 ]]; then "${compose[@]}" logs --no-color || true; fi
  "${compose[@]}" down --volumes --remove-orphans
}
trap cleanup EXIT

"${compose[@]}" up -d --wait --wait-timeout 150 --no-build
"${compose[@]}" exec -T postgres psql -U postgres -d luminex_smoke -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO users (id, email, display_name, password_hash)
SELECT 'smoke_cashier', 'cashier@luminex.local', 'Thu Hà', password_hash
FROM users WHERE id = 'usr_owner';
INSERT INTO user_roles (user_id, role_code) VALUES ('smoke_cashier', 'CASHIER');
INSERT INTO branch_memberships (user_id, branch_id) VALUES ('smoke_cashier', 'branch_central');
SQL

node --input-type=module <<'JS'
import assert from 'node:assert/strict';

const web = `http://127.0.0.1:${process.env.FRONTEND_PORT}`;
const api = `http://127.0.0.1:${process.env.BACKEND_PORT}`;

async function json(url, init, expectedStatus = 200) {
  const response = await fetch(url, init);
  assert.equal(response.status, expectedStatus, url);
  return response.json();
}

assert.equal((await fetch(`${web}/health`)).status, 200);
assert.match(await (await fetch(`${web}/guest`)).text(), /id="root"/);
assert.equal((await json(`${api}/ready`)).data.dependencies.postgres, 'ok');

const credentials = { email: 'admin@luminex.local', password: 'luminex-demo' };
const login = (password, email = credentials.email) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password })
});
await json(`${web}/api/v1/auth/login`, login('wrong-password'), 401);
const { data: { token } } = await json(`${web}/api/v1/auth/login`, login(credentials.password));
const headers = { authorization: `Bearer ${token}` };
assert.equal((await json(`${web}/api/v1/auth/me`, { headers })).data.user.roles[0], 'OWNER');
assert.equal((await json(`${web}/api/v1/setup/overview`, { headers })).data.branches[0].id, 'branch_central');
await json(`${web}/api/v1/auth/logout`, { method: 'POST', headers });
await json(`${web}/api/v1/auth/me`, { headers }, 401);

const cashier = await json(`${web}/api/v1/auth/login`, login(credentials.password, 'cashier@luminex.local'));
const cashierHeaders = { authorization: `Bearer ${cashier.data.token}` };
assert.deepEqual(cashier.data.user.roles, ['CASHIER']);
await json(`${web}/api/v1/branches/branch_central/billing`, { headers: cashierHeaders });
await json(`${web}/api/v1/branches/branch_central/floor`, { headers: cashierHeaders }, 403);
await json(`${web}/api/v1/branches/branch_outside/setup`, { headers: cashierHeaders }, 403);
console.log('Smoke passed: frontend, proxy, PostgreSQL readiness, login, branch scope, logout and token revocation.');
JS
