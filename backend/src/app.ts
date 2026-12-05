import { registerDeviceRoutes } from './notifications/device-routes.js';
import pg from 'pg';
import { registerInsightsRoutes } from './insights/routes.js';
import { registerStockDayRoutes } from './stock-day/routes.js';
import cors from '@fastify/cors';
import fastifyJwt from '@fastify/jwt';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createMemoryFloorRepository } from './floor/memory-repository.js';
import { registerFloorRoutes } from './floor/routes.js';
import type { FloorRepository } from './floor/types.js';
import { createMemoryFohRepository } from './foh/memory-repository.js';
import { registerQuickMenuRoutes } from './foh/quick-menu-routes.js';
import { registerFohRoutes } from './foh/routes.js';
import type { FohRepository } from './foh/types.js';
import { createMemoryOperationsRepository } from './operations/memory-repository.js';
import { registerInventoryVarianceRoutes } from './operations/inventory-variance-routes.js';
import { registerOperationsRoutes } from './operations/routes.js';
import type { OperationsRepository } from './operations/types.js';
import { createMemoryOrderRepository } from './order/memory-repository.js';
import { registerOrderRoutes } from './order/routes.js';
import type { OrderRepository } from './order/types.js';
import { AppError, assert } from './platform/errors.js';
import { registerHttpHardening } from './platform/http-hardening.js';
import { envelope } from './platform/http.js';
import { createMemoryRepository } from './platform/memory-repository.js';
import { registerPlatformRoutes } from './platform/routes.js';
import type { PlatformRepository } from './platform/types.js';
import { createMemoryStationRepository } from './station/memory-repository.js';
import { registerStationRoutes } from './station/routes.js';
import type { StationRepository } from './station/types.js';

import { registerBillingRoutes } from './billing/routes.js';
import type { BillingRepository } from './billing/types.js';

type JwtPayload = { sub: string; sid: string };

export type AppOptions = {
  repository?: PlatformRepository;
  operationsRepository?: OperationsRepository;
  fohRepository?: FohRepository;
  floorRepository?: FloorRepository;
  orderRepository?: OrderRepository;
  stationRepository?: StationRepository;
  jwtSecret?: string;
  corsOrigins?: string[];
  trustOneProxy?: boolean;
  devicePushEnabled?: boolean;
  insightsPool?: pg.Pool;
  billingRepository?: BillingRepository;
  paymentGatewaySecret?: string;
  databaseStatus?: () => Promise<'ok' | 'unavailable' | 'not-configured'>;
};

export function buildApp(options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: true, disableRequestLogging: true, bodyLimit: 262144, trustProxy: options.trustOneProxy ? (_address, hop) => hop === 0 : false });
  const repository = options.repository ?? createMemoryRepository();
  const operationsRepository = options.operationsRepository ?? createMemoryOperationsRepository();
  const floorRepository = options.floorRepository ?? createMemoryFloorRepository();

  const fohRepository = options.fohRepository ?? createMemoryFohRepository(async (current, branchId) =>
    (await floorRepository.board(current, branchId)).tables.filter((table) => table.status === 'READY'));

  const stationRepository = options.stationRepository ?? createMemoryStationRepository(operationsRepository);
  const orderRepository = options.orderRepository ?? createMemoryOrderRepository(stationRepository);
  const jwtSecret = options.jwtSecret ?? process.env.JWT_SECRET ?? 'luminex-local-development-secret';

  app.register(cors, { origin: options.corsOrigins ?? true });
  registerHttpHardening(app);
  app.register(fastifyJwt, {
    secret: jwtSecret,
    sign: { expiresIn: '12h' },
    verify: { maxAge: '12h' }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ data: null, meta: { requestId: request.id }, error: { code: error.code, message: error.message, fields: error.fields } });
    }

    if (error instanceof Error && 'validation' in error) {
      return reply.code(422).send({ data: null, meta: { requestId: request.id }, error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', fields: {} } });
    }

    if (error instanceof Error && 'statusCode' in error && error.statusCode === 413) {
      return reply.code(413).send({ data: null, meta: { requestId: request.id },
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Dữ liệu gửi lên vượt giới hạn.', fields: {} } });
    }

    const errorCode = error instanceof pg.DatabaseError && /^[A-Z0-9]{5}$/.test(error.code ?? '') ? error.code : undefined;

    request.log.error({ errorType: error instanceof Error ? error.name : 'UnknownError', errorCode, route: request.routeOptions.url ?? 'unmatched' }, 'request failed');

    return reply.code(500).send({ data: null, meta: { requestId: request.id }, error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error', fields: {} } });
  });

  async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    try {
      await request.jwtVerify<JwtPayload>();
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Authentication required', 401);
    }

    // SAFETY: The verified JWT contains the claims signed by the login endpoint.
    const payload = request.user as JwtPayload;
    assert(payload.sub && payload.sid, 'UNAUTHENTICATED', 'Authentication required', 401);
    assert(!(await repository.isSessionRevoked(payload.sid)), 'SESSION_REVOKED', 'Session is no longer active', 401);
    const currentActor = await repository.findActor(payload.sub);
    assert(currentActor, 'UNAUTHENTICATED', 'Authentication required', 401);
    request.actor = currentActor;
    request.sessionId = payload.sid;
  }

  // System & Health endpoints
  app.get('/health', async (request) => envelope({ status: 'ok', service: 'luminex-backend', version: 'platform-foundation' }, request.id));

  app.get('/ready', async (request, reply) => {
    const postgres = options.databaseStatus ? await options.databaseStatus() : 'not-configured';
    const ready = postgres === 'ok';

    return reply.code(ready ? 200 : 503).send(envelope({ status: ready ? 'ready' : 'degraded', dependencies: { postgres } }, request.id));
  });

  app.get('/api/v1', async (request) => envelope({ name: 'Luminex API', version: 'v1', status: 'platform-foundation' }, request.id));

  // Domain routes
  registerPlatformRoutes(app, repository, authenticate);
  registerOperationsRoutes(app, operationsRepository, repository, authenticate);
  registerFohRoutes(app, fohRepository, authenticate);
  registerFloorRoutes(app, floorRepository, authenticate);
  registerOrderRoutes(app, orderRepository, authenticate, stationRepository);
  registerStationRoutes(app, stationRepository, authenticate);

  if (options.billingRepository) registerBillingRoutes(app, options.billingRepository, authenticate, options.paymentGatewaySecret);

  if (options.insightsPool) {
    registerQuickMenuRoutes(app, options.insightsPool, authenticate);
    registerInventoryVarianceRoutes(app, options.insightsPool, authenticate);
    registerInsightsRoutes(app, options.insightsPool, authenticate);
    registerStockDayRoutes(app, options.insightsPool, authenticate);
    registerDeviceRoutes(app, options.insightsPool, authenticate, options.devicePushEnabled ?? false);
  }

  return app;
}
