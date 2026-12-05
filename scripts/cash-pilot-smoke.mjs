import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const api = 'http://127.0.0.1:' + process.env.FRONTEND_PORT + '/api/v1';

const branchPath = '/branches/branch_central';

async function call(path, options = {}) {
  const { token, body, method = body ? 'POST' : 'GET', status = 200, key = randomUUID(), guestHeaders } = options;
  const headers = new Headers(guestHeaders);

  if (token) headers.set('Authorization', 'Bearer ' + token);

  if (body) headers.set('Content-Type', 'application/json');

  if (method !== 'GET') headers.set('Idempotency-Key', key);

  const response = await fetch(api + path, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const result = await response.json();
  assert.equal(response.status, status, method + ' ' + path + ' ' + (result.error?.code ?? ''));

  return result.data;
}

const login = async (email) => (await call('/auth/login', { body: { email, password: 'luminex-demo' } })).token;

const owner = await login('admin@luminex.local');

const cashier = await login('cashier@luminex.local');

const managerEmail = 'pilot-manager@luminex.local';

await call(branchPath + '/accounts', { token: owner, status: 201, body: {
  email: managerEmail, password: 'luminex-demo', displayName: 'Quản lý pilot', roles: ['MANAGER']
} });

const manager = await login(managerEmail);

const now = new Date();

const utcDate = now.toISOString().slice(0, 10);

const local = (timeZone) => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);

const timezone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((candidate) => local(candidate) !== utcDate);

assert(timezone, 'Fixture must have a different business date than UTC');

await call(branchPath, { token: owner, method: 'PATCH', body: { timezone } });

const businessDate = local(timezone);

const shift = await call('/shifts', { token: owner, status: 201, body: {
  branchId: 'branch_central', label: 'Ca thu tiền mặt kiểm thử',
  startsAt: new Date(now.getTime() - 300000).toISOString(), endsAt: new Date(now.getTime() + 3600000).toISOString()
} });

await call('/shifts/' + shift.id + '/open', { token: cashier, body: {}, status: 403 });

await call('/shifts/' + shift.id + '/open', { token: manager, body: {} });

const profiles = JSON.parse(await readFile(new URL('./fixtures/pilot-branch-profiles.json', import.meta.url), 'utf8'));

const policy = profiles.tableService;

await call(branchPath + '/billing-policy', { token: cashier, body: { policy }, status: 403 });

for (const sample of [profiles.compact, profiles.multiLocation, policy]) {
  const saved = await call(branchPath + '/billing-policy', { token: owner, body: { policy: sample } });
  assert.deepEqual(saved, sample);
}

const queue = await call('/guest/queues', { status: 201, body: {
  branchId: 'branch_central', partySize: 2, timeBudgetMinutes: 30, language: 'vi'
} });

const queuePath = '/foh/queues/' + queue.id;

assert.equal((await call(queuePath + '/call', { token: owner, method: 'POST' })).status, 'CALLED');

assert.equal((await call('/guest/queues/' + queue.id, { guestHeaders: { 'X-Queue-Access-Token': queue.accessToken } })).status, 'CALLED');

const session = await call('/service-sessions', { token: owner, status: 201, body: {
  branchId: 'branch_central', tableId: 'table_01', partySize: 2, sourceType: 'QUEUE', sourceId: queue.id
} });

assert.equal((await call(queuePath + '/seat', { token: owner, method: 'POST' })).status, 'SEATED');

const tableQr = await call('/tables/table_01/qr-token', { token: owner, method: 'POST' });

const order = await call('/service-sessions/' + session.id + '/orders', { token: owner, status: 201, body: {
  branchId: 'branch_central', coursePolicy: 'AS_READY', lines: [{ menuItemId: 'smoke_cash_item', quantity: 1 }]
} });

await call('/orders/' + order.id + '/send', { token: owner, body: {} });

const tickets = await call('/stations/KITCHEN/tickets?branchId=branch_central', { token: owner });

assert.equal(tickets.length, 1);

for (const action of ['start','ready','serve']) {
  await call('/tickets/' + tickets[0].id + '/' + action, { token: owner, body: {} });
}

const qrStatus = await call('/guest/table-status', { guestHeaders: { 'X-Table-Token': tableQr.token } });

assert.deepEqual(qrStatus.rounds.map(({ status }) => status), ['SERVED']);

const bill = await call('/service-sessions/' + session.id + '/bills', { token: cashier, body: {} });

const billPath = '/bills/' + bill.id;

const cashierDiscount = await call(billPath + '/apply-discount', {
  token: cashier, body: { amount: policy.cashierDiscountLimit, reason: 'Giảm trong hạn mức thu ngân' }
});

assert.equal(cashierDiscount.snapshot.discount, policy.cashierDiscountLimit);

const discount = await call(billPath + '/apply-discount', {
  token: cashier, body: { amount: 8000, reason: 'Giảm giá mẫu có quản lý duyệt' }
});

assert.equal(discount.snapshot.pendingDiscount.amount, 8000);

await call(billPath + '/approve-discount', { token: cashier, body: {}, status: 403 });

await call(billPath + '/approve-discount', { token: manager, body: {} });

