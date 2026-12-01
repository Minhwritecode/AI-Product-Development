import type { FastifyInstance } from 'fastify';

type Bucket = { count: number; resetAt: number };

function protectedRoute(url: string, method: string) {
  if (method === 'OPTIONS') return 0;

  if (url.startsWith('/api/v1/guest/')) return method === 'GET' ? 180 : 30;

  if (url === '/api/v1/auth/login') return 20;

  if (url.startsWith('/api/v1/payments/webhooks/')) return 240;

  return 0;
}

export function registerHttpHardening(app: FastifyInstance) {
  const buckets = new Map<string, Bucket>();
  const windowMs = 60_000;
  let sweepAt = 0;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');

    const path = request.url.split('?', 1)[0];
    const limit = protectedRoute(path, request.method);

    if (!limit) return;
    const now = Date.now();

    if (now >= sweepAt) {
      for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key);
      }

      sweepAt = now + windowMs;
    }

    // Share a bucket across path IDs to keep memory bounded under invalid traffic.
    const key = `${request.ip}:${limit}`;
    const current = buckets.get(key);

    if (current && current.resetAt > now && current.count < limit) {
      current.count += 1;

      return;
    }

    if ((!current || current.resetAt <= now) && (buckets.size < 10_000 || current)) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });

      return;
    }

    const seconds = Math.max(1, Math.ceil(((current?.resetAt ?? now + windowMs) - now) / 1000));
    reply.header('Retry-After', seconds).code(429).send({
      data: null, meta: { requestId: request.id },
      error: { code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau.', fields: {} }
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info({
      method: request.method, route: request.routeOptions.url ?? 'unmatched',
      statusCode: reply.statusCode, elapsedMs: Math.round(reply.elapsedTime)
    }, 'request completed');
  });
}
