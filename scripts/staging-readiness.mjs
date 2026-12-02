import assert from 'node:assert/strict';

assert(process.env.STAGING_ORIGIN, 'Set STAGING_ORIGIN in the GitHub staging environment');

const origin = new URL(process.env.STAGING_ORIGIN);

assert.equal(origin.protocol, 'https:', 'Staging must use HTTPS');

assert.equal(origin.href, origin.origin + '/', 'Configure the staging origin without any path, query or credentials');

async function get(path) {
  const response = await fetch(new URL(path, origin), {
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });

  assert.equal(response.status, 200, path);

  return response;
}

await get('/health');

const readiness = await get('/ready');

assert.equal((await readiness.json()).data?.dependencies?.postgres, 'ok', 'PostgreSQL readiness');

const guest = await get('/guest');

assert.match(await guest.text(), /id="root"/, 'Guest route should serve the frontend');

console.log('Staging HTTPS, frontend, API and PostgreSQL readiness passed.');
