import { createHmac } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createPostgresRepository } from '../platform/postgres-repository.js';
import { createPostgresBillingRepository } from './postgres-repository.js';
import type { ProviderEvent } from './types.js';
import { allocateBill, calculateBill } from './domain.js';

it('keeps integer VND totals and allocates every dong once across all split modes', () => {
  const snapshot = calculateBill([{ id: 'first', name: 'Gà', quantity: 2, unitPrice: 101 }, { id: 'second', name: 'Cà phê', quantity: 1, unitPrice: 10 }],
    { taxBps: 1000, serviceBps: 500, cashierDiscountLimit: 3 }, 3);

  expect(snapshot).toMatchObject({ subtotal: 212, service: 10, tax: 22, total: 241 });
  expect(allocateBill(snapshot, 'EQUAL', [{}, {}]).map((part) => part.amount)).toEqual([120, 121]);
  expect(allocateBill(snapshot, 'GUEST', [{ guests: 1 }, { guests: 2 }]).map((part) => part.amount)).toEqual([80, 161]);
  expect(allocateBill(snapshot, 'CUSTOM', [{ amount: 100 }, { amount: 141 }]).map((part) => part.amount)).toEqual([100, 141]);
  expect(allocateBill(snapshot, 'ITEM', [{ lineIds: ['first'] }, { lineIds: ['second'] }]).reduce((sum, part) => sum + part.amount, 0)).toBe(241);
  expect(() => allocateBill(snapshot, 'ITEM', [{ lineIds: ['first'] }, { lineIds: ['first'] }])).toThrow();
});

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL;

