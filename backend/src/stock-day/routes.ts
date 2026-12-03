import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import type pg from 'pg';
import { assert } from '../platform/errors.js';
import { actor, envelope, readIdempotencyKey } from '../platform/http.js';
import { createStockDayRepository } from './repository.js';
import { incidentCategories, type IncidentCategory } from './types.js';

const identifier = { type: 'string', minLength: 1, maxLength: 128 };

const quantity = { type: 'number', minimum: 0, maximum: 999999999 };

const businessDate = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };

function validDate(input: string) {
  const date = new Date(`${input}T00:00:00.000Z`);
  assert(!input.startsWith('0000') && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(input), 'VALIDATION_ERROR', 'Ngày kiểm kê không hợp lệ.', 422);

  return input;
}

export function registerStockDayRoutes(app: FastifyInstance, pool: pg.Pool, authenticate: onRequestHookHandler) {
  const repository = createStockDayRepository(pool);
  const path = '/api/v1/branches/:branchId/stock-day';

  type Params = { branchId: string };

  const params = { type: 'object', required: ['branchId'], properties: { branchId: identifier } };

  app.get<{ Params: Params; Querystring: { date?: string } }>(path, {
    preHandler: authenticate,
    schema: { params, querystring: { type: 'object', additionalProperties: false, properties: { date: businessDate } } }
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const date = request.query.date ? validDate(request.query.date) : undefined;

    return envelope(await repository.report(actor(request), request.params.branchId, date), request.id);
  });

  app.get<{ Params: Params }>(`${path}/incident-form`, { preHandler: authenticate, schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await repository.incidentForm(actor(request), request.params.branchId), request.id);
  });

  for (const action of ['record-opening', 'record-closing'] as const) {
    app.post<{ Params: Params; Body: { date: string; ingredientId: string; quantity: number; expectedDemand?: number; reorderPoint?: number } }>(`${path}/${action}`, {
      preHandler: authenticate,
      schema: { params, body: { type: 'object', required: ['date', 'ingredientId', 'quantity'], additionalProperties: false,
        properties: { date: businessDate, ingredientId: identifier, quantity, ...action === 'record-opening' && { expectedDemand: quantity, reorderPoint: quantity } } } }
    }, async (request) => {
      const { date, ...input } = request.body;

      return envelope(await repository.command(actor(request), request.params.branchId, validDate(date),
        { action, ...input }, request.id, readIdempotencyKey(request)), request.id);
    });
  }

  app.post<{ Params: Params; Body: { date: string; ingredientId: string; category: IncidentCategory; note: string; quantity?: number } }>(`${path}/report-incident`, {
    preHandler: authenticate,
    schema: { params, body: { type: 'object', required: ['date', 'ingredientId', 'category', 'note'], additionalProperties: false,
      properties: { date: businessDate, ingredientId: identifier, category: { enum: incidentCategories },
        note: { type: 'string', minLength: 3, maxLength: 500 }, quantity: { ...quantity, exclusiveMinimum: 0 } } } }
  }, async (request) => {
    const { date, note, ...input } = request.body;

    return envelope(await repository.command(actor(request), request.params.branchId, validDate(date),
      { action: 'report-incident', ...input, note: note.trim() }, request.id, readIdempotencyKey(request)), request.id);
  });
}
