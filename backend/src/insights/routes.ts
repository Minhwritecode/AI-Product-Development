import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import type pg from 'pg';
import { actor, envelope, readIdempotencyKey } from '../platform/http.js';
import { assert, assertPermission, branchAccess } from '../platform/errors.js';
import type { Actor } from '../platform/types.js';
import { getOperationalReport } from './reporting.js';
import { createPosReview } from './pos-review.js';
import type { Sale } from './pos-review.js';
import { suggestRecipe } from './assistant.js';
import { createShiftIncidentsRepository } from './shift-incidents-repository.js';

type Scope = { Params: { branchId: string }; Querystring: { day?: string; shiftId?: string } };

const id = { type: 'string', pattern: '^[a-zA-Z0-9_.:-]+$', maxLength: 128 };

const filters = { type: 'object', additionalProperties: false,
  properties: { day: { type: 'string', format: 'date' }, shiftId: id } };

function reportAccess(current: Actor, branchId: string) {
  assert(branchAccess(current, branchId).roles.some((role) => ['OWNER','ADMIN','MANAGER'].includes(role)), 'FORBIDDEN', 'Cần quyền quản lý chi nhánh', 403);
}

export function registerInsightsRoutes(app: FastifyInstance, pool: pg.Pool, authenticate: onRequestHookHandler) {
  const pos = createPosReview(pool);
  const shiftIncidents = createShiftIncidentsRepository(pool);

  app.get<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/shift-incidents', { preHandler: authenticate }, async (request, reply) => {
    const { branchId } = request.params;

    reportAccess(actor(request), branchId);
    reply.header('Cache-Control', 'no-store');

    return envelope(await shiftIncidents.list(branchId), request.id);
  });

  app.post<{ Params: { branchId: string; incidentId: string } }>('/api/v1/branches/:branchId/shift-incidents/:incidentId/acknowledge', {
    preHandler: authenticate,
    schema: { params: { type: 'object', required: ['branchId', 'incidentId'], properties: { branchId: id, incidentId: { type: 'string', pattern: '^incident_[a-f0-9]{32}$' } } } }
  }, async (request) => {
    const current = actor(request);
    const { branchId, incidentId } = request.params;
    const key = readIdempotencyKey(request);

    reportAccess(current, branchId);
    assertPermission(current, 'task:write', branchId);
    assert(key.length <= 128, 'VALIDATION_ERROR', 'Idempotency-Key quá dài', 422);

    return envelope(await shiftIncidents.acknowledge(branchId, incidentId, current.id, key, request.id), request.id);
  });

  async function report(current: Actor, branchId: string, day?: string, shiftId?: string) {
    reportAccess(current, branchId);
    const data = await getOperationalReport(pool, branchId, day, shiftId);
    assert(data, 'NOT_FOUND', 'Không tìm thấy chi nhánh', 404);
    assert(!shiftId || data.shifts.some((shift) => shift.id === shiftId), 'NOT_FOUND', 'Không tìm thấy ca trong ngày', 404);

    return data;
  }

  app.get<Scope>('/api/v1/branches/:branchId/operational-report', {
    preHandler: authenticate, schema: { querystring: filters }
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return envelope(await report(actor(request), request.params.branchId, request.query.day, request.query.shiftId), request.id);
  });

  app.get<Scope>('/api/v1/branches/:branchId/operational-report/export', {
    preHandler: authenticate, schema: { querystring: filters }
  }, async (request, reply) => {
    const data = await report(actor(request), request.params.branchId, request.query.day, request.query.shiftId);
    reply.header('Cache-Control', 'no-store').header('Content-Disposition', `attachment; filename="luminex-report-${data.day}.json"`);

    return envelope(data, request.id);
  });

  app.get<Scope>('/api/v1/branches/:branchId/integrations/pos/review', { preHandler: authenticate }, async (request) => {
    const branchId = request.params.branchId;
    reportAccess(actor(request), branchId);

    return envelope(await pos.list(branchId), request.id);
  });

  app.post<Scope & { Body: Sale }>('/api/v1/branches/:branchId/integrations/pos/review', {
    preHandler: authenticate,
    schema: { body: { type: 'object', required: ['source','eventKey','externalItemCode','soldAt','quantity'], additionalProperties: false,
      properties: { source: id, eventKey: id, externalItemCode: id, soldAt: { type: 'string', format: 'date-time' },
        quantity: { type: 'integer', minimum: 1, maximum: 100000 } } } }
  }, async (request) => {
    const current = actor(request);
    const branchId = request.params.branchId;
    reportAccess(current, branchId);
    const key = readIdempotencyKey(request);
    assert(key.length <= 128, 'VALIDATION_ERROR', 'Idempotency-Key quá dài', 422);

    return envelope(await pos.write(branchId, current.id, key, request.id, 'stage', request.body), request.id);
  });

  app.post<{ Params: { branchId: string; id: string }; Body: { recipeVersionId: string } }>('/api/v1/branches/:branchId/integrations/pos/review/:id/replay', {
    preHandler: authenticate, schema: { body: { type: 'object', required: ['recipeVersionId'], additionalProperties: false, properties: { recipeVersionId: id } } }
  }, async (request) => {
    const current = actor(request);
    const { branchId, id: reference } = request.params;
    reportAccess(current, branchId);
    const key = readIdempotencyKey(request);
    assert(key.length <= 128, 'VALIDATION_ERROR', 'Idempotency-Key quá dài', 422);

    return envelope(await pos.write(branchId, current.id, key, request.id, 'replay', { id: reference, recipeVersionId: request.body.recipeVersionId }), request.id);
  });

  app.post<{ Body: { branchId: string; day?: string; topic: 'SERVICE' | 'REVENUE' | 'USAGE' } }>('/api/v1/ai/copilot/query', {
    preHandler: authenticate, schema: { body: { type: 'object', required: ['branchId','topic'], additionalProperties: false,
      properties: { branchId: id, day: { type: 'string', format: 'date' }, topic: { enum: ['SERVICE','REVENUE','USAGE'] } } } }
  }, async (request) => {
    const { branchId, day, topic } = request.body;
    const projection = await report(actor(request), branchId, day);

    const responses = {
      SERVICE: { answer: `Đã mở ${projection.service.visits} phiên phục vụ, ghi nhận ${projection.service.no_shows} lượt đặt bàn không đến.`,
        source: projection.sources.service },
      REVENUE: { answer: `Kỳ này có ${projection.payments.length} phương thức ghi nhận thu hoặc hoàn tiền.`, source: projection.sources.money },
      USAGE: { answer: `Đã xác định recipe cho ${projection.theory.mapped} dòng món; ${projection.theory.unmapped} dòng chưa đủ dữ liệu.`, source: projection.sources.usage }
    };

    return envelope({ ...responses[topic], asOf: projection.asOf, limitations: ['Tóm tắt dựa trên dữ liệu của chi nhánh'], mode: 'LOCAL_RULES' }, request.id);
  });

  app.post<{ Body: { branchId: string; menuItemId: string; text: string } }>('/api/v1/ai/recipes/suggest', {
    preHandler: authenticate, schema: { body: { type: 'object', required: ['branchId','menuItemId','text'], additionalProperties: false,
      properties: { branchId: id, menuItemId: id, text: { type: 'string', minLength: 1, maxLength: 2000 } } } }
  }, async (request) => {
    const { branchId, menuItemId, text } = request.body;
    reportAccess(actor(request), branchId);
    const menu = await pool.query('SELECT 1 FROM menu_items mi JOIN branches b ON b.restaurant_id=mi.restaurant_id WHERE b.id=$1 AND mi.id=$2', [branchId, menuItemId]);
    assert(menu.rowCount, 'NOT_FOUND', 'Không tìm thấy món', 404);

    const ingredients = await pool.query<{ id: string; name: string; unit: string }>(
      `SELECT i.id,i.name,i.stock_unit AS unit FROM ingredients i JOIN branches b ON b.restaurant_id=i.restaurant_id
       WHERE b.id=$1 AND i.status='ACTIVE'`, [branchId]
    );

    const units = await pool.query<{ code: string; dimension: string }>("SELECT code,dimension FROM unit_catalog WHERE status='ACTIVE'");

    return envelope(suggestRecipe(text, ingredients.rows, units.rows), request.id);
  });
}
