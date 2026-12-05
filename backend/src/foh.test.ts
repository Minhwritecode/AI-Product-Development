import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

describe('week 8 FOH availability and queue', () => {
  it('recommends the first party that fits while keeping earlier parties in the queue', async () => {
    const app = buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
    const auth = { authorization: `Bearer ${String(login.json().data.token)}` };
    const queueUrl = '/api/v1/foh/queues?branchId=branch_central';

    const hold = await app.inject({ method: 'POST', url: '/api/v1/table-holds',
      headers: { ...auth, 'idempotency-key': 'fit-hold-six-seats' },
      payload: { tableId: 'table_03', branchId: 'branch_central', partySize: 6, minutes: 10 }
    });

    expect(hold.statusCode).toBe(200);

    async function join(partySize: number, key: string) {
      const result = await app.inject({ method: 'POST', url: '/api/v1/guest/queues',
        headers: { 'idempotency-key': key }, payload: { branchId: 'branch_central', partySize, timeBudgetMinutes: 30, language: 'vi' }
      });

      expect(result.statusCode).toBe(201);

      return result.json().data;
    }

    const six = await join(6, 'queue-fit-six');
    const two = await join(2, 'queue-fit-two');
    const host = await app.inject({ method: 'GET', url: queueUrl, headers: auth });
    expect(host.json().data).toEqual([
      expect.objectContaining({ id: six.id, status: 'WAITING', tableFit: { status: 'NO_TABLE' } }),
      expect.objectContaining({ id: two.id, status: 'WAITING', tableFit: {
        status: 'RECOMMENDED', table: { label: 'T01', capacity: 2 }, earlierWaiting: [{ queueCode: six.queueCode, partySize: 6 }]
      } })
    ]);

    const skippedWithoutReason = await app.inject({ method: 'POST', url: `/api/v1/foh/queues/${two.id}/call`, headers: auth });
    expect(skippedWithoutReason.statusCode).toBe(422);

    const called = await app.inject({ method: 'POST', url: `/api/v1/foh/queues/${two.id}/call`, headers: auth,
      payload: { reason: 'Nhóm sáu khách đang chờ bàn phù hợp.' }
    });

    expect(called.statusCode).toBe(200);

    const next = await join(2, 'queue-fit-two-next');
    const refreshed = await app.inject({ method: 'GET', url: queueUrl, headers: auth });
    expect(refreshed.json().data).toEqual([
      expect.objectContaining({ id: six.id, status: 'WAITING' }),
      expect.objectContaining({ id: two.id, status: 'CALLED' }),
      expect.objectContaining({ id: next.id, tableFit: expect.objectContaining({ table: { label: 'T02', capacity: 4 } }) })
    ]);

    const guest = await app.inject({ method: 'GET', url: `/api/v1/guest/queues/${six.id}`, headers: { 'x-queue-access-token': six.accessToken } });
    expect(guest.statusCode).toBe(200);
    expect(guest.json().data).not.toHaveProperty('tableFit');
    await app.close();
  });

  it('shares guest and host queue state without requiring guest auth', async () => {
    const app = buildApp();
    const status = await app.inject({ method: 'GET', url: '/api/v1/guest/front-door/status?branchId=branch_central' });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.estimatedWait).toMatchObject({ unit: 'MINUTES' });

    const payload = { branchId: 'branch_central', partySize: 3, timeBudgetMinutes: 45, language: 'en' as const, nickname: 'Family', notificationOptIn: false };
    const joined = await app.inject({ method: 'POST', url: '/api/v1/guest/queues', headers: { 'idempotency-key': 'guest-queue-001' }, payload });
    expect(joined.statusCode).toBe(201);
    // SAFETY: The successful response is asserted above and the public queue contract returns the fields used by this test.
    const queue = joined.json().data as { id: string; accessToken: string; status: string };
    expect(queue.status).toBe('WAITING');
    expect(queue.accessToken).toEqual(expect.any(String));

    const retry = await app.inject({ method: 'POST', url: '/api/v1/guest/queues', headers: { 'idempotency-key': 'guest-queue-001' }, payload });
    expect(retry.json().data.id).toBe(queue.id);

    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
    const token = String(login.json().data.token);
    const hostQueue = await app.inject({ method: 'GET', url: '/api/v1/foh/queues?branchId=branch_central', headers: { authorization: `Bearer ${token}` } });
    expect(hostQueue.statusCode).toBe(200);
    expect(hostQueue.json().data).toEqual(expect.arrayContaining([expect.objectContaining({ id: queue.id, status: 'WAITING', accessToken: '' })]));

    const called = await app.inject({ method: 'POST', url: `/api/v1/foh/queues/${queue.id}/call`, headers: { authorization: `Bearer ${token}` } });
    expect(called.statusCode).toBe(200);
    expect(called.json().data.status).toBe('CALLED');

    const left = await app.inject({ method: 'POST', url: `/api/v1/guest/queues/${queue.id}/leave`, headers: { 'idempotency-key': 'guest-queue-leave-001', 'x-queue-access-token': queue.accessToken } });
    expect(left.statusCode).toBe(200);
    expect(left.json().data.status).toBe('LEFT');
    await app.close();
  });

  it('enforces queue operating state and reservation transitions', async () => {
    const app = buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
    const token = String(login.json().data.token);
    const auth = { authorization: `Bearer ${token}` };

    const paused = await app.inject({ method: 'PATCH', url: '/api/v1/branches/branch_central/operating-state', headers: auth, payload: { state: 'PAUSED', reason: 'Đang full vệ sinh khu vực' } });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().data.operatingState).toBe('PAUSED');
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/guest/queues', headers: { 'idempotency-key': 'guest-paused-001' }, payload: { branchId: 'branch_central', partySize: 2, timeBudgetMinutes: 30, language: 'vi' } });
    expect(blocked.statusCode).toBe(409);

    const reopened = await app.inject({ method: 'PATCH', url: '/api/v1/branches/branch_central/operating-state', headers: auth, payload: { state: 'OPEN', reason: 'Đã sẵn sàng đón khách' } });
    expect(reopened.statusCode).toBe(200);
    const reservation = await app.inject({ method: 'POST', url: '/api/v1/reservations', headers: { ...auth, 'idempotency-key': 'reservation-create-001' }, payload: { branchId: 'branch_central', partySize: 4, reservedFor: '2026-11-03T19:00:00.000Z', language: 'en', nickname: 'Tour group' } });
    expect(reservation.statusCode).toBe(201);
    const reservationId = String(reservation.json().data.id);
    const confirmed = await app.inject({ method: 'POST', url: `/api/v1/reservations/${reservationId}/confirm`, headers: { ...auth, 'idempotency-key': 'reservation-confirm-001' } });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.status).toBe('CONFIRMED');
    await app.close();
  });

  it('requires a notification contact and enforces reservation capacity and hold lifecycle', async () => {
    const app = buildApp();
    const auth = { authorization: `Bearer ${String((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } })).json().data.token)}` };

    const missingContact = await app.inject({ method: 'POST', url: '/api/v1/guest/queues', headers: { 'idempotency-key': 'guest-contact-001' }, payload: { branchId: 'branch_central', partySize: 2, timeBudgetMinutes: 30, language: 'vi', notificationOptIn: true } });
    expect(missingContact.statusCode).toBe(400);

    const withContact = await app.inject({ method: 'POST', url: '/api/v1/guest/queues', headers: { 'idempotency-key': 'guest-contact-002' }, payload: { branchId: 'branch_central', partySize: 2, timeBudgetMinutes: 30, language: 'vi', notificationOptIn: true, contact: '+84901234567' } });
    expect(withContact.statusCode).toBe(201);
    // SAFETY: A successful queue response is asserted above and the public contract includes id/accessToken for guest follow-up.
    const queue = withContact.json().data as { id: string; accessToken: string };
    const queryToken = await app.inject({ method: 'GET', url: `/api/v1/guest/queues/${queue.id}?accessToken=${encodeURIComponent(queue.accessToken)}` });
    expect(queryToken.statusCode).toBe(401);

    const reservedFor = '2026-11-03T20:00:00.000Z';

    for (const suffix of ['a', 'b', 'c']) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/reservations', headers: { ...auth, 'idempotency-key': `reservation-capacity-${suffix}` }, payload: { branchId: 'branch_central', partySize: 2, reservedFor, language: 'en' } });
      expect(response.statusCode).toBe(201);
      expect(response.json().data.holdUntil).toEqual(expect.any(String));
    }

    const unavailable = await app.inject({ method: 'POST', url: '/api/v1/reservations', headers: { ...auth, 'idempotency-key': 'reservation-capacity-d' }, payload: { branchId: 'branch_central', partySize: 2, reservedFor, language: 'en' } });
    expect(unavailable.statusCode).toBe(409);

    const reservations = await app.inject({ method: 'GET', url: `/api/v1/reservations?branchId=branch_central&date=${reservedFor.slice(0, 10)}`, headers: auth });
    expect(reservations.statusCode).toBe(200);
    expect(reservations.json().data).toHaveLength(3);
    await app.close();
  });
});
