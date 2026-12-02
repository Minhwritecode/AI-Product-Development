import { randomUUID } from 'node:crypto';
import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import { assert, assertPermission, branchAccess } from './errors.js';
import { actor, envelope, readBody, readIdempotencyKey } from './http.js';
import type { CreateStaffAccount, PlatformRepository, RoleCode } from './types.js';

const loginSchema = {
  body: {
    type: 'object',
    required: ['email', 'password'],
    properties: {
      email: { type: 'string', format: 'email' },
      password: { type: 'string', minLength: 8 }
    },
    additionalProperties: false
  }
} as const;

const assignableRoles = ['ADMIN', 'MANAGER', 'HOST', 'SERVER', 'KITCHEN', 'BAR', 'CASHIER', 'PURCHASING', 'WAREHOUSE'];

const membershipReason = { type: 'string', minLength: 3, maxLength: 200 };

const restaurantSchema = {
  body: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 2 },
      defaultCurrency: { type: 'string', minLength: 3, maxLength: 3 },
      defaultLocale: { type: 'string' }
    },
    additionalProperties: false
  }
} as const;

const branchSchema = {
  body: {
    type: 'object',
    required: ['name', 'code'],
    properties: {
      name: { type: 'string', minLength: 2 },
      code: { type: 'string', pattern: '^[A-Z0-9_-]{2,24}$' },
      timezone: { type: 'string' },
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      locale: { type: 'string' },
      serviceHours: { type: 'object' }
    },
    additionalProperties: false
  }
} as const;

const areaSchema = {
  body: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 2 },
      sortOrder: { type: 'integer', minimum: 1 }
    },
    additionalProperties: false
  }
} as const;

const tableSchema = {
  body: {
    type: 'object',
    required: ['label', 'capacity'],
    properties: {
      label: { type: 'string', minLength: 1 },
      capacity: { type: 'integer', minimum: 1, maximum: 30 },
      accessibilityTags: { type: 'array', items: { type: 'string' } }
    },
    additionalProperties: false
  }
} as const;

