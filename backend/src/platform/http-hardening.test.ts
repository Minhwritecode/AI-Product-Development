import { expect, it } from 'vitest';
import { buildApp } from '../app.js';

it('bounds repeated public requests and exposes a recovery delay', async () => {
  const app = buildApp();

  try {
    for (let index = 0; index < 30; index += 1) {
      await app.inject({ method: 'POST', url: '/api/v1/guest/table-requests' });
    }

    const limited = await app.inject({ method: 'POST', url: '/api/v1/guest/table-requests?attempt=31' });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeTruthy();
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});
