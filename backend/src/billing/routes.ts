import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifySchema, onRequestHookHandler } from 'fastify';
import { assert } from '../platform/errors.js';
import { actor, envelope, readIdempotencyKey } from '../platform/http.js';
import { methods } from './domain.js';
import type { BillingRepository, Command, ProviderEvent, Target } from './types.js';

const amount = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };

const positive = { ...amount, minimum: 1 };

const reason = { type: 'string', pattern: '\\S', maxLength: 300 };

const day = { type: 'string', format: 'date' };

const identifier = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.:-]+$' };

export function registerBillingRoutes(app: FastifyInstance, repository: BillingRepository, authenticate: onRequestHookHandler, gatewaySecret?: string) {
  const authenticated = { preHandler: authenticate };
  app.get<{ Params: { id: string } }>('/api/v1/branches/:id/billing', authenticated, async (request) =>
    envelope(await repository.workspace(actor(request), request.params.id), request.id));
  app.get<{ Params: { id: string } }>('/api/v1/bills/:id', authenticated, async (request) =>
    envelope(await repository.bill(actor(request), request.params.id), request.id));
  app.get<{ Params: { id: string } }>('/api/v1/bills/:id/receipt', authenticated, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await repository.receipt(actor(request), request.params.id), request.id);
  });
  app.get<{ Params: { id: string }; Querystring: { day: string; shiftId?: string } }>('/api/v1/branches/:id/end-of-day/reconciliation',
    { ...authenticated, schema: { querystring: { type: 'object', properties: { day, shiftId: identifier }, required: ['day'] } } },
    async (request) => envelope(await repository.reconciliation(actor(request), request.params.id, request.query.day, request.query.shiftId), request.id));

  function command(
    path: string, kind: Target['kind'], action: Command['action'],
    bodySchema?: FastifySchema['body']
  ) {
    app.post<{ Params: { id: string }; Body: Omit<Command, 'action'> }>(`/api/v1/${path}`,
      { ...authenticated, schema: bodySchema ? { body: bodySchema } : undefined },
      async (request) => {
        // SAFETY: Each registration pairs an action with its corresponding JSON schema below.
        const input = Object.assign({}, request.body, { action }) as Command;
        const key = readIdempotencyKey(request);
        assert(key.length <= 128, 'VALIDATION_ERROR', 'Idempotency-Key quá dài', 422);

        if (input.action === 'pay' && input.method !== 'CASH') {
          assert(gatewaySecret, 'PAYMENT_UNAVAILABLE', 'Chưa cấu hình gateway xác nhận thanh toán', 503);
        }

        return envelope(await repository.execute(actor(request), { kind, id: request.params.id }, input, key, request.id), request.id);
      });
  }

  const basisPoints = { type: 'integer', minimum: 0, maximum: 10000 };

  const policy = { type: 'object', additionalProperties: false, required: ['taxBps','serviceBps','cashierDiscountLimit'],
    properties: { taxBps: basisPoints, serviceBps: basisPoints, cashierDiscountLimit: amount } };

  command('branches/:id/billing-policy', 'branch', 'policy',
    { type: 'object', required: ['policy'], additionalProperties: false, properties: { policy } });
  command('service-sessions/:id/bills', 'session', 'create');
  command('service-sessions/:id/payment-request', 'session', 'create');
  command('bills/:id/review', 'bill', 'review');
  command('bills/:id/approve-discount', 'bill', 'approve-discount');
  const reasonBody = { type: 'object', required: ['reason'], additionalProperties: false, properties: { reason } };
  command('bills/:id/void', 'bill', 'void', reasonBody);
  command('payments/:id/cancel', 'payment', 'cancel', reasonBody);
  command('bills/:id/apply-discount', 'bill', 'discount',
    { type: 'object', required: ['amount','reason'], additionalProperties: false, properties: { amount, reason } });
  command('payments/:id/refund', 'payment', 'refund',
    { type: 'object', required: ['amount','reason'], additionalProperties: false, properties: { amount: positive, reason } });
  command('bills/:id/split', 'bill', 'split', { type: 'object', required: ['mode','entries'], additionalProperties: false,
    properties: { mode: { enum: ['ITEM','GUEST','EQUAL','CUSTOM'] }, entries: { type: 'array', minItems: 2, maxItems: 30, items: {
      type: 'object', additionalProperties: false, properties: { amount, guests: { type: 'integer', minimum: 1, maximum: 30 },
        lineIds: { type: 'array', maxItems: 500, items: identifier } }
    } } } });
  command('bills/:id/payments', 'bill', 'pay', { type: 'object', required: ['method','amount','partNumber'], additionalProperties: false,
    properties: { method: { enum: methods }, amount: positive, partNumber: { type: 'integer', minimum: 1, maximum: 30 }, reference: identifier } });
  const observedAmount = { ...amount, minimum: -Number.MAX_SAFE_INTEGER };
  command('branches/:id/end-of-day/close', 'branch', 'close', { type: 'object', required: ['day','observed'], additionalProperties: false,
    properties: { day, shiftId: identifier, reason, observed: { type: 'object', required: methods, additionalProperties: false,
      properties: { CASH: observedAmount, CARD: observedAmount, TRANSFER: observedAmount, EWALLET: observedAmount } } } });

  app.post<{ Body: ProviderEvent }>('/api/v1/payments/webhooks/gateway', {
    schema: { body: { type: 'object', additionalProperties: false,
      required: ['eventId','resource','reference','amount','state','timestamp'],
      properties: { eventId: identifier, resource: { enum: ['payment','refund'] }, reference: identifier,
        amount: positive, state: { enum: ['SUCCEEDED','FAILED','CANCELLED'] }, timestamp: positive }
    } }
  }, async (request) => {
    const signature = request.headers['x-payment-signature'];
    assert(gatewaySecret && signature && !Array.isArray(signature) && /^[a-f0-9]{64}$/.test(signature),
      'UNAUTHENTICATED', 'Chữ ký gateway không hợp lệ', 401);
    const event = request.body;
    assert(Math.abs(Math.floor(Date.now() / 1000) - event.timestamp) <= 300, 'UNAUTHENTICATED', 'Chữ ký gateway hết hạn', 401);
    assert(event.resource === 'payment' || event.state !== 'CANCELLED', 'VALIDATION_ERROR', 'Hoàn tiền chỉ nhận thành công hoặc thất bại', 422);
    const signed = JSON.stringify([event.eventId, event.resource, event.reference, event.amount, event.state, event.timestamp]);
    const expected = createHmac('sha256', gatewaySecret).update(signed).digest();
    assert(timingSafeEqual(Buffer.from(signature, 'hex'), expected), 'UNAUTHENTICATED', 'Chữ ký gateway không hợp lệ', 401);

    return envelope(await repository.settle(event, request.id), request.id);
  });
}
