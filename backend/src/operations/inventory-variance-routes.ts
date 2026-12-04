import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import type pg from 'pg';
import { actor, envelope } from '../platform/http.js';
import { createInventoryVarianceRepository } from './inventory-variance-repository.js';

const identifier = { type: 'string', minLength: 1, maxLength: 128 };

const day = { type: 'string', format: 'date', pattern: '^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$' };

export function registerInventoryVarianceRoutes(app: FastifyInstance, pool: pg.Pool, authenticate: onRequestHookHandler) {
  const repository = createInventoryVarianceRepository(pool);
  const path = '/api/v1/branches/:branchId/inventory-variance';

  app.get<{ Params: { branchId: string }; Querystring: { day?: string } }>(path, {
    preHandler: authenticate,
    schema: {
      params: { type: 'object', required: ['branchId'], properties: { branchId: identifier } },
      querystring: { type: 'object', additionalProperties: false, properties: { day } }
    }
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await repository.report(actor(request), request.params.branchId, request.query.day), request.id);
  });

  app.get<{ Params: { branchId: string; ingredientId: string }; Querystring: { day?: string; locationId?: string; page?: number } }>(`${path}/:ingredientId`, {
    preHandler: authenticate,
    schema: {
      params: { type: 'object', required: ['branchId', 'ingredientId'], properties: { branchId: identifier, ingredientId: identifier } },
      querystring: { type: 'object', additionalProperties: false, properties: { day, locationId: identifier, page: { type: 'integer', minimum: 1, maximum: 1000 } } }
    }
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    const { branchId, ingredientId } = request.params;
    const { page = 1, ...scope } = request.query;

    return envelope(await repository.detail(actor(request), branchId, ingredientId, { ...scope, page }), request.id);
  });
}