if (databaseUrl) {
  it('reconciles cash and verified gateway payment, compensating refund, retry and close on PostgreSQL', async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const secret = 'test-gateway-signing-key-not-for-production';
    const app = buildApp({ repository: createPostgresRepository(pool), billingRepository: createPostgresBillingRepository(pool), paymentGatewaySecret: secret });

    try {
      await pool.query(`INSERT INTO menu_categories(id,restaurant_id,name) VALUES ('billing_menu','rest_luminex','Fixture');
        INSERT INTO menu_items(id,restaurant_id,category_id,name,price,status,station_code)
          VALUES ('billing_food','rest_luminex','billing_menu','Món thử',101,'PUBLISHED','KITCHEN');
        INSERT INTO service_sessions(id,branch_id,table_id,party_size,source_type,opened_by)
          VALUES ('billing_session','branch_central','table_01',2,'WALK_IN','usr_owner');
        UPDATE restaurant_tables SET status='IN_USE' WHERE id='table_01';
        INSERT INTO orders(id,branch_id,service_session_id,status,round_number,created_by)
          VALUES ('billing_order','branch_central','billing_session','SENT',1,'usr_owner');
        INSERT INTO ticket_snapshots(id,order_id,branch_id,station_code,status,snapshot)
          VALUES ('billing_ticket','billing_order','branch_central','KITCHEN','SERVED','{}');
        INSERT INTO order_lines(id,order_id,menu_item_id,item_name,unit_price,currency,quantity,station_code)
          VALUES ('billing_line','billing_order','billing_food','Món thử',101,'VND',1,'KITCHEN');`);
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'admin@luminex.local', password: 'luminex-demo' } });
      expect(login.statusCode).toBe(200);
      const headers = { authorization: `Bearer ${String(login.json().data.token)}` };

      function post(path: string, key: string, payload?: Parameters<typeof JSON.stringify>[0]) {
        return app.inject({ method: 'POST', url: `/api/v1/${path}`, headers: { ...headers, 'idempotency-key': `billing-test-${key}` }, payload });
      }

      const policy = await post('branches/branch_central/billing-policy', 'policy', { policy: { taxBps: 1000, serviceBps: 500, cashierDiscountLimit: 0 } });
      expect(policy.statusCode).toBe(200);
      const created = await post('service-sessions/billing_session/bills', 'create');
      expect(created.statusCode).toBe(200);
      const bill = `bills/${String(created.json().data.id)}`;
      const discount = await post(`${bill}/apply-discount`, 'discount', { amount: 1, reason: 'Chăm sóc khách' });
      expect(discount.json().data.snapshot.pendingDiscount.amount).toBe(1);
      expect((await post(`${bill}/approve-discount`, 'approve')).statusCode).toBe(200);
      const split = await post(`${bill}/split`, 'split', { mode: 'EQUAL', entries: [{}, {}] });
      expect(split.json().data.parts.map((part: { amount: number }) => part.amount)).toEqual([58, 58]);
      expect((await post(`${bill}/review`, 'review')).statusCode).toBe(200);
      const cash = { method: 'CASH', amount: 58, partNumber: 1 };
      const payment = await post(`${bill}/payments`, 'cash', cash);
      expect(payment.json().data.status).toBe('PARTIALLY_PAID');
      const retry = await post(`${bill}/payments`, 'cash', cash);
      expect(retry.json().data.payments).toHaveLength(1);
      expect((await post(`${bill}/payments`, 'cash', { ...cash, amount: 1 })).statusCode).toBe(409);

      function callback(input: Omit<ProviderEvent, 'timestamp'>, signed = true) {
        const payload = { ...input, timestamp: Math.floor(Date.now() / 1000) };
        const { eventId, resource, reference, amount, state, timestamp } = payload;
        const signature = createHmac('sha256', secret).update(JSON.stringify([eventId, resource, reference, amount, state, timestamp])).digest('hex');

        return app.inject({ method: 'POST', url: '/api/v1/payments/webhooks/gateway', headers: signed ? { 'x-payment-signature': signature } : undefined, payload });
      }

      const card = { method: 'CARD', amount: 58, partNumber: 2 };
      const attempt = await post(`${bill}/payments`, 'first-attempt', { ...card, reference: 'terminal-cancel' });
      expect(attempt.json().data.payments[1].status).toBe('PENDING');
      expect((await post(`${bill}/payments`, 'too-soon', { ...card, reference: 'terminal-too-soon' })).statusCode).toBe(409);
      const cancelled = { eventId: 'cancel-event', resource: 'payment', reference: 'terminal-cancel', amount: 58, state: 'CANCELLED' } satisfies Omit<ProviderEvent, 'timestamp'>;
      expect((await callback(cancelled, false)).statusCode).toBe(401);
      expect((await callback(cancelled)).statusCode).toBe(200);
      expect((await callback(cancelled)).statusCode).toBe(200);

      const terminal = await post(`${bill}/payments`, 'terminal', { ...card, reference: 'terminal-1' });
      expect(terminal.statusCode).toBe(200);
      expect(terminal.json().data.payments.find((item: { reference: string }) => item.reference === 'terminal-cancel').status).toBe('CANCELLED');
      expect(terminal.json().data.payments.find((item: { reference: string }) => item.reference === 'terminal-1').status).toBe('PENDING');
      const workspace = await app.inject({ url: '/api/v1/branches/branch_central/billing', headers });
      const day = String(workspace.json().data.day);
      const close = 'branches/branch_central/end-of-day/close';
      const observed = { CASH: 53, CARD: 50, TRANSFER: 0, EWALLET: 0 };
      expect((await post(close, 'blocked-close', { day, observed })).statusCode).toBe(409);
      const event = { eventId: 'terminal-event', resource: 'payment', reference: 'terminal-1', amount: 58, state: 'SUCCEEDED' } satisfies Omit<ProviderEvent, 'timestamp'>;
      expect((await callback({ ...event, amount: 57 })).statusCode).toBe(409);
      expect((await callback(event)).statusCode).toBe(200);
      expect((await callback(event)).statusCode).toBe(200);

      const paid = await app.inject({ url: `/api/v1/${bill}`, headers });
      expect(paid.json().data.status).toBe('PAID');
      expect((await post(`${bill}/void`, 'void-paid', { reason: 'Thử sửa bill' })).statusCode).toBe(409);
      const original = String(payment.json().data.payments[0].id);
      const refund = await post(`payments/${original}/refund`, 'refund', { amount: 5, reason: 'Hoàn tiền khách' });
      expect(refund.json().data.status).toBe('SUCCEEDED');
      const originalCard = String(paid.json().data.payments.find((item: { reference: string }) => item.reference === 'terminal-1').id);
      const cardRefund = await post(`payments/${originalCard}/refund`, 'refund-card', { amount: 8, reason: 'Hoàn một phần qua thiết bị' });
      expect(cardRefund.statusCode).toBe(200);
      expect(cardRefund.json().data.status).toBe('PENDING');
      expect((await post(close, 'blocked-by-refund', { day, observed })).statusCode).toBe(409);
      const refundEvent = { eventId: 'refund-event', resource: 'refund', reference: String(cardRefund.json().data.reference), amount: 8, state: 'SUCCEEDED' } satisfies Omit<ProviderEvent, 'timestamp'>;
      expect((await callback(refundEvent)).statusCode).toBe(200);
      expect((await callback(refundEvent)).statusCode).toBe(200);
      const report = await app.inject({ url: `/api/v1/branches/branch_central/end-of-day/reconciliation?day=${day}`, headers });
      expect(report.json().data.totals).toEqual(expect.arrayContaining([
        { method: 'CASH', collected: 58, refunded: 5, expected: 53 },
        { method: 'CARD', collected: 58, refunded: 8, expected: 50 }
      ]));
      const receipt = await app.inject({ url: `/api/v1/${bill}/receipt`, headers });
      expect(receipt.json().data.snapshot.total).toBe(116);
      const closed = await post(close, 'closed', { day, observed });
      expect(closed.statusCode).toBe(200);
      expect(closed.json().data.refunded).toBe(1);
      expect((await post(close, 'closed', { day, observed })).statusCode).toBe(200);
      expect((await post(`payments/${original}/refund`, 'after-close', { amount: 1, reason: 'Kỳ đã khóa' })).statusCode).toBe(409);
    } finally {
      await app.close();
      await pool.end();
    }
  }, 15_000);
}
