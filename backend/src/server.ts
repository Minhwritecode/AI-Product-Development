import 'dotenv/config';
import { createPostgresBillingRepository } from './billing/postgres-repository.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { checkDatabase, createPool } from './db/pool.js';
import { createPostgresRepository } from './platform/postgres-repository.js';
import { createPostgresOperationsRepository } from './operations/postgres-repository.js';
import { createPostgresFohRepository } from './foh/postgres-repository.js';
import { createPostgresFloorRepository } from './floor/postgres-repository.js';
import { createPostgresOrderRepository } from './order/postgres-repository.js';
import { createPostgresStationRepository } from './station/postgres-repository.js';

import { startStationDelivery, stationDeliveryConfig } from './notifications/station-delivery.js';

const config = loadConfig();

const deliveryConfig = config.databaseUrl ? stationDeliveryConfig(process.env) : undefined;

const pool = config.databaseUrl
  ? createPool(config.databaseUrl, {
      ssl: config.databaseSsl,
      rejectUnauthorized: config.databaseSslRejectUnauthorized
    })
  : undefined;

const paymentGatewaySecret = process.env.PAYMENT_GATEWAY_SECRET?.trim();

if (paymentGatewaySecret && paymentGatewaySecret.length < 32) throw new Error('PAYMENT_GATEWAY_SECRET requires at least 32 characters');

const app = buildApp({
  insightsPool: pool,
  devicePushEnabled: Boolean(deliveryConfig?.includeDevices),
  trustOneProxy: process.env.TRUST_ONE_PROXY === 'true',
  corsOrigins: config.nodeEnv === 'production'
    ? (process.env.CORS_ALLOWED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean)
    : undefined,
  billingRepository: pool ? createPostgresBillingRepository(pool) : undefined,
  paymentGatewaySecret,
  repository: pool ? createPostgresRepository(pool) : undefined,
  operationsRepository: pool ? createPostgresOperationsRepository(pool) : undefined,
  fohRepository: pool ? createPostgresFohRepository(pool) : undefined,
  floorRepository: pool ? createPostgresFloorRepository(pool) : undefined,
  orderRepository: pool ? createPostgresOrderRepository(pool, config.jwtSecret) : undefined,
  stationRepository: pool ? createPostgresStationRepository(pool) : undefined,
  jwtSecret: config.jwtSecret,
  databaseStatus: async () => (pool ? checkDatabase(pool) : 'not-configured')
});

const port = config.port;

try {
  await app.listen({ host: process.env.LISTEN_HOST ?? '0.0.0.0', port });
} catch (error) {
  app.log.error(error);
  await pool?.end();
  process.exit(1);
}

const stopDelivery = pool && deliveryConfig ? startStationDelivery(pool, deliveryConfig, () => {
  app.log.error('Could not update station notification delivery');
}) : undefined;

const shutdown = async () => {
  await stopDelivery?.();
  await app.close();
  await pool?.end();
};

process.once('SIGINT', shutdown);

process.once('SIGTERM', shutdown);