export function registerPlatformRoutes(app: FastifyInstance, repository: PlatformRepository, authenticate: onRequestHookHandler): void {
  app.post<{ Body: { email: string; password: string } }>('/api/v1/auth/login', { schema: loginSchema }, async (request, reply) => {
    const { email, password } = readBody<{ email: string; password: string }>(request);
    const user = await repository.authenticate(email.toLowerCase().trim(), password);
    assert(user, 'INVALID_CREDENTIALS', 'Email or password is incorrect', 401);
    const sessionId = `sess_${randomUUID()}`;
    const token = await app.jwt.sign({ sub: user.id, sid: sessionId });

    return reply.header('Cache-Control', 'no-store').send(envelope({ token, user }, request.id));
  });

  app.post('/api/v1/auth/logout', { preHandler: authenticate }, async (request) => {
    const currentActor = actor(request);
    const sessionId = request.sessionId;
    assert(sessionId, 'UNAUTHENTICATED', 'Authentication required', 401);
    await repository.revokeSession(sessionId, currentActor, request.id);

    return envelope({ revoked: true }, request.id);
  });

  app.get('/api/v1/auth/me', { preHandler: authenticate }, async (request, reply) => {
    return reply.header('Cache-Control', 'no-store').send(envelope({ user: actor(request), sessionId: request.sessionId }, request.id));
  });

  app.get('/api/v1/workspace/context', { preHandler: authenticate }, async (request, reply) => {
    const user = actor(request);
    const branches = await repository.listWorkspaceBranches(user);

    return reply.header('Cache-Control', 'no-store').send(envelope({ user, branches }, request.id));
  });

  app.get('/api/v1/setup/overview', { preHandler: authenticate }, async (request) => {
    return envelope(await repository.getSetupOverview(actor(request)), request.id);
  });

  app.get<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/setup', { preHandler: authenticate }, async (request) => {
    return envelope(await repository.getBranchSetup(actor(request), request.params.branchId), request.id);
  });

  app.post<{ Body: { name: string; defaultCurrency?: string; defaultLocale?: string } }>('/api/v1/restaurants', { preHandler: authenticate, schema: restaurantSchema }, async (request, reply) => {
    const input = readBody<{ name: string; defaultCurrency?: string; defaultLocale?: string }>(request);
    assertPermission(actor(request), 'restaurant:write');

    return reply.code(201).send(envelope(await repository.createRestaurant(actor(request), { name: input.name, defaultCurrency: input.defaultCurrency, defaultLocale: input.defaultLocale }, request.id), request.id));
  });

  app.post<{ Params: { restaurantId: string }; Body: { name: string; code: string; timezone?: string; currency?: string; locale?: string; serviceHours?: Record<string, { open: string; close: string }> } }>('/api/v1/restaurants/:restaurantId/branches', { preHandler: authenticate, schema: branchSchema }, async (request, reply) => {
    const input = readBody<{ name: string; code: string; timezone?: string; currency?: string; locale?: string; serviceHours?: Record<string, { open: string; close: string }> }>(request);

    return reply.code(201).send(envelope(await repository.createBranch(actor(request), request.params.restaurantId, { name: input.name, code: input.code, timezone: input.timezone, currency: input.currency, locale: input.locale, serviceHours: input.serviceHours }, request.id), request.id));
  });

  app.patch<{ Params: { branchId: string }; Body: { name?: string; timezone?: string; currency?: string; locale?: string; serviceHours?: Record<string, { open: string; close: string }>; status?: 'ACTIVE' | 'INACTIVE' } }>('/api/v1/branches/:branchId', { preHandler: authenticate }, async (request) => {
    const input = readBody<{ name?: string; timezone?: string; currency?: string; locale?: string; serviceHours?: Record<string, { open: string; close: string }>; status?: 'ACTIVE' | 'INACTIVE' }>(request);

    return envelope(await repository.updateBranch(actor(request), request.params.branchId, input, request.id), request.id);
  });

  app.post<{ Params: { branchId: string }; Body: { name: string; sortOrder?: number } }>('/api/v1/branches/:branchId/areas', { preHandler: authenticate, schema: areaSchema }, async (request, reply) => {
    const input = readBody<{ name: string; sortOrder?: number }>(request);

    return reply.code(201).send(envelope(await repository.createArea(actor(request), request.params.branchId, { name: input.name, sortOrder: input.sortOrder }, request.id), request.id));
  });

  app.post<{ Params: { areaId: string }; Body: { label: string; capacity: number; accessibilityTags?: string[] } }>('/api/v1/areas/:areaId/tables', { preHandler: authenticate, schema: tableSchema }, async (request, reply) => {
    const input = readBody<{ label: string; capacity: number; accessibilityTags?: string[] }>(request);

    return reply.code(201).send(envelope(await repository.createTable(actor(request), request.params.areaId, { label: input.label, capacity: input.capacity, accessibilityTags: input.accessibilityTags }, request.id), request.id));
  });

  app.get<{ Params: { branchId: string } }>('/api/v1/branches/:branchId/memberships', { preHandler: authenticate }, async (request, reply) => {
    assert(repository.listBranchMembers, 'NOT_AVAILABLE', 'Branch memberships require PostgreSQL', 503);

    return reply.header('Cache-Control', 'no-store').send(envelope(await repository.listBranchMembers(actor(request), request.params.branchId), request.id));
  });

  app.post<{ Params: { branchId: string }; Body: { email: string; roles: RoleCode[]; reason: string } }>(
    '/api/v1/branches/:branchId/memberships/grant',
    { preHandler: authenticate, schema: { body: { type: 'object', required: ['email', 'roles', 'reason'], additionalProperties: false,
      properties: { email: { type: 'string', format: 'email', maxLength: 254 }, reason: membershipReason,
        roles: { type: 'array', minItems: 1, maxItems: 9, uniqueItems: true, items: { enum: assignableRoles } } } } } },
    async (request) => {
      assert(repository.changeBranchMembership, 'NOT_AVAILABLE', 'Branch memberships require PostgreSQL', 503);
      const reason = request.body.reason.trim();
      assert(reason.length >= 3, 'VALIDATION_ERROR', 'Nhập lý do cấp quyền', 422);

      return envelope(await repository.changeBranchMembership(actor(request), request.params.branchId, {
        action: 'grant', email: request.body.email.toLowerCase(), roles: [...request.body.roles].sort(), reason
      }, readIdempotencyKey(request), request.id), request.id);
    }
  );

  app.post<{ Params: { branchId: string; userId: string }; Body: { reason: string } }>(
    '/api/v1/branches/:branchId/memberships/:userId/revoke',
    { preHandler: authenticate, schema: { body: { type: 'object', required: ['reason'], additionalProperties: false, properties: { reason: membershipReason } } } },
    async (request) => {
      assert(repository.changeBranchMembership, 'NOT_AVAILABLE', 'Branch memberships require PostgreSQL', 503);
      const reason = request.body.reason.trim();
      assert(reason.length >= 3, 'VALIDATION_ERROR', 'Nhập lý do thu hồi quyền', 422);

      return envelope(await repository.changeBranchMembership(actor(request), request.params.branchId, {
        action: 'revoke', userId: request.params.userId, reason
      }, readIdempotencyKey(request), request.id), request.id);
    }
  );

  app.post<{ Params: { branchId: string }; Body: CreateStaffAccount }>(
    '/api/v1/branches/:branchId/accounts',
    { preHandler: authenticate, schema: { body: { type: 'object', required: ['displayName', 'email', 'password', 'roles'],
      additionalProperties: false, properties: {
        displayName: { type: 'string', minLength: 2, maxLength: 80 }, email: { type: 'string', format: 'email', maxLength: 254 },
        password: { type: 'string', minLength: 12, maxLength: 128 }, roles: {
          type: 'array', minItems: 1, maxItems: 9, uniqueItems: true, items: { enum: assignableRoles }
        }
      } } } },
    async (request, reply) => {
      assert(repository.createStaffAccount, 'NOT_AVAILABLE', 'Tạo tài khoản cần PostgreSQL', 503);
      const input = { ...request.body, email: request.body.email.toLowerCase(), displayName: request.body.displayName.trim(), roles: [...request.body.roles].sort() };
      assert(input.displayName.length >= 2 && input.password.trim().length >= 12,
        'VALIDATION_ERROR', 'Nhập tên và mật khẩu có ít nhất 12 ký tự', 422);

      return reply.code(201).header('Cache-Control', 'no-store').send(envelope(
        await repository.createStaffAccount(actor(request), request.params.branchId, input, readIdempotencyKey(request), request.id), request.id
      ));
    }
  );

  app.post<{ Params: { branchId: string; userId: string }; Body: { reason: string } }>(
    '/api/v1/branches/:branchId/accounts/:userId/deactivate',
    { preHandler: authenticate, schema: { body: { type: 'object', required: ['reason'], additionalProperties: false, properties: { reason: membershipReason } } } },
    async (request) => {
      assert(repository.deactivateStaffAccount, 'NOT_AVAILABLE', 'Vô hiệu hóa tài khoản cần PostgreSQL', 503);
      const reason = request.body.reason.trim();
      assert(reason.length >= 3, 'VALIDATION_ERROR', 'Nhập lý do vô hiệu hóa tài khoản', 422);
      const { branchId, userId } = request.params;

      return envelope(await repository.deactivateStaffAccount(actor(request), branchId, userId, reason, readIdempotencyKey(request), request.id), request.id);
    }
  );

  app.post<{ Params: { branchId: string; userId: string }; Body: { roles: RoleCode[] } }>(
    '/api/v1/branches/:branchId/memberships/:userId/set-roles',
    {
      preHandler: authenticate,
      schema: { body: { type: 'object', required: ['roles'], additionalProperties: false,
        properties: { roles: { type: 'array', uniqueItems: true, maxItems: 9, items: {
          enum: assignableRoles
        } } } } }
    },
    async (request) => {
      const { branchId, userId } = request.params;
      assert(repository.setBranchRoles, 'NOT_AVAILABLE', 'Branch roles require PostgreSQL', 503);

      return envelope(await repository.setBranchRoles(actor(request), branchId, userId, request.body.roles, request.id), request.id);
    }
  );

  app.get<{ Querystring: { branchId?: string; entityType?: string; action?: string; limit?: number } }>('/api/v1/audit/logs', { preHandler: authenticate }, async (request) => {
    const current = actor(request);

    const roles = request.query.branchId
      ? branchAccess(current, request.query.branchId).roles
      : current.branchIds.flatMap((id) => branchAccess(current, id).roles);

    assert(roles.some((role) => ['OWNER','ADMIN','MANAGER'].includes(role)), 'FORBIDDEN', 'Cần quyền xem audit', 403);

    return envelope(await repository.getAuditLogs(current, request.query), request.id);
  });
}
