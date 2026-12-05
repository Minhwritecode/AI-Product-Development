#!/usr/bin/env bash
set -euo pipefail

# Never read the operator's credentials or connect this suite to a persistent DB.
export DATABASE_URL=postgresql://postgres:smoke-test-only@postgres:5432/luminex_smoke
export JWT_SECRET=luminex-isolated-docker-smoke-test-secret
export DOCKER_VITE_API_BASE_URL=/api
export VITE_PUBLIC_WEB_ORIGIN=
export REDIS_URL=
export PAYMENT_GATEWAY_SECRET=
export STATION_NOTIFICATION_URL=
export STATION_NOTIFICATION_TOKEN=
export STATION_NOTIFICATION_INCLUDE_DEVICES=false
export FRONTEND_BIND_ADDRESS=127.0.0.1
export FRONTEND_PORT=${SMOKE_FRONTEND_PORT:-13000}
export BACKEND_PORT=${SMOKE_BACKEND_PORT:-15000}

compose=(docker compose --env-file /dev/null -p "luminex-smoke-$$" -f docker-compose.yml -f docker-compose.smoke.yml)
evidence="$(mktemp -d)"
cleanup() {
  local result=$?
  if [[ $result != 0 ]]; then "${compose[@]}" logs --no-color || true; fi
  "${compose[@]}" down --volumes --remove-orphans
  rm -f "$evidence/cash.dump" "$evidence/rollback.dump" "$evidence/original.txt" "$evidence/restored.txt"
  rmdir "$evidence"
}
trap cleanup EXIT

probe_previous_release() {
  curl --max-time 8 -fsS "http://127.0.0.1:$BACKEND_PORT/ready" > /dev/null
  curl --max-time 8 -fsS "http://127.0.0.1:$FRONTEND_PORT/api/v1/auth/login" \
    -H 'Content-Type: application/json' \
    --data '{"email":"admin@luminex.local","password":"luminex-demo"}' > /dev/null
}

if [[ -n "${ROLLBACK_BACKEND_IMAGE:-}" || -n "${ROLLBACK_FRONTEND_IMAGE:-}" ]]; then
  test -n "${ROLLBACK_BACKEND_IMAGE:-}"
  test -n "${ROLLBACK_FRONTEND_IMAGE:-}"
  BACKEND_IMAGE="$ROLLBACK_BACKEND_IMAGE" FRONTEND_IMAGE="$ROLLBACK_FRONTEND_IMAGE" \
    "${compose[@]}" up -d --wait --wait-timeout 150 --no-build
  probe_previous_release
  "${compose[@]}" exec -T postgres pg_dump -U postgres -Fc --no-owner --no-acl luminex_smoke > "$evidence/rollback.dump"
fi

"${compose[@]}" up -d --wait --wait-timeout 150 --no-build
"${compose[@]}" exec -T postgres psql -U postgres -d luminex_smoke -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO users (id, email, display_name, password_hash)
SELECT 'smoke_cashier', 'cashier@luminex.local', 'Thu Hà', password_hash
FROM users WHERE id = 'usr_owner';
INSERT INTO user_roles (user_id, role_code) VALUES ('smoke_cashier', 'CASHIER');
INSERT INTO branch_memberships (user_id, branch_id) VALUES ('smoke_cashier', 'branch_central');
INSERT INTO users (id, email, display_name, password_hash)
SELECT 'smoke_kitchen', 'kitchen@luminex.local', 'Bếp thử nghiệm', password_hash
FROM users WHERE id = 'usr_owner';
INSERT INTO user_roles (user_id, role_code) VALUES ('smoke_kitchen', 'KITCHEN');
INSERT INTO branch_memberships (user_id, branch_id) VALUES ('smoke_kitchen', 'branch_central');
INSERT INTO menu_categories (id, restaurant_id, name) VALUES ('smoke_cash_menu', 'rest_luminex', 'Menu test tiền mặt');
INSERT INTO menu_items (id, restaurant_id, category_id, name, price, status, station_code)
VALUES ('smoke_cash_item', 'rest_luminex', 'smoke_cash_menu', 'Món kiểm thử', 100000, 'PUBLISHED', 'KITCHEN');
INSERT INTO restaurant_tables (id, area_id, label, capacity, status)
VALUES ('smoke_browser_table', 'area_rooftop', 'T04', 4, 'READY');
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
const guestEntry = await fetch(`${web}/guest`);
assert.equal(guestEntry.headers.get('cache-control'), 'no-cache');
const html = await guestEntry.text();
assert.match(html, /id="root"/);
const script = html.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1];
assert.ok(script, 'Vite entry must use a hashed asset URL');
const asset = await fetch(`${web}${script}`, { headers: { 'accept-encoding': 'gzip' } });
assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
assert.equal(asset.headers.get('content-encoding'), 'gzip');
assert.equal((await fetch(`${web}/assets/missing-file.js`)).status, 404);
assert.equal((await json(`${api}/ready`)).data.dependencies.postgres, 'ok');
assert.equal((await json(`${web}/ready`)).data.dependencies.postgres, 'ok');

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


