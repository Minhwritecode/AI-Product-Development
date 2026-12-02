#!/usr/bin/env bash
set -euo pipefail

# Dedicated test database. Do not read application DSNs, secrets or dotenv.
directory="${1:?Pass a temporary output directory}"
mkdir -p "$directory"
export DATABASE_URL=postgresql://postgres:mobile-qa-only@127.0.0.1:15439/luminex_mobile_qa
export DATABASE_SSL=false NODE_ENV=test PORT=15080 LISTEN_HOST=127.0.0.1 DOTENV_CONFIG_PATH=/dev/null
export JWT_SECRET=luminex-isolated-mobile-qa-secret
export PAYMENT_GATEWAY_SECRET= STATION_NOTIFICATION_URL= STATION_NOTIFICATION_TOKEN=
export STATION_NOTIFICATION_INCLUDE_DEVICES=false

npm run db:migrate --workspace backend
npm run db:seed --workspace backend
node backend/dist/server.js > "$directory/backend.log" 2>&1 &
echo "$!" > "$directory/backend.pid"
for attempt in {1..30}; do
  if curl --max-time 2 --fail --silent http://localhost:15080/ready > /dev/null; then break; fi
  sleep 1
done
curl --max-time 3 --fail --silent http://localhost:15080/ready > /dev/null
if ! node scripts/mobile-qa-fixture.mjs "$directory"; then
  jq -Rrc -f scripts/mobile-qa-request-log.jq "$directory/backend.log"
  exit 1
fi
