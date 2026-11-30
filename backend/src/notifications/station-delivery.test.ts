import { expect, it } from 'vitest';
import { sendStationNotification } from './station-delivery.js';

it('requires a matching delivery receipt and sends only routing data', async () => {
  const event = { id: 'event-1', branch_id: 'central', event_type: 'TICKET_SHORTAGE' as const, attempts: 1 };
  const config = { endpoint: new URL('https://gateway.example.test'), token: 'test-token-not-for-production' };

  await expect(sendStationNotification(event, config, async (_url, input) => {
    expect(new Headers(input?.headers).get('idempotency-key')).toBe(event.id);
    expect(input?.body).toBe(JSON.stringify({
      eventId: event.id, branchId: 'central', eventType: 'TICKET_SHORTAGE', audienceRoles: ['SERVER', 'MANAGER']
    }));

    return Response.json({ eventId: event.id, deliveryStatus: 'DELIVERED' });
  })).resolves.toEqual({ error: null });

  await expect(sendStationNotification(event, config, async () =>
    Response.json({ eventId: event.id, deliveryStatus: 'ACCEPTED' }, { status: 202 })))
    .resolves.toEqual({ error: 'UNCONFIRMED_DELIVERY' });

  await expect(sendStationNotification(event, config, async () =>
    Response.json({ eventId: 'event-2', deliveryStatus: 'DELIVERED' })))
    .resolves.toEqual({ error: 'UNCONFIRMED_DELIVERY' });
});
