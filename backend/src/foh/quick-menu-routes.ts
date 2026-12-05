import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import type pg from 'pg';
import { assert } from '../platform/errors.js';
import { actor, envelope, readIdempotencyKey } from '../platform/http.js';
import { createQuickMenuRepository, type QuickMenuSettings } from './quick-menu-repository.js';

const id = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.:-]+$' };

const branch = { type: 'object', required: ['branchId'], additionalProperties: false, properties: { branchId: id } };

const name = { type: 'string', minLength: 1, maxLength: 120 };

const duration = { type: 'integer', minimum: 1, maximum: 180 };

export function registerQuickMenuRoutes(app: FastifyInstance, pool: pg.Pool, authenticate: onRequestHookHandler) {
  const repository = createQuickMenuRepository(pool);
  const path = '/api/v1/branches/:branchId/quick-menu';

  app.get<{ Querystring: { branchId: string } }>('/api/v1/guest/front-door/quick-menu', { schema: { querystring: branch } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await repository.guestMenu(request.query.branchId), request.id);
  });

  app.get<{ Params: { branchId: string } }>(path, { preHandler: authenticate, schema: { params: branch } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await repository.configuration(actor(request), request.params.branchId), request.id);
  });

  app.post<{ Params: { branchId: string; menuItemId: string }; Body: QuickMenuSettings }>(`${path}/:menuItemId/save`, {
    preHandler: authenticate,
    schema: {
      params: { type: 'object', required: ['branchId','menuItemId'], properties: { branchId: id, menuItemId: id } },
      body: { type: 'object', additionalProperties: false, required: ['nameVi','nameEn','prepMinMinutes','prepMaxMinutes','enabled','version'],
        properties: { nameVi: name, nameEn: name, prepMinMinutes: duration, prepMaxMinutes: duration, enabled: { type: 'boolean' }, version: { type: 'integer', minimum: 0, maximum: 2147483646 } } }
    }
  }, async (request) => {
    const key = readIdempotencyKey(request);

    assert(key.length <= 128, 'VALIDATION_ERROR', 'Idempotency-Key quá dài.', 422);

    return envelope(await repository.save(actor(request), request.params.branchId, request.params.menuItemId, request.body, key, request.id), request.id);
  });
}
