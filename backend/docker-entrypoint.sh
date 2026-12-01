#!/bin/sh
set -eu

if [ "${LUMINEX_SEED_ON_START:-false}" = "true" ] && [ "${NODE_ENV:-production}" = "production" ]; then
  echo "Demo seed is disabled in production" >&2
  exit 1
fi

node dist/db/migrate.js

if [ "${LUMINEX_SEED_ON_START:-false}" = "true" ]; then
  node dist/db/seed.js
fi

exec node dist/server.js