if [[ "${LUMINEX_BROWSER_SMOKE:-false}" == true ]]; then
  node scripts/workspace-browser-smoke.mjs
fi

node scripts/cash-pilot-smoke.mjs

"${compose[@]}" exec -T postgres pg_dump -U postgres -Fc --no-owner --no-acl luminex_smoke > "$evidence/cash.dump"
"${compose[@]}" exec -T postgres createdb -U postgres luminex_cash_restore
"${compose[@]}" exec -T postgres pg_restore -U postgres --no-owner --no-acl --exit-on-error \
  -d luminex_cash_restore < "$evidence/cash.dump"

capture_cash_evidence() {
  "${compose[@]}" exec -T postgres psql -U postgres -d "$1" -At -v ON_ERROR_STOP=1 <<'SQL'
SELECT json_build_object(
  'paid', (SELECT count(*) FROM bills WHERE status='PAID'),
  'cash', (SELECT sum(amount) FROM payments WHERE method='CASH' AND status='SUCCEEDED'),
  'receipts', (SELECT count(*) FROM bill_receipts),
  'closes', (SELECT json_agg(snapshot ORDER BY business_date, scope) FROM billing_day_closes),
  'ledger', (SELECT count(*) FROM inventory_ledger),
  'incidents', (SELECT count(*) FROM shift_incident_acknowledgements),
  'audit', (SELECT count(*) FROM audit_logs)
);
SQL
}
capture_cash_evidence luminex_smoke > "$evidence/original.txt"
capture_cash_evidence luminex_cash_restore > "$evidence/restored.txt"
diff "$evidence/original.txt" "$evidence/restored.txt"

backend="http://127.0.0.1:$BACKEND_PORT"
"${compose[@]}" stop postgres
curl -fsS "$backend/health" > /dev/null
test "$(curl --max-time 8 -sS -o /dev/null -w '%{http_code}' "$backend/ready")" = 503
"${compose[@]}" start postgres
for attempt in {1..20}; do
  if curl --max-time 6 -fsS "$backend/ready" > /dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$backend/ready" > /dev/null
capture_cash_evidence luminex_smoke > "$evidence/restored.txt"
diff "$evidence/original.txt" "$evidence/restored.txt"
echo 'Cash pilot recovery passed: restore matches cash, bill, receipt, close, audit and inventory; readiness recovers after PostgreSQL restart.'

if [[ -s "$evidence/rollback.dump" ]]; then
  "${compose[@]}" stop frontend backend
  # This project owns its PostgreSQL service and database.
  "${compose[@]}" exec -T postgres dropdb -U postgres luminex_smoke
  "${compose[@]}" exec -T postgres createdb -U postgres luminex_smoke
  "${compose[@]}" exec -T postgres pg_restore -U postgres --no-owner --no-acl --exit-on-error \
    -d luminex_smoke < "$evidence/rollback.dump"
  BACKEND_IMAGE="$ROLLBACK_BACKEND_IMAGE" FRONTEND_IMAGE="$ROLLBACK_FRONTEND_IMAGE" \
    "${compose[@]}" up -d --wait --wait-timeout 150 --no-build
  probe_previous_release
  echo 'Rollback rehearsal passed: previous images started after restoring the pre-upgrade database and staff can sign in.'
fi
