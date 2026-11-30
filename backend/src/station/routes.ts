import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import { assert } from '../platform/errors.js';
import { actor, envelope, readIdempotencyKey } from '../platform/http.js';
import type { StationRepository, TicketStatus } from './types.js';

const stationParams = {
  type: 'object',
  required: ['station'],
  properties: { station: { type: 'string', enum: ['KITCHEN', 'BAR'] } }
};

const branchQuery = {
  type: 'object',
  required: ['branchId'],
  properties: {
    branchId: { type: 'string', minLength: 1 },
    status: { type: 'string', enum: ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'PICKED_UP', 'SERVED', 'DELAYED', 'REJECTED', 'CANCELLED'] }
  }
};

type StationQuery = { Params: { station: 'KITCHEN' | 'BAR' }; Querystring: { branchId: string; status?: TicketStatus } };

export function registerStationRoutes(app: FastifyInstance, repository: StationRepository, authenticate: onRequestHookHandler): void {
  const stationOptions = { preHandler: authenticate, schema: { params: stationParams, querystring: branchQuery } };
  app.get<StationQuery>('/api/v1/stations/:station/tickets', stationOptions, async (request) =>
    envelope(await repository.listTickets(actor(request), request.query.branchId, request.params.station, request.query.status), request.id));

  app.get<StationQuery>('/api/v1/stations/:station/recipients', stationOptions, async (request) =>
    envelope(await repository.listRecipients(actor(request), request.query.branchId, request.params.station), request.id));

  app.get<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/serving-queue', { preHandler: authenticate }, async (request) =>
    envelope(await repository.servingQueue(actor(request), request.params.branchId), request.id));

  for (const route of ['accept', 'start', 'ready', 'complete', 'pick-up', 'serve'] as const) {
    app.post<{ Params: { ticketId: string } }>(`/api/v1/tickets/:ticketId/${route}`, { preHandler: authenticate }, async (request) =>
      envelope(await repository.command(actor(request), request.params.ticketId,
        { action: route === 'complete' ? 'ready' : route }, readIdempotencyKey(request), request.id), request.id));
  }

  for (const action of ['delay', 'reject', 'shortage', 'handover'] as const) {
    const properties = {
      reason: { type: 'string', minLength: 1, maxLength: 200 },
      ...action === 'shortage' && { lineIndex: { type: 'integer', minimum: 0 }, quantity: { type: 'integer', minimum: 1 } },
      ...action === 'handover' && { recipientId: { type: 'string', minLength: 1, maxLength: 128 } }
    };

    const schema = { body: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } };

    app.post<{ Params: { ticketId: string }; Body: { reason: string; lineIndex?: number; quantity?: number; recipientId?: string } }>(
      `/api/v1/tickets/:ticketId/${action}`, { preHandler: authenticate, schema }, async (request) => {
        const { reason, lineIndex, quantity, recipientId } = request.body;
        const input = { action, reason: reason.trim() };

        if (action === 'shortage') {
          assert(lineIndex !== undefined && quantity !== undefined, 'VALIDATION_ERROR', 'Line and quantity are required', 422);

          return envelope(await repository.command(actor(request), request.params.ticketId,
            { ...input, action, lineIndex, quantity }, readIdempotencyKey(request), request.id), request.id);
        }

        if (action === 'handover') {
          assert(recipientId, 'VALIDATION_ERROR', 'Recipient is required', 422);

          return envelope(await repository.command(actor(request), request.params.ticketId,
            { ...input, action, recipientId }, readIdempotencyKey(request), request.id), request.id);
        }

        return envelope(await repository.command(actor(request), request.params.ticketId,
          { ...input, action }, readIdempotencyKey(request), request.id), request.id);
      });
  }
}
