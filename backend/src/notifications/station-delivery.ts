import type pg from 'pg';

type DeliveryEvent = {
  id: string;
  branch_id: string;
  event_type: 'TICKET_DELAYED' | 'TICKET_SHORTAGE' | 'TICKET_REJECTED';
  attempts: number;
};

const maxAttempts = 8;

export function stationDeliveryConfig(env: NodeJS.ProcessEnv) {
  const url = env.STATION_NOTIFICATION_URL?.trim();
  const token = env.STATION_NOTIFICATION_TOKEN?.trim();

  if (!url && !token) return undefined;

  if (!url || !token || token.length < 24) throw new Error('Station notification delivery requires an HTTPS URL and a token of at least 24 characters');
  const endpoint = new URL(url);

  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error('Invalid station notification URL');

  return { endpoint, token, includeDevices: env.STATION_NOTIFICATION_INCLUDE_DEVICES === 'true' };
}

type PushDevice = { platform: 'ios' | 'android'; token: string };

type DeliveryConfig = { endpoint: URL; token: string; includeDevices?: boolean };

type NotificationRouting = { eventId: string; branchId: string; eventType: string; audienceRoles: string[]; devices?: PushDevice[] };

export async function sendStationNotification(event: DeliveryEvent, config: DeliveryConfig, transport = fetch, devices?: PushDevice[]) {
  const routing: NotificationRouting = {
    eventId: event.id, branchId: event.branch_id, eventType: event.event_type, audienceRoles: ['SERVER', 'MANAGER']
  };

  if (devices) routing.devices = devices;

  try {
    const response = await transport(config.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': event.id },
      body: JSON.stringify(routing)
    });

    if (!response.ok) {
      await response.body?.cancel();

      return { error: `HTTP_${response.status}` };
    }

    const receipt: unknown = await response.json();

    if (receipt instanceof Object && 'eventId' in receipt && receipt.eventId === event.id &&
      'deliveryStatus' in receipt && receipt.deliveryStatus === 'DELIVERED') return { error: null };

    return { error: 'UNCONFIRMED_DELIVERY' };
  } catch {
    return { error: 'GATEWAY_UNAVAILABLE' };
  }
}

export async function deliverNextStationNotification(pool: pg.Pool, config: NonNullable<ReturnType<typeof stationDeliveryConfig>>) {
  const claimed = await pool.query<DeliveryEvent>(
    `WITH candidate AS (
       SELECT id FROM notification_events
       WHERE status = 'PENDING' AND entity_type = 'STATION_TICKET'
         AND event_type IN ('TICKET_DELAYED', 'TICKET_SHORTAGE', 'TICKET_REJECTED')
         AND (next_attempt_at IS NULL OR next_attempt_at <= now())
       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE notification_events event
     SET attempts = event.attempts + 1, updated_at = now(), next_attempt_at = now() + interval '1 minute'
     FROM candidate WHERE event.id = candidate.id
     RETURNING event.id, event.branch_id, event.event_type, event.attempts`
  );

  const event = claimed.rows[0];

  if (!event) return;

  const devices = config.includeDevices ? (await pool.query<PushDevice>(
    `SELECT DISTINCT d.platform,d.device_token AS token FROM notification_devices d
     JOIN users u ON u.id=d.actor_id AND u.status='ACTIVE'
     JOIN branch_memberships bm ON bm.user_id=d.actor_id AND bm.branch_id=d.branch_id
     WHERE d.branch_id=$1 AND d.refreshed_at>now()-interval '30 days'
       AND EXISTS (SELECT 1 FROM branch_access_roles r WHERE r.user_id=d.actor_id AND r.branch_id=d.branch_id AND r.role_code IN ('SERVER','MANAGER'))
       AND NOT EXISTS (SELECT 1 FROM session_revocations r WHERE r.session_id=d.session_id)`, [event.branch_id]
  )).rows : undefined;

  const { error } = event.attempts > maxAttempts
    ? { error: 'RETRY_LIMIT' }
    : await sendStationNotification(event, config, fetch, devices);

  const status = error === null ? 'SENT' : event.attempts >= maxAttempts ? 'FAILED' : 'PENDING';

  await pool.query(
    `UPDATE notification_events SET status = $3, delivery_error = $4, updated_at = now(),
       delivered_at = CASE WHEN $3 = 'SENT' THEN now() ELSE NULL END,
       next_attempt_at = CASE WHEN $3 = 'PENDING' THEN now() + $5 * interval '1 second' ELSE NULL END
     WHERE id = $1 AND attempts = $2 AND status = 'PENDING'`,
    [event.id, event.attempts, status, error, Math.min(3600, 15 * 2 ** (event.attempts - 1))]
  );
}

export function startStationDelivery(pool: pg.Pool, config: NonNullable<ReturnType<typeof stationDeliveryConfig>>, reportFailure: () => void) {
  let inFlight: Promise<void> | undefined;

  function tick() {
    if (inFlight) return;
    inFlight = deliverNextStationNotification(pool, config).catch(reportFailure).finally(() => { inFlight = undefined; });
  }

  const timer = setInterval(tick, 2000);
  timer.unref();
  tick();

  return async () => {
    clearInterval(timer);
    await inFlight;
  };
}