const approved = await call(billPath + '/review', { token: cashier, body: {} });

assert.deepEqual([approved.snapshot.subtotal, approved.snapshot.discount, approved.snapshot.service, approved.snapshot.tax, approved.snapshot.total],
  [100000, 8000, 4600, 7728, 104328]);

const closePath = branchPath + '/end-of-day/close';

const close = { day: businessDate, shiftId: shift.id, observed: { CASH: 104328, CARD: 0, TRANSFER: 0, EWALLET: 0 } };

await call(closePath, { token: cashier, body: close, status: 409 });

const key = randomUUID();

const pay = { token: cashier, key, body: { method: 'CASH', amount: 104328, partNumber: 1 } };

const first = await call(billPath + '/payments', pay);

const repeated = await call(billPath + '/payments', pay);

assert.equal(first.status, 'PAID');

assert.deepEqual(repeated.payments, first.payments);

assert.equal(first.payments.length, 1);

assert.equal((await call(billPath + '/receipt', { token: cashier })).snapshot.total, 104328);

const reportPath = branchPath + '/end-of-day/reconciliation?day=' + businessDate + '&shiftId=' + shift.id;

const report = await call(reportPath, { token: cashier });

assert.equal(report.day, businessDate);

assert.equal(report.totals.find(({ method }) => method === 'CASH').expected, 104328);

const unmatched = { ...close, observed: { ...close.observed, CASH: 100000 } };

await call(closePath, { token: cashier, body: unmatched, status: 403 });

await call(closePath, { token: manager, body: unmatched, status: 409 });

await call(closePath, { token: cashier, body: close });

assert((await call(reportPath, { token: cashier })).close);

await call(closePath, { token: cashier, body: close, status: 409 });

const managerReportPath = branchPath + '/operational-report?day=' + businessDate + '&shiftId=' + shift.id;

await call(managerReportPath, { token: cashier, status: 403 });

const managerReport = await call(managerReportPath, { token: manager });

assert.equal(Number(managerReport.bills.find(({ id }) => id === bill.id)?.total), 104328);

const ingredientId = 'ingredient_chicken';

const purchase = await call('/purchase-orders', { token: owner, status: 201, body: {
  branchId: 'branch_central', supplierId: 'supplier_fresh', lines: [{ ingredientId, orderedQuantity: 2, unit: 'kg' }]
} });

await call('/purchase-orders/' + purchase.id + '/send', { token: owner, method: 'POST' });

const receiptKey = randomUUID();

const receiptBody = { purchaseOrderId: purchase.id, branchId: 'branch_central',
  lines: [{ ingredientId, acceptedQuantity: 1000, damagedQuantity: 0, rejectedQuantity: 0, unit: 'g' }] };

const receipt = await call('/goods-receipts/confirm', { token: owner, status: 201, key: receiptKey, body: receiptBody });

assert.equal((await call('/goods-receipts/confirm', { token: owner, status: 201, key: receiptKey, body: receiptBody })).id, receipt.id);

const warehouse = 'location_warehouse';

const branchStock = 'location_branch_central';

const transfer = await call('/stock-requests', { token: owner, status: 201, body: {
  fromLocationId: warehouse, toLocationId: branchStock, reason: 'Chuyển hàng cho ca nghiệm thu',
  lines: [{ ingredientId, requestedQuantity: 500, unit: 'g' }]
} });

for (const action of ['approve', 'ship', 'accept']) {
  await call('/stock-requests/' + transfer.id + '/' + action, { token: owner, body: {} });
}

const workspace = await call('/boh/workspace?branchId=branch_central', { token: owner });

assert.equal(workspace.stockBalances.find((row) => row.ingredientId === ingredientId && row.locationId === warehouse)?.quantity, 42500);

assert.equal(workspace.stockBalances.find((row) => row.ingredientId === ingredientId && row.locationId === branchStock)?.quantity, 8500);

const kitchen = await login('kitchen@luminex.local');

const stockDay = branchPath + '/stock-day';

const { businessDate: date } = await call(stockDay, { token: manager });

await call(stockDay + '/record-opening', { token: manager, body: { date, ingredientId, quantity: 8000, expectedDemand: 7500 } });

const stockIncident = await call(stockDay + '/report-incident', { token: kitchen, body: {
  date, ingredientId, category: 'SPILL_BREAKAGE', quantity: 200, note: 'Đổ khay trong lúc sơ chế'
} });

const incidents = branchPath + '/shift-incidents';

const alert = (await call(incidents, { token: manager })).items.find(({ kind, targetId }) => kind === 'STOCK_ALERT' && targetId === stockIncident.id);

assert(alert, 'The branch manager can open the alert for the reported stock incident');

await call(incidents, { token: cashier, status: 403 });

await call(incidents + '/' + alert.id + '/acknowledge', { token: manager, body: {} });

const acknowledged = (await call(incidents, { token: manager })).items.find(({ id }) => id === alert.id);

assert.equal(acknowledged?.owner, 'Quản lý pilot');

assert(acknowledged.acknowledgedAt);

console.log('Pilot passed: branch policy, guest queue, table QR, cash, receipt replay, shift close, stock transfer, and manager acknowledgement of the stock alert.');
