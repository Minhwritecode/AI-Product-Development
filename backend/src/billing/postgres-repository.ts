import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { assert, assertBranchScope } from '../platform/errors.js';
import type { Actor } from '../platform/types.js';
import { allocateBill, calculateBill, methods, money } from './domain.js';
import type { BillLine, BillSnapshot, Part, Policy } from './domain.js';
import type { Bill, BillingRepository, Command, Payment, Target } from './types.js';

type Branch = { id: string; day: string; shift_id: string | null; currency: string };

type Refund = { id: string; payment_id: string; provider_ref: string | null; status: 'PENDING' | 'SUCCEEDED' | 'FAILED'; amount: string };

const managers = ['OWNER', 'ADMIN', 'MANAGER'];

const cashierRoles = [...managers, 'CASHIER'];

function permit(actor: Actor, command?: Command) {
  const roles = command?.action === 'create' ? [...cashierRoles, 'SERVER']
    : command && ['policy', 'approve-discount', 'void', 'refund'].includes(command.action) ? managers : cashierRoles;

  assert(actor.roles.some((role) => roles.includes(role)), 'FORBIDDEN', 'Thiếu quyền thu ngân', 403);
}

export function createPostgresBillingRepository(pool: pg.Pool): BillingRepository {
  async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function lockBranch(client: pg.PoolClient, branchId: string) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`billing:${branchId}`]);
  }

  async function branch(db: pg.Pool | pg.PoolClient, branchId: string): Promise<Branch> {
    const result = await db.query<Branch>(
      `SELECT b.id, b.currency, (now() AT TIME ZONE b.timezone)::date::text AS day,
         (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM shifts
          WHERE branch_id = b.id AND status = 'OPEN' AND now() >= starts_at AND now() < ends_at) AS shift_id
       FROM branches b WHERE b.id = $1`, [branchId]
    );

    assert(result.rows[0], 'NOT_FOUND', 'Không tìm thấy chi nhánh', 404);

    return result.rows[0];
  }

  async function assertUnlocked(client: pg.PoolClient, branchId: string, day: string, shiftId: string | null) {
    const closed = await client.query(
      'SELECT 1 FROM billing_day_closes WHERE branch_id=$1 AND business_date=$2 AND scope IN (\'BRANCH\',$3)', [branchId, day, shiftId]
    );

    assert(!closed.rowCount, 'PERIOD_CLOSED', 'Kỳ thu ngân đã khóa', 409);
  }

  async function getBill(db: pg.Pool | pg.PoolClient, id: string) {
    const rows = await db.query<Bill>('SELECT * FROM bills WHERE id=$1', [id]);
    assert(rows.rows[0], 'NOT_FOUND', 'Không tìm thấy bill', 404);

    return rows.rows[0];
  }

  async function getPayment(db: pg.Pool | pg.PoolClient, id: string) {
    const rows = await db.query<Payment>('SELECT * FROM payments WHERE id=$1', [id]);
    assert(rows.rows[0], 'NOT_FOUND', 'Không tìm thấy thanh toán', 404);

    return rows.rows[0];
  }

  async function policy(db: pg.Pool | pg.PoolClient, branchId: string): Promise<Policy> {
    const rows = await db.query<{ tax_bps: number; service_bps: number; cashier_discount_limit: string }>(
      'SELECT * FROM billing_policies WHERE branch_id=$1', [branchId]
    );

    const row = rows.rows[0];

    return row ? { taxBps: row.tax_bps, serviceBps: row.service_bps, cashierDiscountLimit: money(row.cashier_discount_limit) }
      : { taxBps: 0, serviceBps: 0, cashierDiscountLimit: 0 };
  }

  async function detail(db: pg.Pool | pg.PoolClient, bill: Bill) {
    const parts = await db.query<{ part_number: number; amount: string; line_ids: string[] }>(
      'SELECT * FROM bill_payment_parts WHERE bill_id=$1 ORDER BY part_number', [bill.id]
    );

    const payments = await db.query<Payment>('SELECT * FROM payments WHERE bill_id=$1 ORDER BY created_at,id', [bill.id]);

    const refunds = await db.query<Refund>(
      'SELECT r.* FROM payment_refunds r JOIN payments p ON p.id=r.payment_id WHERE p.bill_id=$1 ORDER BY r.created_at,r.id', [bill.id]
    );

    return {
      id: bill.id, sessionId: bill.session_id, status: bill.status, snapshot: bill.snapshot,
      parts: parts.rows.map((row) => ({ number: row.part_number, amount: money(row.amount), lineIds: row.line_ids })),
      payments: payments.rows.map((row) => ({ id: row.id, partNumber: row.part_number, method: row.method, amount: money(row.amount),
        status: row.status, reference: row.provider_ref })),
      refunds: refunds.rows.map((row) => ({ id: row.id, paymentId: row.payment_id, amount: money(row.amount), status: row.status, reference: row.provider_ref }))
    };
  }

  async function replaceParts(client: pg.PoolClient, billId: string, parts: Part[]) {
    await client.query('DELETE FROM bill_payment_parts WHERE bill_id=$1', [billId]);

    for (const part of parts) {
      await client.query('INSERT INTO bill_payment_parts VALUES ($1,$2,$3,$4)', [billId, part.number, part.amount, JSON.stringify(part.lineIds)]);
    }
  }

  async function saveSnapshot(client: pg.PoolClient, bill: Bill, snapshot: BillSnapshot) {
    await client.query("UPDATE bills SET snapshot=$2, status='OPEN' WHERE id=$1", [bill.id, snapshot]);
    await replaceParts(client, bill.id, [{ number: 1, amount: snapshot.total, lineIds: [] }]);
  }

  async function audit(client: pg.PoolClient, input: { branchId: string; actorId: string | null; action: string; id: string; requestId: string; reason?: string }) {
    await client.query(
      `INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id,reason) VALUES ($1,$2,$3,'BILLING',$4,$5,$6)`,
      [input.branchId, input.actorId, input.action, input.id, input.requestId, input.reason]
    );
  }

  async function updatePaid(client: pg.PoolClient, bill: Bill) {
    const collected = await client.query<{ amount: string }>(
      "SELECT COALESCE(sum(amount),0) AS amount FROM payments WHERE bill_id=$1 AND status='SUCCEEDED'", [bill.id]
    );

    const amount = money(collected.rows[0].amount);
    assert(amount <= bill.snapshot.total, 'CONFLICT', 'Số tiền đã thu vượt tổng bill', 409);
    const status = amount === bill.snapshot.total ? 'PAID' : amount > 0 ? 'PARTIALLY_PAID' : 'REVIEW';
    await client.query('UPDATE bills SET status=$2 WHERE id=$1', [bill.id, status]);

    if (status === 'PAID') {
      const paid = await detail(client, { ...bill, status });
      await client.query('INSERT INTO bill_receipts(id,bill_id,snapshot) VALUES ($1,$2,$3) ON CONFLICT (bill_id) DO NOTHING',
        [`receipt_${randomUUID()}`, bill.id, { billId: bill.id, currency: 'VND', lines: bill.snapshot.lines,
          discount: bill.snapshot.discount, service: bill.snapshot.service, tax: bill.snapshot.tax, total: amount,
          payments: paid.payments.filter((payment) => payment.status === 'SUCCEEDED').map(({ method, amount: paidAmount }) => ({ method, amount: paidAmount })) }]);
    }
  }

  async function report(db: pg.Pool | pg.PoolClient, branchId: string, day: string, shiftId?: string) {
    const params = [branchId, day, shiftId ?? null];

    const previous = await db.query<{ snapshot: { totals: Array<{ method: Payment['method']; collected: number; refunded: number; expected: number }>; unpaid: number; unbilled: number; voided: number; refunded: number; pending: number }; closed_at: Date }>(
      "SELECT snapshot, closed_at FROM billing_day_closes WHERE branch_id=$1 AND business_date=$2 AND scope=COALESCE($3,'BRANCH')", params
    );

    if (previous.rows[0]) return { ...previous.rows[0].snapshot, day, shiftId, close: previous.rows[0] };

    const totals = await db.query<{ method: Payment['method']; collected: string; refunded: string }>(
      `SELECT method, sum(collected) AS collected, sum(refunded) AS refunded FROM (
        SELECT method, amount AS collected, 0 AS refunded FROM payments
          WHERE branch_id=$1 AND business_date=$2 AND ($3::text IS NULL OR shift_id=$3) AND status='SUCCEEDED'
        UNION ALL SELECT p.method,0,r.amount FROM payment_refunds r JOIN payments p ON p.id=r.payment_id
          WHERE r.branch_id=$1 AND r.business_date=$2 AND ($3::text IS NULL OR r.shift_id=$3) AND r.status='SUCCEEDED'
      ) entries GROUP BY method`, params
    );

    const exceptions = await db.query<{ unpaid: number; unbilled: number; voided: number; refunded: number; pending: number }>(
      `SELECT
        (SELECT count(*)::int FROM bills WHERE branch_id=$1 AND business_date<=$2 AND ($3::text IS NULL OR shift_id=$3)
          AND status IN ('OPEN','REVIEW','PARTIALLY_PAID')) AS unpaid,
        (SELECT count(*)::int FROM service_sessions session JOIN branches b ON b.id=session.branch_id
         WHERE session.branch_id=$1 AND session.status='ACTIVE'
           AND (session.opened_at AT TIME ZONE b.timezone)::date <= $2::date
           AND ($3::text IS NULL OR EXISTS (
             SELECT 1 FROM shifts s WHERE s.id=$3 AND session.opened_at >= s.starts_at AND session.opened_at < s.ends_at))
           AND EXISTS (SELECT 1 FROM orders o WHERE o.service_session_id=session.id AND o.status IN ('DRAFT','SENT')
             AND (o.status='DRAFT' OR EXISTS (SELECT 1 FROM ticket_snapshots t WHERE t.order_id=o.id AND t.status NOT IN ('REJECTED','CANCELLED'))))
           AND NOT EXISTS (SELECT 1 FROM bills WHERE session_id=session.id AND status <> 'VOIDED')) AS unbilled,
        (SELECT count(*)::int FROM bills WHERE branch_id=$1 AND business_date=$2 AND ($3::text IS NULL OR shift_id=$3) AND status='VOIDED') AS voided,
        (SELECT count(DISTINCT p.bill_id)::int FROM payment_refunds r JOIN payments p ON p.id=r.payment_id
          WHERE r.branch_id=$1 AND r.business_date=$2 AND ($3::text IS NULL OR r.shift_id=$3) AND r.status='SUCCEEDED') AS refunded,
        ((SELECT count(*) FROM payments WHERE branch_id=$1 AND business_date<=$2 AND ($3::text IS NULL OR shift_id=$3) AND status='PENDING')
        + (SELECT count(*) FROM payment_refunds WHERE branch_id=$1 AND business_date<=$2 AND ($3::text IS NULL OR shift_id=$3) AND status='PENDING'))::int AS pending`,
      params
    );

    return { day, shiftId, totals: methods.map((method) => {
      const row = totals.rows.find((item) => item.method === method);
      const collected = money(row?.collected ?? '0');
      const refunded = money(row?.refunded ?? '0');

      return { method, collected, refunded, expected: collected - refunded };
    }), ...exceptions.rows[0], close: previous.rows[0] ?? null };
  }

  async function targetBranch(client: pg.PoolClient, target: Target) {
    if (target.kind === 'branch') return target.id;

    if (target.kind === 'bill') return (await getBill(client, target.id)).branch_id;

    if (target.kind === 'payment') return (await getPayment(client, target.id)).branch_id;
    const row = await client.query<{ branch_id: string }>('SELECT branch_id FROM service_sessions WHERE id=$1', [target.id]);
    assert(row.rows[0], 'NOT_FOUND', 'Không tìm thấy phiên phục vụ', 404);

    return row.rows[0].branch_id;
  }

  async function createBill(client: pg.PoolClient, sessionId: string, current: Branch) {
    const session = await client.query<{ status: string }>('SELECT status FROM service_sessions WHERE id=$1 AND branch_id=$2 FOR UPDATE', [sessionId, current.id]);
    assert(session.rows[0]?.status === 'ACTIVE', 'CONFLICT', 'Phiên phục vụ đã kết thúc', 409);
    const existing = await client.query<Bill>("SELECT * FROM bills WHERE session_id=$1 AND status <> 'VOIDED'", [sessionId]);

    if (existing.rows[0]) return detail(client, existing.rows[0]);

    const unfinished = await client.query(
      `SELECT 1 FROM ticket_snapshots t JOIN orders o ON o.id=t.order_id
       WHERE o.service_session_id=$1 AND t.status NOT IN ('SERVED','REJECTED','CANCELLED') LIMIT 1`, [sessionId]
    );

    assert(!unfinished.rowCount, 'CONFLICT', 'Xử lý các món đang chế biến trước khi lập bill', 409);

    const records = await client.query<{ id: string; item_name: string; quantity: number; unit_price: string; currency: string }>(
      `SELECT line.id,line.item_name,line.quantity,line.unit_price,line.currency
        FROM order_lines line JOIN orders o ON o.id=line.order_id
        JOIN ticket_snapshots t ON t.order_id=o.id AND t.station_code=line.station_code
        WHERE o.service_session_id=$1 AND o.branch_id=$2 AND o.status='SENT' AND t.status NOT IN ('REJECTED','CANCELLED')
        ORDER BY o.round_number,line.id`, [sessionId, current.id]
    );

    const draft = await client.query("SELECT 1 FROM orders WHERE service_session_id=$1 AND status='DRAFT' LIMIT 1", [sessionId]);
    assert(!draft.rowCount, 'CONFLICT', 'Còn lượt gọi món chưa gửi', 409);
    assert(records.rowCount, 'CONFLICT', 'Phiên chưa có món có thể tính tiền', 409);
    assert(current.currency === 'VND' && records.rows.every((row) => row.currency === 'VND'), 'CONFLICT', 'Luồng thu ngân hiện hỗ trợ VND', 409);
    const lines: BillLine[] = records.rows.map((row) => ({ id: row.id, name: row.item_name, quantity: row.quantity, unitPrice: money(row.unit_price) }));
    const snapshot = calculateBill(lines, await policy(client, current.id));
    const id = `bill_${randomUUID()}`;
    await client.query(
      "INSERT INTO bills(id,session_id,branch_id,business_date,shift_id,status,snapshot) VALUES ($1,$2,$3,$4,$5,'OPEN',$6)",
      [id, sessionId, current.id, current.day, current.shift_id, snapshot]
    );
    await replaceParts(client, id, [{ number: 1, amount: snapshot.total, lineIds: [] }]);

    return detail(client, await getBill(client, id));
  }

  async function apply(client: pg.PoolClient, current: Branch, actor: Actor, target: Target, command: Command, requestId: string): Promise<object> {
    if (command.action === 'policy') {
      const { taxBps, serviceBps, cashierDiscountLimit } = command.policy;
      await client.query(
        `INSERT INTO billing_policies VALUES ($1,$2,$3,$4) ON CONFLICT (branch_id) DO UPDATE SET
          tax_bps=EXCLUDED.tax_bps, service_bps=EXCLUDED.service_bps, cashier_discount_limit=EXCLUDED.cashier_discount_limit`,
        [current.id, taxBps, serviceBps, cashierDiscountLimit]
      );

      return command.policy;
    }

    if (command.action === 'close') {
      assert(command.day <= current.day, 'CONFLICT', 'Không thể chốt ngày trong tương lai', 409);

      if (command.shiftId) {
        const shift = await client.query(
          `SELECT 1 FROM shifts s JOIN branches b ON b.id=s.branch_id WHERE s.id=$1 AND s.branch_id=$2
           AND ($3::date BETWEEN (s.starts_at AT TIME ZONE b.timezone)::date AND (s.ends_at AT TIME ZONE b.timezone)::date)
           AND s.status <> 'CANCELLED' FOR UPDATE OF s`, [command.shiftId, current.id, command.day]
        );

        assert(shift.rowCount, 'NOT_FOUND', 'Không tìm thấy ca trong ngày', 404);
      }

      const summary = await report(client, current.id, command.day, command.shiftId);
      assert(!summary.close && !summary.unpaid && !summary.unbilled && !summary.pending, 'CONFLICT', 'Còn bill chưa thu, giao dịch chờ hoặc kỳ đã chốt', 409);
      const differences = summary.totals.map((row) => ({ method: row.method, observed: command.observed[row.method], difference: command.observed[row.method] - row.expected }));

      if (differences.some((row) => row.difference !== 0)) {
        assert(actor.roles.some((role) => managers.includes(role)), 'FORBIDDEN', 'Cần quản lý xử lý chênh lệch', 403);
        assert(command.reason, 'CONFLICT', 'Cần ghi lý do xử lý chênh lệch', 409);
      }

      const snapshot = { ...summary, differences, reason: command.reason, ownerId: actor.id };
      await client.query('INSERT INTO billing_day_closes(branch_id,business_date,scope,actor_id,snapshot) VALUES ($1,$2,$3,$4,$5)',
        [current.id, command.day, command.shiftId ?? 'BRANCH', actor.id, snapshot]);

      return snapshot;
    }

    if (command.action === 'create') return createBill(client, target.id, current);

    if (command.action === 'cancel' || command.action === 'refund') {
      const payment = await getPayment(client, target.id);

      if (command.action === 'cancel') {
        assert(payment.status === 'PENDING', 'CONFLICT', 'Chỉ giao dịch đang chờ mới có thể hủy', 409);
        assert(!payment.provider_ref, 'CONFLICT', 'Hủy trên thiết bị thanh toán và đợi xác nhận từ gateway', 409);
        await client.query("UPDATE payments SET status='CANCELLED' WHERE id=$1", [payment.id]);

        return { id: payment.id, status: 'CANCELLED' };
      }

      assert((await getBill(client, payment.bill_id)).status === 'PAID', 'CONFLICT', 'Hoàn tiền sau khi bill đã thu đủ', 409);
      assert(payment.status === 'SUCCEEDED', 'CONFLICT', 'Thanh toán gốc chưa thành công', 409);

      const previous = await client.query<{ amount: string }>(
        "SELECT COALESCE(sum(amount),0) AS amount FROM payment_refunds WHERE payment_id=$1 AND status IN ('PENDING','SUCCEEDED')", [payment.id]
      );

      assert(command.amount <= money(payment.amount) - money(previous.rows[0].amount), 'CONFLICT', 'Số tiền hoàn vượt thanh toán gốc', 409);
      const id = `refund_${randomUUID()}`;
      const status = payment.method === 'CASH' ? 'SUCCEEDED' : 'PENDING';
      const reference = status === 'PENDING' ? id : null;
      await client.query(
        `INSERT INTO payment_refunds(id,payment_id,branch_id,business_date,shift_id,amount,status,reason,provider_ref)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, payment.id, current.id, current.day, current.shift_id, command.amount, status, command.reason, reference]
      );

      return { id, status, reference };
    }

    const bill = await getBill(client, target.id);

    if (command.action === 'pay') {
      assert(['REVIEW', 'PARTIALLY_PAID'].includes(bill.status) && !bill.snapshot.pendingDiscount, 'CONFLICT', 'Cần duyệt bill trước khi thu', 409);

      const balance = await client.query<{ available: string }>(
        `SELECT part.amount - COALESCE(sum(p.amount) FILTER (WHERE p.status IN ('SUCCEEDED','PENDING')),0) AS available
          FROM bill_payment_parts part LEFT JOIN payments p ON p.bill_id=part.bill_id AND p.part_number=part.part_number
          WHERE part.bill_id=$1 AND part.part_number=$2 GROUP BY part.amount`, [bill.id, command.partNumber]
      );

      assert(balance.rows[0] && command.amount <= money(balance.rows[0].available), 'CONFLICT', 'Số tiền vượt phần còn phải thu', 409);
      const id = `payment_${randomUUID()}`;
      const status = command.method === 'CASH' ? 'SUCCEEDED' : 'PENDING';
      const reference = status === 'PENDING' ? command.reference : null;
      assert(status === 'SUCCEEDED' || reference, 'VALIDATION_ERROR', 'Nhập mã giao dịch từ thiết bị hoặc gateway', 422);

      const inserted = await client.query(
        `INSERT INTO payments(id,bill_id,part_number,branch_id,business_date,shift_id,method,amount,status,provider_ref,settled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $9='SUCCEEDED' THEN now() END)
         ON CONFLICT (provider_ref) DO NOTHING`,
        [id, bill.id, command.partNumber, current.id, current.day, current.shift_id, command.method, command.amount, status, reference]
      );

      assert(inserted.rowCount, 'CONFLICT', 'Mã giao dịch đã được sử dụng', 409);

      if (status === 'SUCCEEDED') await updatePaid(client, bill);

      return detail(client, await getBill(client, bill.id));
    }

    assert(['OPEN', 'REVIEW'].includes(bill.status), 'CONFLICT', 'Bill đã phát sinh thanh toán hoặc đã hủy', 409);

    if (command.action === 'review') {
      const unsafe = await client.query(
        `SELECT 1 FROM ticket_snapshots t JOIN orders o ON o.id=t.order_id
          WHERE o.service_session_id=$1 AND t.status NOT IN ('SERVED','REJECTED','CANCELLED') LIMIT 1`, [bill.session_id]
      );

      assert(!unsafe.rowCount, 'CONFLICT', 'Còn món chưa phục vụ hoặc cần xử lý', 409);

      const sold = await client.query<{ id: string }>(
        `SELECT line.id FROM order_lines line JOIN orders o ON o.id=line.order_id
          JOIN ticket_snapshots t ON t.order_id=o.id AND t.station_code=line.station_code
          WHERE o.service_session_id=$1 AND o.status='SENT' AND t.status='SERVED' ORDER BY line.id`, [bill.session_id]
      );

      assert(JSON.stringify(sold.rows.map((line) => line.id)) === JSON.stringify(bill.snapshot.lines.map((line) => line.id).sort()),
        'CONFLICT', 'Danh sách món đã thay đổi. Hủy và tạo lại bill trước khi thu.', 409);
      await client.query("UPDATE bills SET status='REVIEW' WHERE id=$1", [bill.id]);

      if (bill.snapshot.total === 0 && !bill.snapshot.pendingDiscount) await updatePaid(client, bill);

      return detail(client, await getBill(client, bill.id));
    }

    const hasPayments = await client.query(
      command.action === 'void'
        ? "SELECT 1 FROM payments WHERE bill_id=$1 AND status IN ('PENDING','SUCCEEDED') LIMIT 1"
        : 'SELECT 1 FROM payments WHERE bill_id=$1 LIMIT 1', [bill.id]
    );

    assert(!hasPayments.rowCount, 'CONFLICT', 'Bill đã có lịch sử giao dịch', 409);

    if (command.action === 'void') {
      await client.query("UPDATE bills SET status='VOIDED' WHERE id=$1", [bill.id]);
    } else if (command.action === 'discount') {
      assert(command.amount <= bill.snapshot.subtotal, 'INVALID_AMOUNT', 'Giảm giá vượt tiền món', 422);

      if (command.amount > bill.snapshot.policy.cashierDiscountLimit) {
        await client.query('UPDATE bills SET snapshot=$2 WHERE id=$1', [bill.id, {
          ...bill.snapshot, pendingDiscount: { amount: command.amount, reason: command.reason, requestedBy: actor.id }
        }]);
      } else {
        await saveSnapshot(client, bill, calculateBill(bill.snapshot.lines, bill.snapshot.policy, command.amount));
      }
    } else if (command.action === 'approve-discount') {
      const pending = bill.snapshot.pendingDiscount;
      assert(pending, 'CONFLICT', 'Không có giảm giá chờ duyệt', 409);
      await saveSnapshot(client, bill, calculateBill(bill.snapshot.lines, bill.snapshot.policy, pending.amount));
      await audit(client, { branchId: current.id, actorId: actor.id, action: 'DISCOUNT_APPROVAL_REASON', id: bill.id, requestId, reason: pending.reason });
    } else if (command.action === 'split') {
      assert(!bill.snapshot.pendingDiscount, 'CONFLICT', 'Cần xử lý giảm giá chờ duyệt', 409);

      if (command.mode === 'GUEST') {
        const counts = await client.query<{ party_size: number }>('SELECT party_size FROM service_sessions WHERE id=$1', [bill.session_id]);
        assert(command.entries.reduce((sum, entry) => sum + (entry.guests ?? 0), 0) === counts.rows[0].party_size,
          'INVALID_SPLIT', 'Tổng số khách của các nhóm phải bằng số khách tại bàn', 422);
      }

      const before = await client.query('SELECT part_number,amount,line_ids FROM bill_payment_parts WHERE bill_id=$1 ORDER BY part_number', [bill.id]);
      const after = allocateBill(bill.snapshot, command.mode, command.entries);
      await replaceParts(client, bill.id, after);
      await audit(client, { branchId: current.id, actorId: actor.id, action: 'BILLING_SPLIT_ALLOCATION', id: bill.id,
        requestId, reason: JSON.stringify({ mode: command.mode, before: before.rows, after }) });
    }

    return detail(client, await getBill(client, bill.id));
  }

  return {
    async workspace(actor, branchId) {
      permit(actor);
      assertBranchScope(actor, branchId);
      const current = await branch(pool, branchId);

      const sessions = await pool.query(
        `SELECT s.id,t.label,b.id AS "billId",b.status FROM service_sessions s JOIN restaurant_tables t ON t.id=s.table_id
         LEFT JOIN bills b ON b.session_id=s.id AND b.status <> 'VOIDED'
         WHERE s.branch_id=$1 AND s.status='ACTIVE' ORDER BY t.label`, [branchId]
      );

      const shifts = await pool.query('SELECT id,label FROM shifts WHERE branch_id=$1 ORDER BY starts_at DESC LIMIT 30', [branchId]);

      const recent = await pool.query(
        `SELECT b.id, b.status,t.label FROM bills b JOIN service_sessions s ON s.id=b.session_id JOIN restaurant_tables t ON t.id=s.table_id
         WHERE b.branch_id=$1 ORDER BY b.created_at DESC LIMIT 30`, [branchId]
      );

      return { day: current.day, sessions: sessions.rows, shifts: shifts.rows, recent: recent.rows, policy: await policy(pool, branchId) };
    },
    async bill(actor, id) {
      permit(actor);
      const bill = await getBill(pool, id);
      assertBranchScope(actor, bill.branch_id);

      return detail(pool, bill);
    },
    async receipt(actor, id) {
      permit(actor);
      const bill = await getBill(pool, id);
      assertBranchScope(actor, bill.branch_id);
      const rows = await pool.query('SELECT id, snapshot, issued_at AS "issuedAt" FROM bill_receipts WHERE bill_id=$1', [id]);
      assert(rows.rows[0], 'NOT_FOUND', 'Chưa có biên nhận', 404);

      return rows.rows[0];
    },
    async reconciliation(actor, branchId, day, shiftId) {
      permit(actor);
      assertBranchScope(actor, branchId);

      return report(pool, branchId, day, shiftId);
    },
    async execute(actor, target, command, key, requestId) {
      permit(actor, command);

      return transaction(async (client) => {
        const branchId = await targetBranch(client, target);
        assertBranchScope(actor, branchId);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['billing-key', actor.id, key])]);
        await lockBranch(client, branchId);
        const fingerprint = JSON.stringify([target, command]);

        const replay = await client.query<{ fingerprint: string; response: object }>(
          'SELECT fingerprint,response FROM billing_command_replays WHERE actor_id=$1 AND key=$2', [actor.id, key]
        );

        if (replay.rows[0]) {
          assert(replay.rows[0].fingerprint === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

          return replay.rows[0].response;
        }

        const current = await branch(client, branchId);

        if (command.action === 'close') await assertUnlocked(client, branchId, command.day, command.shiftId ?? null);
        else if (command.action !== 'policy') await assertUnlocked(client, branchId, current.day, current.shift_id);

        const result = await apply(client, current, actor, target, command, requestId);
        await audit(client, { branchId, actorId: actor.id, action: `BILLING_${command.action.toUpperCase()}`, id: target.id,
          requestId, reason: 'reason' in command ? command.reason : undefined });
        await client.query('INSERT INTO billing_command_replays(actor_id,key,fingerprint,response) VALUES ($1,$2,$3,$4)', [actor.id, key, fingerprint, result]);

        return result;
      });
    },
    async settle(event, requestId) {
      return transaction(async (client) => {
        const source = event.resource === 'payment' ? 'payments' : 'payment_refunds';

        const found = await client.query<{ id: string; branch_id: string; bill_id?: string; amount: string; status: string }>(
          `SELECT * FROM ${source} WHERE provider_ref=$1`, [event.reference]
        );

        const item = found.rows[0];
        assert(item, 'NOT_FOUND', 'Không tìm thấy giao dịch', 404);
        await lockBranch(client, item.branch_id);
        const fingerprint = JSON.stringify([event.resource, event.reference, event.amount, event.state]);

        const inserted = await client.query(
          'INSERT INTO billing_provider_events VALUES ($1,$2) ON CONFLICT DO NOTHING', [event.eventId, fingerprint]
        );

        if (!inserted.rowCount) {
          const replay = await client.query<{ fingerprint: string }>('SELECT fingerprint FROM billing_provider_events WHERE id=$1', [event.eventId]);
          assert(replay.rows[0].fingerprint === fingerprint, 'CONFLICT', 'Event đã dùng cho giao dịch khác', 409);

          return { accepted: true };
        }

        assert(event.amount === money(item.amount), 'CONFLICT', 'Số tiền gateway không khớp', 409);

        const changes = await client.query(
          `UPDATE ${source} SET status=$2${event.resource === 'payment' ? ', settled_at=now()' : ''} WHERE id=$1 AND status='PENDING'`,
          [item.id, event.state]
        );

        if (!changes.rowCount) {
          const latest = await client.query<{ status: string }>(`SELECT status FROM ${source} WHERE id=$1`, [item.id]);
          assert(latest.rows[0]?.status === event.state, 'CONFLICT', 'Trạng thái gateway mâu thuẫn lịch sử', 409);

          return { accepted: true };
        }

        if (item.bill_id && event.state === 'SUCCEEDED') await updatePaid(client, await getBill(client, item.bill_id));
        await audit(client, { branchId: item.branch_id, actorId: null, action: `GATEWAY_${event.resource}_${event.state}`, id: item.id, requestId });

        return { accepted: true };
      });
    }
  };
}
