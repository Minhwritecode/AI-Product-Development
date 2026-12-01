import pg from 'pg';

const { Pool } = pg;

export type DatabasePoolOptions = {
  ssl?: boolean;
  rejectUnauthorized?: boolean;
};

export function createPool(databaseUrl: string, options: DatabasePoolOptions = {}): pg.Pool {
  const ssl = options.ssl ?? true;
  const rejectUnauthorized = options.rejectUnauthorized ?? true;

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 4_000,
    statement_timeout: 15_000,
    ssl: ssl ? { rejectUnauthorized } : false
  });

  // An idle socket can fail after readiness succeeds. Consume that event
  // without logging the connection object, which contains credentials.
  pool.on('error', () => {
    console.error(JSON.stringify({ event: 'postgres_idle_connection_error' }));
  });

  return pool;
}

export async function checkDatabase(pool: pg.Pool): Promise<'ok' | 'unavailable'> {
  try {
    await pool.query('SELECT 1');

    return 'ok';
  } catch {
    return 'unavailable';
  }
}
