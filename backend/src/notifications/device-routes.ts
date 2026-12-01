import type { FastifyInstance, FastifyRequest, onRequestHookHandler } from 'fastify';
import type pg from 'pg';
import { actor, envelope } from '../platform/http.js';
import { assert, assertBranchScope } from '../platform/errors.js';

function staffDevice(request: FastifyRequest, branchId: string) {
  const staff = actor(request);
  assertBranchScope(staff, branchId);
  assert(staff.roles.some((role) => role === 'SERVER' || role === 'MANAGER'), 'FORBIDDEN', 'Thiết bị nhận thông báo dành cho Server và Manager', 403);
  assert(request.sessionId, 'UNAUTHENTICATED', 'Phiên không hợp lệ', 401);

  return { staff, sessionId: request.sessionId };
}

export function registerDeviceRoutes(app: FastifyInstance, pool: pg.Pool, authenticate: onRequestHookHandler, enabled: boolean) {
  app.get<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/notification-device', { preHandler: authenticate }, async (request, reply) => {
    const { branchId } = request.params;
    const { staff, sessionId } = staffDevice(request, branchId);
    reply.header('Cache-Control', 'no-store');

    const registered = await pool.query(
      `SELECT 1 FROM notification_devices WHERE actor_id=$1 AND branch_id=$2 AND session_id=$3
       AND refreshed_at>now()-interval '30 days' LIMIT 1`, [staff.id, branchId, sessionId]
    );

    return envelope({ enabled, registered: Boolean(registered.rowCount) }, request.id);
  });

  app.put<{ Params: { branchId: string }; Body: { platform: 'ios' | 'android'; token: string } }>(
    '/api/v1/branches/:branchId/notification-device', {
      preHandler: authenticate, schema: { body: { type: 'object', additionalProperties: false,
        required: ['platform','token'], properties: { platform: { enum: ['ios','android'] },
          token: { type: 'string', minLength: 20, maxLength: 4096, pattern: '^[a-zA-Z0-9:_-]+$' } } } }
    }, async (request) => {
      const { branchId } = request.params;
      const { staff, sessionId } = staffDevice(request, branchId);
      assert(enabled, 'PUSH_UNAVAILABLE', 'Môi trường chưa cấu hình gửi push', 503);
      await pool.query(
        `WITH registered AS (
           INSERT INTO notification_devices(actor_id,branch_id,session_id,platform,device_token)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (actor_id,branch_id,session_id,platform)
           DO UPDATE SET device_token=EXCLUDED.device_token, refreshed_at=now() RETURNING actor_id
         )
         INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id)
         SELECT $2,actor_id,'DEVICE_REGISTERED','NOTIFICATION_DEVICE',$4,$6 FROM registered`,
        [staff.id, branchId, sessionId, request.body.platform, request.body.token, request.id]
      );

      return envelope({ enabled, registered: true }, request.id);
    }
  );

  app.delete<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/notification-device', { preHandler: authenticate }, async (request) => {
    const { branchId } = request.params;
    const { staff, sessionId } = staffDevice(request, branchId);
    await pool.query(
      `WITH removed AS (
         DELETE FROM notification_devices WHERE actor_id=$1 AND branch_id=$2 AND session_id=$3 RETURNING platform
       )
       INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id)
       SELECT $2,$1,'DEVICE_REMOVED','NOTIFICATION_DEVICE',platform,$4 FROM removed`,
      [staff.id, branchId, sessionId, request.id]
    );

    return envelope({ enabled, registered: false }, request.id);
  });
}
