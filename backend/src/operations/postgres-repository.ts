import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { AppError, assert, assertBranchScope, assertPermission, branchAccess } from '../platform/errors.js';
import type { Actor, RoleCode } from '../platform/types.js';
import type {
  CreateAssignmentInput, CreateCategoryInput, CreateIngredientInput, CreateMenuItemInput, CreateMenuVersionInput, CreateModifierGroupInput, CreateRecipeInput, CreateStationAssignmentInput,
  CreateShiftInput, CreateStaffInput, CreateSupplierInput, CreateTaskInput, Ingredient, MasterDataOverview,
  MenuCategory, MenuItem, MenuVersion, ModifierGroup, OperationalTask, OperationsRepository, RecipeLine,
  RecipeVersion, Shift, ShiftAssignment, StaffProfile, StaffWorkspace, Supplier, SetMenuItemAllergensInput, SetMenuItemAvailabilityInput, StationAssignment, UnitDefinition, Allergen, BohWorkspace, CreateDailyCountInput, CreatePurchaseOrderInput, CreateStockRequestInput, CreateWastageInput, DailyCount, GoodsReceipt, PurchaseOrder, StockRequest, WastageRecord, StockBalance, StockLedgerEntry, ConfirmGoodsReceiptInput, DashboardFilters, DashboardReport
} from './types.js';
import { buildDashboardReport } from './reporting.js';
import type { CreateStockAdjustmentInput, InventoryPeriod, InventoryRecordKind, StockAdjustment, StockAdjustmentCommand } from './types.js';

type Executor = Pick<pg.Pool, 'query'>;

type NumericRow = string | number;

type InventoryCommandInput = CreatePurchaseOrderInput | ConfirmGoodsReceiptInput | CreateStockRequestInput
  | CreateDailyCountInput | CreateWastageInput | CreateStockAdjustmentInput | { id: string; reason?: string } | string;

type AdjustmentSource = { id: string; location_id: string; ingredient_id: string; stock_unit: string; quantity: string; kind: 'BRANCH' | 'WAREHOUSE' };

type AdjustmentRow = {
  id: string; branch_id: string; source_event_id: string; kind: StockAdjustment['kind']; quantity_delta: string;
  unit: string; reason: string; evidence: string | null; review_reason: string | null; created_by: string;
  status: StockAdjustment['status']; posted_event_id: string | null;
};

type PeriodRow = { locked: boolean; reason: string; updated_at: string };

const inventoryRecords: Record<InventoryRecordKind, { table: string; type: string }> = {
  'daily-counts': { table: 'daily_counts', type: 'DAILY_COUNT' },
  wastage: { table: 'wastage_records', type: 'WASTAGE' }
};

type NotificationPayload = { label?: string; staffId?: string; priority?: string; status?: string; escalationLevel?: number };

export function createPostgresOperationsRepository(pool: pg.Pool): OperationsRepository {
  async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');

      if (error instanceof Error && 'constraint' in error
        && (error.constraint === 'idempotency_records_pkey' || error.constraint === 'inventory_ledger_idempotency_key_key')) {
        throw new AppError('CONFLICT', 'Idempotency key already used', 409);
      }

      throw error;
    } finally {
      client.release();
    }
  }

  async function audit(executor: Executor, actor: Actor, requestId: string, action: string, type: string, id: string, branchId?: string, reason?: string) {
    await executor.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)', [branchId ?? null, actor.id, action, type, id, requestId, reason ?? null]);
  }

  async function notification(executor: Executor, branchId: string, eventType: string, entityType: string, entityId: string, payload: NotificationPayload = {}) {
    await executor.query('INSERT INTO notification_events (id, branch_id, event_type, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, $5, $6)', [`notification_${randomUUID().slice(0, 8)}`, branchId, eventType, entityType, entityId, JSON.stringify(payload)]);
  }

  function restaurantId(actor: Actor): string {
    const id = actor.restaurantIds.find((value) => value !== '*');
    assert(id, 'OUT_OF_SCOPE', 'Restaurant scope is required', 403);

    return id;
  }

  function write(actor: Actor) { assertPermission(actor, 'master-data:write'); }

  async function branchRestaurant(executor: Executor, branchId: string) {
    const result = await executor.query<{ restaurant_id: string }>('SELECT restaurant_id FROM branches WHERE id = $1', [branchId]);
    assert(result.rows[0], 'NOT_FOUND', 'Branch not found', 404);

    return result.rows[0].restaurant_id;
  }

  function authorizeInventoryReview(actor: Actor, branchId: string, reopening = false) {
    const roles = branchAccess(actor, branchId).roles;
    assert(roles.includes('OWNER') || roles.includes('ADMIN') || (!reopening && roles.includes('MANAGER')),
      'FORBIDDEN', reopening ? 'Cần Owner hoặc Admin để mở lại kỳ' : 'Cần quyền duyệt kiểm kê và hao hụt', 403);
  }

  async function businessToday(executor: Executor, branchId: string) {
    const branch = await executor.query<{ day: string }>(
      "SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM branches WHERE id=$1 AND status='ACTIVE'", [branchId]
    );

    assert(branch.rows[0], 'NOT_FOUND', 'Không tìm thấy chi nhánh đang hoạt động', 404);

    return branch.rows[0].day;
  }

  async function inventoryDay(executor: Executor, branchId: string, day: string, exclusive = false) {
    if (exclusive) await executor.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['inventory-period', branchId, day])]);
    const result = await executor.query<PeriodRow>('SELECT locked,reason,updated_at FROM inventory_periods WHERE branch_id=$1 AND business_date=$2', [branchId, day]);
    const row = result.rows[0];

    return { branchId, businessDate: day, locked: row?.locked ?? false, reason: row?.reason, updatedAt: row?.updated_at };
  }

  async function requireOpenInventoryDay(executor: Executor, branchId: string, day: string) {
    const period = await inventoryDay(executor, branchId, day, true);
    assert(!period.locked, 'PERIOD_LOCKED', 'Kỳ kiểm kê đã khóa', 409);
  }

  async function inventoryRecordDay(executor: Executor, kind: InventoryRecordKind, id: string) {
    const result = await executor.query<{ branch_id: string; business_date: string }>(
      `SELECT branch_id,business_date::text FROM ${inventoryRecords[kind].table} WHERE id=$1`, [id]
    );

    assert(result.rows[0], 'NOT_FOUND', 'Không tìm thấy chứng từ', 404);

    return result.rows[0];
  }

  async function transferBranch(executor: Executor, fromLocationId: string, toLocationId: string) {
    const result = await executor.query<{ branch_id: string; restaurant_id: string }>(
      `SELECT destination.branch_id, branch.restaurant_id
       FROM stock_locations destination
       JOIN branches branch ON branch.id = destination.branch_id
       JOIN stock_locations source ON source.id = $1 AND source.restaurant_id = branch.restaurant_id
       WHERE destination.id = $2 AND destination.kind = 'BRANCH' AND source.kind = 'WAREHOUSE'
         AND destination.status = 'ACTIVE' AND source.status = 'ACTIVE'`, [fromLocationId, toLocationId]
    );

    assert(result.rows[0], 'OUT_OF_SCOPE', 'Transfer requires an active warehouse and branch of the same restaurant', 403);

    return result.rows[0];
  }

  async function replay<T>(executor: Executor, actor: Actor, key: string, command: string, input: InventoryCommandInput): Promise<T | undefined> {
    const fingerprint = JSON.stringify(input);
    await executor.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['inventory', actor.id, command, key])]);

    const result = await executor.query<{ response: T; actor_id: string; command: string; request_fingerprint: string | null }>(
      'SELECT actor_id, command, response, request_fingerprint FROM idempotency_records WHERE idempotency_key = $1', [key]
    );

    const saved = result.rows[0];

    if (!saved) return undefined;

    assert(saved.actor_id === actor.id && saved.command === command &&
      (saved.request_fingerprint === null || saved.request_fingerprint === fingerprint),
    'CONFLICT', 'Idempotency key already used', 409);

    return saved.response;
  }

  async function remember<T>(executor: Executor, actor: Actor, key: string, command: string, response: T, input: InventoryCommandInput) {
    await executor.query(
      'INSERT INTO idempotency_records (idempotency_key, actor_id, command, response, request_fingerprint) VALUES ($1, $2, $3, $4, $5)',
      [key, actor.id, command, JSON.stringify(response), JSON.stringify(input)]
    );
  }

  function requireDistinctIngredients(lines: Array<{ ingredientId: string }>) {
    assert(new Set(lines.map((line) => line.ingredientId)).size === lines.length,
      'VALIDATION_ERROR', 'Gộp số lượng của mỗi nguyên liệu thành một dòng', 422);
  }

  async function stockMeasure(executor: Executor, restaurant: string, ingredientId: string, sourceUnit: string, activeOnly = false) {
    const result = await executor.query<{ stock_unit: string; factor: string | null; standard_cost: string; purchase_to_stock: string }>(
      `SELECT stock_unit, inventory_stock_factor(id, $3) AS factor, standard_cost, purchase_to_stock
       FROM ingredients WHERE id = $1 AND restaurant_id = $2 AND (NOT $4::boolean OR status = 'ACTIVE')`, [ingredientId, restaurant, sourceUnit, activeOnly]
    );

    const measure = result.rows[0];
    assert(measure, 'NOT_FOUND', 'Ingredient not found', 404);
    assert(measure.factor, 'INVALID_UNIT', 'Đơn vị không quy đổi được về đơn vị tồn của nguyên liệu', 422);

    return { ...measure, factor: measure.factor };
  }

  async function stockQuantity(executor: Executor, value: number | string, factor: string): Promise<string> {
    const result = await executor.query<{ quantity: string }>('SELECT round($1::numeric * $2::numeric, 6) AS quantity', [value, factor]);
    const quantity = result.rows[0].quantity;
    assert(Number(quantity) < 1e12 && (Number(value) === 0 || Number(quantity) > 0),
      'VALIDATION_ERROR', 'Số lượng vượt độ chính xác cho phép', 422);

    return quantity;
  }

  async function moveStock(executor: Executor, input: {
    locationId: string; ingredientId: string; quantity: string; unit: string; actorId: string;
    event: 'GOODS_RECEIPT_CONFIRMED' | 'STOCK_SHIPPED' | 'STOCK_RECEIVED' | 'STOCK_ADJUSTMENT' | 'STOCK_REVERSAL';
    sourceId: string; key: string; correction?: { sourceEventId: string; direction: 'INCREASE' | 'DECREASE' };
  }) {
    const { locationId, ingredientId, quantity, unit, actorId, event, sourceId, key, correction } = input;
    const subtract = event === 'STOCK_SHIPPED' || correction?.direction === 'DECREASE';

    const balance = await executor.query(subtract
      ? `UPDATE stock_balances SET quantity = quantity - $3::numeric, updated_at = now()
         WHERE location_id = $1 AND ingredient_id = $2 AND unit = $4
           AND NOT reconciliation_required AND quantity >= $3::numeric`
      : `INSERT INTO stock_balances (location_id, ingredient_id, quantity, unit) VALUES ($1, $2, $3, $4)
         ON CONFLICT (location_id, ingredient_id) DO UPDATE
         SET quantity = stock_balances.quantity + EXCLUDED.quantity, updated_at = now()
         WHERE stock_balances.unit = EXCLUDED.unit AND NOT stock_balances.reconciliation_required
           AND stock_balances.quantity + EXCLUDED.quantity < 1000000000000`,
      [locationId, ingredientId, quantity, unit]
    );

    assert(balance.rowCount, 'STOCK_UNAVAILABLE', 'Thiếu tồn hoặc số dư cần đối soát đơn vị', 409);
    const eventId = `ledger_${randomUUID()}`;
    const sourceType = correction ? 'STOCK_ADJUSTMENT' : event === 'GOODS_RECEIPT_CONFIRMED' ? 'GOODS_RECEIPT' : 'STOCK_REQUEST';
    await executor.query(
      `INSERT INTO inventory_ledger
       (id, location_id, ingredient_id, quantity_delta, unit, event_type, source_type, source_id, idempotency_key, actor_id, source_event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [eventId, locationId, ingredientId, subtract ? '-' + quantity : quantity, unit, event,
        sourceType, sourceId, `${key}:${ingredientId}`, actorId, correction?.sourceEventId ?? null]
    );

    return eventId;
  }

  function authorizeCorrection(actor: Actor, branch: string, kind: AdjustmentSource['kind'], reviewing = false) {
    const roles = branchAccess(actor, branch).roles;
    const localRole = kind === 'BRANCH' ? 'MANAGER' : 'WAREHOUSE';
    assert(roles.includes('OWNER') || roles.includes('ADMIN') ||
      ((!reviewing || kind === 'BRANCH') && roles.includes(localRole)),
    'FORBIDDEN', 'Cần quyền điều chỉnh tồn tại vị trí này', 403);
  }

  async function adjustmentSource(client: pg.PoolClient, branch: string, id: string, posting = false) {
    const found = await client.query<AdjustmentSource>(
      `SELECT l.id, l.location_id, l.ingredient_id, i.stock_unit, sl.kind,
              round(l.quantity_delta * inventory_stock_factor(i.id,l.unit),6)::text AS quantity
       FROM inventory_ledger l JOIN stock_locations sl ON sl.id=l.location_id
       JOIN branches b ON b.id=$1 AND b.restaurant_id=sl.restaurant_id AND b.status='ACTIVE'
       JOIN ingredients i ON i.id=l.ingredient_id AND i.restaurant_id=b.restaurant_id
       WHERE l.id=$2 AND sl.status='ACTIVE' AND (sl.kind='WAREHOUSE' OR sl.branch_id=b.id)
         AND l.event_type <> 'STOCK_REVERSAL' ${posting ? 'FOR UPDATE OF l' : ''}`, [branch, id]
    );

    const source = found.rows[0];
    assert(source, 'NOT_FOUND', 'Không tìm thấy bút toán nguồn trong phạm vi kho', 404);
    assert(source.quantity && Number(source.quantity) !== 0 && Math.abs(Number(source.quantity)) < 1e12,
      'CONFLICT', 'Bút toán nguồn cần đối soát đơn vị', 409);

    return source;
  }

  function mapAdjustment(row: AdjustmentRow, source: Pick<AdjustmentSource, 'location_id' | 'ingredient_id'>): StockAdjustment {
    return {
      id: row.id, branchId: row.branch_id, sourceEventId: row.source_event_id, locationId: source.location_id,
      ingredientId: source.ingredient_id, kind: row.kind, quantityDelta: Number(row.quantity_delta), unit: row.unit,
      reason: row.reason, evidence: row.evidence ?? undefined, reviewReason: row.review_reason ?? undefined,
      createdBy: row.created_by, status: row.status, postedEventId: row.posted_event_id ?? undefined
    };
  }

  function mapStaff(row: { id: string; branch_id: string; display_name: string; email: string; status: StaffProfile['status']; station_codes: string[]; role_codes: RoleCode[] }): StaffProfile {
    return { id: row.id, branchId: row.branch_id, displayName: row.display_name, email: row.email, status: row.status, stationCodes: row.station_codes ?? [], roleCodes: row.role_codes ?? [] };
  }

  function mapTask(row: { id: string; branch_id: string; title: string; source_type: OperationalTask['sourceType']; source_id?: string; priority: OperationalTask['priority']; required_role?: RoleCode; station_code?: string; owner_id?: string; due_at?: string; status: OperationalTask['status']; resolution_note?: string; escalation_level: number; created_at: string; updated_at: string }): OperationalTask {
    return { id: row.id, branchId: row.branch_id, title: row.title, sourceType: row.source_type, sourceId: row.source_id ?? undefined, priority: row.priority, requiredRole: row.required_role ?? undefined, stationCode: row.station_code ?? undefined, ownerId: row.owner_id ?? undefined, dueAt: row.due_at ?? undefined, status: row.status, resolutionNote: row.resolution_note ?? undefined, escalationLevel: row.escalation_level, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  function mapIngredient(row: { id: string; name: string; purchase_unit: string; stock_unit: string; purchase_to_stock: NumericRow; standard_cost: NumericRow; status: Ingredient['status'] }): Ingredient {
    return { id: row.id, name: row.name, purchaseUnit: row.purchase_unit, stockUnit: row.stock_unit, purchaseToStock: Number(row.purchase_to_stock), standardCost: Number(row.standard_cost), status: row.status };
  }

  function mapMenuItem(row: { id: string; category_id: string; name: string; description: string; price: NumericRow; currency: string; status: MenuItem['status']; allergen_codes: string[]; station_code: MenuItem['stationCode']; published_version_id?: string }): MenuItem {
    return { id: row.id, categoryId: row.category_id, name: row.name, description: row.description, price: Number(row.price), currency: row.currency, status: row.status, allergenCodes: row.allergen_codes ?? [], stationCode: row.station_code, publishedVersionId: row.published_version_id ?? undefined };
  }

  async function getStaffById(executor: Executor, id: string) {
    const result = await executor.query<{ id: string; branch_id: string; display_name: string; email: string; status: StaffProfile['status']; station_codes: string[]; role_codes: RoleCode[] }>(`SELECT s.id, s.branch_id, s.display_name, s.email, s.status, s.station_codes, COALESCE(array_agg(sr.role_code) FILTER (WHERE sr.role_code IS NOT NULL), ARRAY[]::text[]) AS role_codes FROM staff_profiles s LEFT JOIN staff_roles sr ON sr.staff_id = s.id WHERE s.id = $1 GROUP BY s.id`, [id]);
    assert(result.rowCount, 'NOT_FOUND', 'Staff profile not found', 404);

    return mapStaff(result.rows[0]);
  }

  async function lockShiftSchedule(executor: Executor, branchId: string) {
    await executor.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['shift-schedule:' + branchId]);
  }

  async function getShift(executor: Executor, id: string) {
    const result = await executor.query<{ id: string; branch_id: string; label: string; starts_at: string; ends_at: string; status: Shift['status'] }>('SELECT id, branch_id, label, starts_at, ends_at, status FROM shifts WHERE id = $1', [id]);
    assert(result.rowCount, 'NOT_FOUND', 'Shift not found', 404);

    return result.rows[0];
  }

  async function getTask(executor: Executor, id: string) {
    const result = await executor.query<Parameters<typeof mapTask>[0]>('SELECT id, branch_id, title, source_type, source_id, priority, required_role, station_code, owner_id, due_at, status, resolution_note, escalation_level, created_at, updated_at FROM operational_tasks WHERE id = $1', [id]);
    assert(result.rowCount, 'NOT_FOUND', 'Operational task not found', 404);

    return result.rows[0];
  }

  return {
    async getStaffWorkspace(actor, branchId): Promise<StaffWorkspace> {
      assertBranchScope(actor, branchId);

      const [staffResult, stationResult, shiftResult, assignmentResult, taskResult] = await Promise.all([
        pool.query<{ id: string; branch_id: string; display_name: string; email: string; status: StaffProfile['status']; station_codes: string[]; role_codes: RoleCode[] }>(`SELECT s.id, s.branch_id, s.display_name, s.email, s.status, s.station_codes, COALESCE(array_agg(sr.role_code) FILTER (WHERE sr.role_code IS NOT NULL), ARRAY[]::text[]) AS role_codes FROM staff_profiles s LEFT JOIN staff_roles sr ON sr.staff_id = s.id WHERE s.branch_id = $1 GROUP BY s.id ORDER BY s.display_name`, [branchId]),
        pool.query<{ id: string; branch_id: string; staff_id: string; role_code: RoleCode; station_code: string; status: StationAssignment['status']; effective_from: string; effective_to?: string }>('SELECT id, branch_id, staff_id, role_code, station_code, status, effective_from, effective_to FROM station_assignments WHERE branch_id = $1 ORDER BY effective_from DESC', [branchId]),
        pool.query<{ id: string; branch_id: string; label: string; starts_at: string; ends_at: string; status: Shift['status'] }>('SELECT id, branch_id, label, starts_at, ends_at, status FROM shifts WHERE branch_id = $1 ORDER BY starts_at DESC', [branchId]),
        pool.query<{ id: string; shift_id: string; staff_id: string; role_code: RoleCode; station_code?: string; status: ShiftAssignment['status'] }>('SELECT id, shift_id, staff_id, role_code, station_code, status FROM shift_assignments WHERE shift_id IN (SELECT id FROM shifts WHERE branch_id = $1)', [branchId]),
        pool.query<Parameters<typeof mapTask>[0]>('SELECT id, branch_id, title, source_type, source_id, priority, required_role, station_code, owner_id, due_at, status, resolution_note, escalation_level, created_at, updated_at FROM operational_tasks WHERE branch_id = $1 ORDER BY CASE priority WHEN \'URGENT\' THEN 1 WHEN \'HIGH\' THEN 2 WHEN \'NORMAL\' THEN 3 ELSE 4 END, due_at NULLS LAST', [branchId])
      ]);

      const assignmentsByShift = new Map<string, ShiftAssignment[]>();
      assignmentResult.rows.forEach((row) => { const list = assignmentsByShift.get(row.shift_id) ?? []; list.push({ id: row.id, shiftId: row.shift_id, staffId: row.staff_id, roleCode: row.role_code, stationCode: row.station_code ?? undefined, status: row.status }); assignmentsByShift.set(row.shift_id, list); });

      return { staff: staffResult.rows.map(mapStaff), stationAssignments: stationResult.rows.map((row): StationAssignment => ({ id: row.id, branchId: row.branch_id, staffId: row.staff_id, roleCode: row.role_code, stationCode: row.station_code, status: row.status, effectiveFrom: row.effective_from, effectiveTo: row.effective_to ?? undefined })), shifts: shiftResult.rows.map((row) => ({ id: row.id, branchId: row.branch_id, label: row.label, startsAt: row.starts_at, endsAt: row.ends_at, status: row.status, assignments: assignmentsByShift.get(row.id) ?? [] })), tasks: taskResult.rows.map(mapTask) };
    },
    async createStaff(actor, input: CreateStaffInput, requestId) {
      assertPermission(actor, 'staff:write', input.branchId); assert(input.displayName.trim().length >= 2, 'VALIDATION_ERROR', 'Staff display name is required'); assert(input.roleCodes.length > 0, 'VALIDATION_ERROR', 'At least one role is required');

      return transaction(async (client) => {
        const id = `staff_${randomUUID().slice(0, 8)}`;
        const result = await client.query<{ id: string; branch_id: string; display_name: string; email: string; status: StaffProfile['status']; station_codes: string[]; role_codes: RoleCode[] }>('INSERT INTO staff_profiles (id, branch_id, display_name, email, station_codes) VALUES ($1, $2, $3, $4, $5) RETURNING id, branch_id, display_name, email, status, station_codes, ARRAY[]::text[] AS role_codes', [id, input.branchId, input.displayName.trim(), input.email.trim().toLowerCase(), JSON.stringify(input.stationCodes ?? [])]);

        for (const role of input.roleCodes) await client.query('INSERT INTO staff_roles (staff_id, role_code) VALUES ($1, $2)', [id, role]);

        for (const assignment of input.stationAssignments ?? (input.stationCodes ?? []).map((stationCode) => ({ roleCode: input.roleCodes[0], stationCode }))) {
          assert(input.roleCodes.includes(assignment.roleCode), 'VALIDATION_ERROR', 'Station role must belong to staff');
          await client.query('INSERT INTO station_assignments (id, branch_id, staff_id, role_code, station_code) VALUES ($1, $2, $3, $4, $5)', [`station_assign_${randomUUID().slice(0, 8)}`, input.branchId, id, assignment.roleCode, assignment.stationCode.trim()]);
        }

        await audit(client, actor, requestId, 'STAFF_CREATED', 'STAFF', id, input.branchId);

        return mapStaff({ ...result.rows[0], role_codes: input.roleCodes });
      });
    },
    async createShift(actor, input: CreateShiftInput, requestId) {
      assertPermission(actor, 'shift:write', input.branchId); assert(new Date(input.startsAt).getTime() < new Date(input.endsAt).getTime(), 'VALIDATION_ERROR', 'Shift must end after it starts');

      return transaction(async (client) => {
        await lockShiftSchedule(client, input.branchId);
        const overlap = await client.query('SELECT 1 FROM shifts WHERE branch_id = $1 AND status <> \'CANCELLED\' AND starts_at < $3 AND ends_at > $2 LIMIT 1', [input.branchId, input.startsAt, input.endsAt]);
        assert(!overlap.rowCount, 'CONFLICT', 'Shift overlaps an existing shift', 409);
        const id = `shift_${randomUUID().slice(0, 8)}`;
        const result = await client.query<{ id: string; branch_id: string; label: string; starts_at: string; ends_at: string; status: Shift['status'] }>('INSERT INTO shifts (id, branch_id, label, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5) RETURNING id, branch_id, label, starts_at, ends_at, status', [id, input.branchId, input.label.trim(), input.startsAt, input.endsAt]);
        await audit(client, actor, requestId, 'SHIFT_CREATED', 'SHIFT', id, input.branchId);
        await notification(client, input.branchId, 'SHIFT_CREATED', 'SHIFT', id, { label: input.label.trim() });
        const row = result.rows[0];

 return { id: row.id, branchId: row.branch_id, label: row.label, startsAt: row.starts_at, endsAt: row.ends_at, status: row.status, assignments: [] };
      });
    },
    async openShift(actor, shiftId, requestId) {
      return transaction(async (client) => {
        const shift = await getShift(client, shiftId);
        assertPermission(actor, 'shift:write', shift.branch_id);
        await lockShiftSchedule(client, shift.branch_id);

        const opened = await client.query(
          `UPDATE shifts SET status = 'OPEN'
           WHERE id = $1 AND status = 'PLANNED' AND starts_at <= now() AND ends_at > now()
             AND NOT EXISTS (
               SELECT 1 FROM shifts existing
               WHERE existing.branch_id = $2 AND existing.id <> $1 AND existing.status = 'OPEN'
                 AND existing.starts_at <= now() AND existing.ends_at > now()
             ) RETURNING id`,
          [shiftId, shift.branch_id]
        );

        if (opened.rowCount) {
          await audit(client, actor, requestId, 'SHIFT_OPENED', 'SHIFT', shiftId, shift.branch_id);
        } else {
          const current = await getShift(client, shiftId);
          assert(current.status === 'OPEN', 'CONFLICT', 'Chỉ mở được ca đã lên lịch trong khung giờ hiện tại và khi không có ca trùng', 409);
        }

        return { id: shiftId, status: 'OPEN' };
      });
    },
    async assignShift(actor, shiftId, input: CreateAssignmentInput, requestId) {


      return transaction(async (client) => {
        const shift = await getShift(client, shiftId); assertPermission(actor, 'shift:write', shift.branch_id); const staff = await getStaffById(client, input.staffId); assert(staff.branchId === shift.branch_id, 'OUT_OF_SCOPE', 'Staff belongs to another branch', 403); assert(staff.roleCodes.includes(input.roleCode), 'VALIDATION_ERROR', 'Staff does not hold the selected role');

 if (input.stationCode) assert(staff.stationCodes.includes(input.stationCode), 'VALIDATION_ERROR', 'Staff is not assigned to this station');
        const id = `assignment_${randomUUID().slice(0, 8)}`; const result = await client.query<{ id: string; shift_id: string; staff_id: string; role_code: RoleCode; station_code?: string; status: ShiftAssignment['status'] }>('INSERT INTO shift_assignments (id, shift_id, staff_id, role_code, station_code) VALUES ($1, $2, $3, $4, $5) RETURNING id, shift_id, staff_id, role_code, station_code, status', [id, shiftId, input.staffId, input.roleCode, input.stationCode ?? null]); await audit(client, actor, requestId, 'SHIFT_ASSIGNED', 'SHIFT_ASSIGNMENT', id, shift.branch_id); await notification(client, shift.branch_id, 'SHIFT_ASSIGNED', 'SHIFT_ASSIGNMENT', id, { staffId: input.staffId }); const row = result.rows[0];

 return { id: row.id, shiftId: row.shift_id, staffId: row.staff_id, roleCode: row.role_code, stationCode: row.station_code ?? undefined, status: row.status };
      });
    },
    async createStationAssignment(actor, staffId, input: CreateStationAssignmentInput, requestId) {
      assertPermission(actor, 'shift:write', input.branchId);

      return transaction(async (client) => {
        const staff = await getStaffById(client, staffId);
        assert(staff.branchId === input.branchId, 'OUT_OF_SCOPE', 'Staff belongs to another branch', 403);
        assert(staff.status === 'ACTIVE', 'CONFLICT', 'Inactive staff cannot be assigned', 409);
        assert(staff.roleCodes.includes(input.roleCode), 'VALIDATION_ERROR', 'Staff does not hold the selected role');
        assert(input.stationCode.trim().length > 0, 'VALIDATION_ERROR', 'Station is required');
        const duplicate = await client.query('SELECT 1 FROM station_assignments WHERE staff_id = $1 AND station_code = $2 AND status = \'ACTIVE\' AND effective_to IS NULL', [staffId, input.stationCode.trim()]);
        assert(!duplicate.rowCount, 'CONFLICT', 'Staff already has this active station assignment', 409);
        const id = `station_assign_${randomUUID().slice(0, 8)}`;
        const result = await client.query<{ id: string; branch_id: string; staff_id: string; role_code: RoleCode; station_code: string; status: StationAssignment['status']; effective_from: string; effective_to?: string }>('INSERT INTO station_assignments (id, branch_id, staff_id, role_code, station_code, effective_from) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, branch_id, staff_id, role_code, station_code, status, effective_from, effective_to', [id, input.branchId, staffId, input.roleCode, input.stationCode.trim(), input.effectiveFrom ?? new Date().toISOString()]);
        await client.query('UPDATE staff_profiles SET station_codes = (SELECT to_jsonb(ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(station_codes || $2::jsonb) AS value))) WHERE id = $1', [staffId, JSON.stringify([input.stationCode.trim()])]);
        await audit(client, actor, requestId, 'STATION_ASSIGNED', 'STATION_ASSIGNMENT', id, input.branchId);
        await notification(client, input.branchId, 'STATION_ASSIGNED', 'STATION_ASSIGNMENT', id, { staffId, status: 'ACTIVE' });
        const row = result.rows[0];

        return { id: row.id, branchId: row.branch_id, staffId: row.staff_id, roleCode: row.role_code, stationCode: row.station_code, status: row.status, effectiveFrom: row.effective_from, effectiveTo: row.effective_to ?? undefined };
      });
    },
    async createTask(actor, input: CreateTaskInput, requestId) {
      assertPermission(actor, 'task:write', input.branchId);

 if (input.ownerId) { const owner = await getStaffById(pool, input.ownerId); assert(owner.branchId === input.branchId, 'OUT_OF_SCOPE', 'Task owner belongs to another branch', 403); }

      return transaction(async (client) => { const id = `task_${randomUUID().slice(0, 8)}`; const result = await client.query<Parameters<typeof mapTask>[0]>('INSERT INTO operational_tasks (id, branch_id, title, source_type, source_id, priority, required_role, station_code, owner_id, due_at, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, branch_id, title, source_type, source_id, priority, required_role, station_code, owner_id, due_at, status, resolution_note, escalation_level, created_at, updated_at', [id, input.branchId, input.title.trim(), input.sourceType, input.sourceId ?? null, input.priority ?? 'NORMAL', input.requiredRole ?? null, input.stationCode ?? null, input.ownerId ?? null, input.dueAt ?? null, input.ownerId ? 'CLAIMED' : 'OPEN']); await audit(client, actor, requestId, 'TASK_CREATED', 'OPERATIONAL_TASK', id, input.branchId);

 await notification(client, input.branchId, 'TASK_CREATED', 'OPERATIONAL_TASK', id, { priority: input.priority ?? 'NORMAL' });

 return mapTask(result.rows[0]); });
    },
    async commandTask(actor, taskId, command, input, requestId) {


      return transaction(async (client) => {
        const row = await getTask(client, taskId); assertPermission(actor, 'task:write', row.branch_id);

 if (command === 'claim') { assert(row.status === 'OPEN' || row.status === 'ESCALATED', 'CONFLICT', 'Only open or escalated tasks can be claimed', 409); row.owner_id = actor.id; row.status = 'CLAIMED'; }

 if (command === 'route') { assert(row.status !== 'RESOLVED' && row.status !== 'CANCELLED', 'CONFLICT', 'Resolved task cannot be routed', 409); row.status = 'IN_PROGRESS'; }

 if (command === 'resolve') { assert(row.status !== 'RESOLVED' && row.status !== 'CANCELLED', 'CONFLICT', 'Task is already closed', 409); const note = input.note?.trim(); assert(note, 'VALIDATION_ERROR', 'Resolution note is required'); row.status = 'RESOLVED'; row.resolution_note = note; }

 if (command === 'handover') {
   assert(row.status !== 'RESOLVED' && row.status !== 'CANCELLED', 'CONFLICT', 'Closed task cannot be handed over', 409);
   const note = input.note?.trim(); assert(note, 'VALIDATION_ERROR', 'Handover reason is required'); assert(input.ownerId, 'VALIDATION_ERROR', 'Handover owner is required');
   const owner = await getStaffById(client, input.ownerId); assert(owner.branchId === row.branch_id && owner.status === 'ACTIVE', 'CONFLICT', 'Handover owner is not active in this branch', 409);

   if (row.required_role) assert(owner.roleCodes.includes(row.required_role), 'VALIDATION_ERROR', 'Handover owner does not hold the required role');

   if (input.stationCode) { const station = await client.query('SELECT 1 FROM station_assignments WHERE staff_id = $1 AND station_code = $2 AND status = \'ACTIVE\' AND effective_to IS NULL', [owner.id, input.stationCode]); assert(station.rowCount, 'VALIDATION_ERROR', 'Handover owner is not assigned to this station'); }

   row.owner_id = owner.id; row.station_code = input.stationCode ?? row.station_code; row.status = 'IN_PROGRESS'; row.resolution_note = note;
 }

 if (command === 'escalate') { assert(row.status !== 'RESOLVED' && row.status !== 'CANCELLED', 'CONFLICT', 'Closed task cannot be escalated', 409); row.status = 'ESCALATED'; row.escalation_level += 1; }

 await client.query('UPDATE operational_tasks SET owner_id = $2, station_code = $3, status = $4, resolution_note = $5, escalation_level = $6, updated_at = now() WHERE id = $1', [taskId, row.owner_id ?? null, row.station_code ?? null, row.status, row.resolution_note ?? null, row.escalation_level]); await audit(client, actor, requestId, `TASK_${command.toUpperCase()}`, 'OPERATIONAL_TASK', taskId, row.branch_id); await notification(client, row.branch_id, `TASK_${command.toUpperCase()}`, 'OPERATIONAL_TASK', taskId, { status: row.status, staffId: row.owner_id, escalationLevel: row.escalation_level }); const updated = await getTask(client, taskId);

 return mapTask(updated);
      });
    },
    async getMasterData(actor, branchId): Promise<MasterDataOverview> {
      assertBranchScope(actor, branchId); const rid = await branchRestaurant(pool, branchId);

 const [ingredients, suppliers, categories, items, versions, modifiers, options, recipes, lines, units, allergens] = await Promise.all([
        pool.query('SELECT id, name, purchase_unit, stock_unit, purchase_to_stock, standard_cost, status FROM ingredients WHERE restaurant_id = $1 ORDER BY name', [rid]), pool.query('SELECT id, code, name, status FROM suppliers WHERE restaurant_id = $1 ORDER BY name', [rid]), pool.query('SELECT id, name, sort_order, status FROM menu_categories WHERE restaurant_id = $1 ORDER BY sort_order, name', [rid]), pool.query('SELECT id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id FROM menu_items WHERE restaurant_id = $1 ORDER BY name', [rid]), pool.query('SELECT id, menu_item_id, version, price, effective_from, status FROM menu_versions WHERE menu_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1) ORDER BY version DESC', [rid]), pool.query('SELECT id, menu_item_id, name, required FROM modifier_groups WHERE menu_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1)', [rid]), pool.query('SELECT id, modifier_group_id, label, price_delta FROM modifier_options WHERE modifier_group_id IN (SELECT id FROM modifier_groups WHERE menu_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1))', [rid]), pool.query('SELECT id, menu_item_id, version, status, station_code, published_at FROM recipe_versions WHERE menu_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1) ORDER BY version DESC', [rid]), pool.query('SELECT rl.recipe_version_id, rl.ingredient_id, rl.quantity, rl.unit, rl.canonical_quantity FROM recipe_lines rl JOIN recipe_versions rv ON rv.id = rl.recipe_version_id JOIN menu_items mi ON mi.id = rv.menu_item_id WHERE mi.restaurant_id = $1', [rid]), pool.query('SELECT code, dimension, to_base, status FROM unit_catalog WHERE status = \'ACTIVE\' ORDER BY code'), pool.query('SELECT code, label, status FROM allergens WHERE status = \'ACTIVE\' ORDER BY code')
      ]);

      // SAFETY: These read-only rows select the exact columns declared in the projection immediately above.
      // SAFETY: The options query selects the exact fields used by this projection.
      const optionRows = options.rows as { id: string; modifier_group_id: string; label: string; price_delta: NumericRow }[];
      // SAFETY: The modifier group query selects the exact fields used by this projection.
      const groupRows = modifiers.rows as { id: string; menu_item_id: string; name: string; required: boolean }[];
      const groups: ModifierGroup[] = groupRows.map((group) => ({ id: group.id, menuItemId: group.menu_item_id, name: group.name, required: group.required, options: optionRows.filter((option) => option.modifier_group_id === group.id).map((option) => ({ id: option.id, label: option.label, priceDelta: Number(option.price_delta) })) }));
      // SAFETY: The recipe line query selects the exact fields used by this projection.
      const lineRows = lines.rows as { recipe_version_id: string; ingredient_id: string; quantity: NumericRow; unit: string; canonical_quantity?: NumericRow }[];
      // SAFETY: The recipe version query selects the exact fields used by this projection.
      const recipeRows = recipes.rows as { id: string; menu_item_id: string; version: number; status: RecipeVersion['status']; station_code: RecipeVersion['stationCode']; published_at?: string }[];

      // SAFETY: The repository maps the selected database projection into the public API DTO without accepting client-provided fields.
      return { ingredients: ingredients.rows.map((row) => mapIngredient(row as Parameters<typeof mapIngredient>[0])), suppliers: suppliers.rows as Supplier[], categories: categories.rows.map((row) => ({ id: row.id, name: row.name, sortOrder: row.sort_order, status: row.status })), menuItems: items.rows.map((row) => mapMenuItem(row as Parameters<typeof mapMenuItem>[0])), menuVersions: versions.rows.map((row) => ({ id: row.id, menuItemId: row.menu_item_id, version: row.version, price: Number(row.price), effectiveFrom: row.effective_from, status: row.status } as MenuVersion)), modifierGroups: groups, recipes: recipeRows.map((row) => ({ id: row.id, menuItemId: row.menu_item_id, version: row.version, status: row.status, stationCode: row.station_code, publishedAt: row.published_at ?? undefined, lines: lineRows.filter((line) => line.recipe_version_id === row.id).map((line): RecipeLine => ({ ingredientId: line.ingredient_id, quantity: Number(line.quantity), unit: line.unit, canonicalQuantity: line.canonical_quantity === null || line.canonical_quantity === undefined ? undefined : Number(line.canonical_quantity) })) })), units: units.rows.map((row): UnitDefinition => ({ code: row.code, dimension: row.dimension, toBase: Number(row.to_base), status: row.status })), allergens: allergens.rows.map((row): Allergen => ({ code: row.code, label: row.label, status: row.status })) };
    },
    async createIngredient(actor, input: CreateIngredientInput, requestId) { write(actor); const rid = restaurantId(actor); assert(input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Ingredient name is required'); assert(input.purchaseToStock > 0, 'VALIDATION_ERROR', 'Unit conversion must be greater than zero'); assert(input.standardCost >= 0, 'VALIDATION_ERROR', 'Standard cost cannot be negative');

 return transaction(async (client) => { const unitResult = await client.query<{ code: string; dimension: string }>('SELECT code, dimension FROM unit_catalog WHERE code = ANY($1::text[]) AND status = \'ACTIVE\'', [[input.purchaseUnit, input.stockUnit]]); assert(unitResult.rowCount === 2 && unitResult.rows[0].dimension === unitResult.rows[1].dimension, 'VALIDATION_ERROR', 'Purchase and stock units must be known and share a dimension'); const id = `ingredient_${randomUUID().slice(0, 8)}`; const result = await client.query('INSERT INTO ingredients (id, restaurant_id, name, purchase_unit, stock_unit, purchase_to_stock, standard_cost) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, name, purchase_unit, stock_unit, purchase_to_stock, standard_cost, status', [id, rid, input.name.trim(), input.purchaseUnit, input.stockUnit, input.purchaseToStock, input.standardCost]); await audit(client, actor, requestId, 'INGREDIENT_CREATED', 'INGREDIENT', id);

 return mapIngredient(result.rows[0]); }); },
    async createSupplier(actor, input: CreateSupplierInput, requestId) { write(actor); const rid = restaurantId(actor); const code = input.code.trim().toUpperCase(); assert(code.length >= 2 && input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Supplier code and name are required');

 return transaction(async (client) => { const id = `supplier_${randomUUID().slice(0, 8)}`; const result = await client.query('INSERT INTO suppliers (id, restaurant_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id, code, name, status', [id, rid, code, input.name.trim()]); await audit(client, actor, requestId, 'SUPPLIER_CREATED', 'SUPPLIER', id);

 // SAFETY: INSERT ... RETURNING selects the complete Supplier DTO fields.
 return result.rows[0] as Supplier; }); },
    async createCategory(actor, input: CreateCategoryInput, requestId) { write(actor); const rid = restaurantId(actor); assert(input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Category name is required');

 return transaction(async (client) => { const id = `category_${randomUUID().slice(0, 8)}`; const result = await client.query('INSERT INTO menu_categories (id, restaurant_id, name, sort_order) VALUES ($1, $2, $3, $4) RETURNING id, name, sort_order, status', [id, rid, input.name.trim(), input.sortOrder ?? 1]); await audit(client, actor, requestId, 'MENU_CATEGORY_CREATED', 'MENU_CATEGORY', id);

 // SAFETY: INSERT ... RETURNING selects the complete MenuCategory DTO fields.
 return { id: result.rows[0].id, name: result.rows[0].name, sortOrder: result.rows[0].sort_order, status: result.rows[0].status } as MenuCategory; }); },
    async createMenuItem(actor, input: CreateMenuItemInput, requestId) { write(actor); const rid = restaurantId(actor); assert(input.name.trim().length >= 2 && input.price >= 0, 'VALIDATION_ERROR', 'Menu name and non-negative price are required');

 return transaction(async (client) => { const category = await client.query('SELECT id FROM menu_categories WHERE id = $1 AND restaurant_id = $2 AND status = \'ACTIVE\'', [input.categoryId, rid]); assert(category.rowCount, 'NOT_FOUND', 'Menu category not found', 404); const allergenCodes = input.allergenCodes ?? []; const knownAllergens = await client.query('SELECT code FROM allergens WHERE code = ANY($1::text[]) AND status = \'ACTIVE\'', [allergenCodes]); assert(knownAllergens.rowCount === allergenCodes.length, 'VALIDATION_ERROR', 'Menu item contains an unknown allergen'); const id = `item_${randomUUID().slice(0, 8)}`; const result = await client.query('INSERT INTO menu_items (id, restaurant_id, category_id, name, description, price, currency, allergen_codes, station_code) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id', [id, rid, input.categoryId, input.name.trim(), input.description?.trim() ?? '', input.price, input.currency ?? 'VND', JSON.stringify(allergenCodes), input.stationCode]); await client.query('INSERT INTO menu_item_allergens (menu_item_id, allergen_code) SELECT $1, code FROM allergens WHERE code = ANY($2::text[])', [id, allergenCodes]); await audit(client, actor, requestId, 'MENU_ITEM_CREATED', 'MENU_ITEM', id);

 return mapMenuItem(result.rows[0]); }); },
    async publishMenuItem(actor, menuItemId, requestId) { write(actor); const rid = restaurantId(actor);

 return transaction(async (client) => { const itemResult = await client.query('SELECT id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id FROM menu_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE', [menuItemId, rid]); assert(itemResult.rowCount, 'NOT_FOUND', 'Menu item not found', 404); const draft = await client.query<{ id: string; price: NumericRow }>('SELECT id, price FROM menu_versions WHERE menu_item_id = $1 AND status = \'DRAFT\' ORDER BY version DESC LIMIT 1 FOR UPDATE', [menuItemId]); const latest = await client.query<{ version: number }>('SELECT COALESCE(MAX(version), 0)::int AS version FROM menu_versions WHERE menu_item_id = $1', [menuItemId]); const versionId = draft.rowCount ? draft.rows[0].id : `menu_version_${randomUUID().slice(0, 8)}`;

 if (draft.rowCount) await client.query('UPDATE menu_versions SET status = \'PUBLISHED\' WHERE id = $1', [versionId]); else await client.query('INSERT INTO menu_versions (id, menu_item_id, version, price, effective_from, status) VALUES ($1, $2, $3, $4, now(), \'PUBLISHED\')', [versionId, menuItemId, latest.rows[0].version + 1, itemResult.rows[0].price]); const versionPrice = draft.rowCount ? draft.rows[0].price : itemResult.rows[0].price; await client.query('UPDATE menu_versions SET status = \'RETIRED\' WHERE menu_item_id = $1 AND id <> $2 AND status = \'PUBLISHED\'', [menuItemId, versionId]); const result = await client.query('UPDATE menu_items SET price = $3, status = \'PUBLISHED\', published_version_id = $2, updated_at = now() WHERE id = $1 RETURNING id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id', [menuItemId, versionId, versionPrice]); await audit(client, actor, requestId, 'MENU_ITEM_PUBLISHED', 'MENU_ITEM', menuItemId);

 return mapMenuItem(result.rows[0]); }); },
    async createMenuVersion(actor, input: CreateMenuVersionInput, requestId) { write(actor); const rid = restaurantId(actor); assert(input.price >= 0, 'VALIDATION_ERROR', 'Menu price cannot be negative'); assert(Number.isFinite(new Date(input.effectiveFrom).getTime()), 'VALIDATION_ERROR', 'Effective time is invalid');

 return transaction(async (client) => { const item = await client.query('SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2', [input.menuItemId, rid]); assert(item.rowCount, 'NOT_FOUND', 'Menu item not found', 404); const latest = await client.query<{ version: number }>('SELECT COALESCE(MAX(version), 0)::int AS version FROM menu_versions WHERE menu_item_id = $1', [input.menuItemId]); const id = `menu_version_${randomUUID().slice(0, 8)}`; const result = await client.query('INSERT INTO menu_versions (id, menu_item_id, version, price, effective_from, status) VALUES ($1, $2, $3, $4, $5, \'DRAFT\') RETURNING id, menu_item_id, version, price, effective_from, status', [id, input.menuItemId, latest.rows[0].version + 1, input.price, input.effectiveFrom]); await audit(client, actor, requestId, 'MENU_VERSION_CREATED', 'MENU_VERSION', id); const row = result.rows[0];

 // SAFETY: The INSERT ... RETURNING projection is the complete MenuVersion DTO shape.
 return { id: row.id, menuItemId: row.menu_item_id, version: row.version, price: Number(row.price), effectiveFrom: row.effective_from, status: row.status } as MenuVersion; }); },
    async createModifierGroup(actor, input: CreateModifierGroupInput, requestId) { write(actor); assert(input.name.trim().length >= 2 && input.options.length > 0, 'VALIDATION_ERROR', 'Modifier group needs a name and at least one option'); const labels = input.options.map((option) => option.label.trim().toLowerCase()); assert(new Set(labels).size === labels.length && input.options.every((option) => option.label.trim().length > 0), 'VALIDATION_ERROR', 'Modifier options must be unique and non-empty'); const rid = restaurantId(actor);

 return transaction(async (client) => { const item = await client.query('SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2', [input.menuItemId, rid]); assert(item.rowCount, 'NOT_FOUND', 'Menu item not found', 404); const id = `modifier_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO modifier_groups (id, menu_item_id, name, required) VALUES ($1, $2, $3, $4)', [id, input.menuItemId, input.name.trim(), input.required ?? false]); const options = [];

 for (const option of input.options) { const optionId = `modifier_option_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO modifier_options (id, modifier_group_id, label, price_delta) VALUES ($1, $2, $3, $4)', [optionId, id, option.label.trim(), option.priceDelta ?? 0]); options.push({ id: optionId, label: option.label.trim(), priceDelta: option.priceDelta ?? 0 }); }

 await audit(client, actor, requestId, 'MODIFIER_GROUP_CREATED', 'MODIFIER_GROUP', id);

 // SAFETY: This transaction inserts the group and every option before returning the complete ModifierGroup DTO.
 return { id, menuItemId: input.menuItemId, name: input.name.trim(), required: input.required ?? false, options } as ModifierGroup; }); },
    async setMenuItemAllergens(actor, menuItemId, input: SetMenuItemAllergensInput, requestId) { write(actor); const rid = restaurantId(actor); assert(new Set(input.allergenCodes).size === input.allergenCodes.length, 'VALIDATION_ERROR', 'Duplicate allergens are not allowed');

 return transaction(async (client) => { const item = await client.query('SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2', [menuItemId, rid]); assert(item.rowCount, 'NOT_FOUND', 'Menu item not found', 404); const known = await client.query('SELECT code FROM allergens WHERE code = ANY($1::text[]) AND status = \'ACTIVE\'', [input.allergenCodes]); assert(known.rowCount === input.allergenCodes.length, 'VALIDATION_ERROR', 'Menu item contains an unknown allergen'); await client.query('DELETE FROM menu_item_allergens WHERE menu_item_id = $1', [menuItemId]); await client.query('INSERT INTO menu_item_allergens (menu_item_id, allergen_code) SELECT $1, code FROM allergens WHERE code = ANY($2::text[])', [menuItemId, input.allergenCodes]); const result = await client.query('UPDATE menu_items SET allergen_codes = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id', [menuItemId, JSON.stringify(input.allergenCodes)]); await audit(client, actor, requestId, 'MENU_ITEM_ALLERGENS_SET', 'MENU_ITEM', menuItemId);

 return mapMenuItem(result.rows[0]); }); },
    async setMenuItemAvailability(actor, menuItemId, input: SetMenuItemAvailabilityInput, requestId) { write(actor); const rid = restaurantId(actor);

 if (input.status === 'INACTIVE') assert(input.reason?.trim(), 'VALIDATION_ERROR', 'Deactivation reason is required');

 return transaction(async (client) => { const item = await client.query<{ id: string; published_version_id?: string }>('SELECT id, published_version_id FROM menu_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE', [menuItemId, rid]); assert(item.rowCount, 'NOT_FOUND', 'Menu item not found', 404); assert(input.status !== 'PUBLISHED' || item.rows[0].published_version_id, 'CONFLICT', 'Publish a menu version before enabling this item', 409); const result = await client.query('UPDATE menu_items SET status = $2, updated_at = now() WHERE id = $1 RETURNING id, category_id, name, description, price, currency, status, allergen_codes, station_code, published_version_id', [menuItemId, input.status]); await audit(client, actor, requestId, 'MENU_ITEM_AVAILABILITY_SET', 'MENU_ITEM', menuItemId);

 return mapMenuItem(result.rows[0]); }); },
    async createRecipe(actor, input: CreateRecipeInput, requestId) {
      write(actor);
      const rid = restaurantId(actor);
      assert(input.lines.length > 0, 'VALIDATION_ERROR', 'Recipe needs at least one ingredient line');
      input.lines.forEach((line) => assert(line.quantity > 0, 'VALIDATION_ERROR', 'Recipe quantity must be greater than zero'));

      return transaction(async (client) => {
        const item = await client.query<{ station_code: string }>('SELECT station_code FROM menu_items WHERE id = $1 AND restaurant_id = $2', [input.menuItemId, rid]);
        assert(item.rowCount, 'NOT_FOUND', 'Menu item not found', 404);
        assert(item.rows[0].station_code === input.stationCode, 'VALIDATION_ERROR', 'Recipe station must match menu item station');
        const ingredientIds = input.lines.map((line) => line.ingredientId);
        const existing = await client.query<{ id: string; stock_unit: string }>('SELECT id, stock_unit FROM ingredients WHERE restaurant_id = $1 AND id = ANY($2::text[]) AND status = \'ACTIVE\'', [rid, ingredientIds]);
        assert(existing.rowCount === ingredientIds.length, 'VALIDATION_ERROR', 'Recipe contains an inactive or unknown ingredient');
        const ingredientsById = new Map(existing.rows.map((row) => [row.id, row]));
        const unitsResult = await client.query<{ code: string; dimension: string; to_base: NumericRow }>('SELECT code, dimension, to_base FROM unit_catalog WHERE status = \'ACTIVE\'');
        const unitByCode = new Map(unitsResult.rows.map((row) => [row.code, row]));

        const canonicalLines = input.lines.map((line) => {
          const ingredient = ingredientsById.get(line.ingredientId);
          const source = unitByCode.get(line.unit);
          const stock = ingredient ? unitByCode.get(ingredient.stock_unit) : undefined;
          assert(source && stock && source.dimension === stock.dimension, 'VALIDATION_ERROR', 'Recipe line unit does not match ingredient stock dimension');

          return { ...line, canonicalQuantity: line.quantity * Number(source.to_base) / Number(stock.to_base) };
        });

        const latest = await client.query<{ version: number }>('SELECT COALESCE(MAX(version), 0)::int AS version FROM recipe_versions WHERE menu_item_id = $1', [input.menuItemId]);
        const id = `recipe_${randomUUID().slice(0, 8)}`;
        await client.query('INSERT INTO recipe_versions (id, menu_item_id, version, station_code) VALUES ($1, $2, $3, $4)', [id, input.menuItemId, latest.rows[0].version + 1, input.stationCode]);

        for (const line of canonicalLines) {
          await client.query('INSERT INTO recipe_lines (recipe_version_id, ingredient_id, quantity, unit, canonical_quantity) VALUES ($1, $2, $3, $4, $5)', [id, line.ingredientId, line.quantity, line.unit, line.canonicalQuantity]);
        }

        await audit(client, actor, requestId, 'RECIPE_CREATED', 'RECIPE_VERSION', id);

        // SAFETY: The recipe version and every line are inserted in this transaction before the DTO is returned.
        return { id, menuItemId: input.menuItemId, version: latest.rows[0].version + 1, status: 'DRAFT', stationCode: input.stationCode, lines: canonicalLines } as RecipeVersion;
      });
    },
    async publishRecipe(actor, recipeId, requestId) { write(actor); const rid = restaurantId(actor);

 return transaction(async (client) => { const recipe = await client.query<{ id: string; menu_item_id: string; version: number; status: RecipeVersion['status']; station_code: RecipeVersion['stationCode']; published_at?: string }>('SELECT rv.id, rv.menu_item_id, rv.version, rv.status, rv.station_code, rv.published_at FROM recipe_versions rv JOIN menu_items mi ON mi.id = rv.menu_item_id WHERE rv.id = $1 AND mi.restaurant_id = $2 FOR UPDATE', [recipeId, rid]); assert(recipe.rowCount, 'NOT_FOUND', 'Recipe not found', 404); const lines = await client.query<{ ingredient_id: string; quantity: NumericRow; unit: string; canonical_quantity?: NumericRow }>('SELECT ingredient_id, quantity, unit, canonical_quantity FROM recipe_lines WHERE recipe_version_id = $1', [recipeId]); assert(lines.rowCount, 'VALIDATION_ERROR', 'Recipe needs at least one ingredient line'); await client.query('UPDATE recipe_versions SET status = \'RETIRED\' WHERE menu_item_id = $1 AND status = \'PUBLISHED\'', [recipe.rows[0].menu_item_id]); const result = await client.query('UPDATE recipe_versions SET status = \'PUBLISHED\', published_at = now() WHERE id = $1 RETURNING id, menu_item_id, version, status, station_code, published_at', [recipeId]); await audit(client, actor, requestId, 'RECIPE_PUBLISHED', 'RECIPE_VERSION', recipeId); const row = result.rows[0];

 // SAFETY: The returned version is locked, scoped to the actor restaurant, and its lines were read by recipe_version_id.
 return { id: row.id, menuItemId: row.menu_item_id, version: row.version, status: row.status, stationCode: row.station_code, publishedAt: row.published_at, lines: lines.rows.map((line): RecipeLine => ({ ingredientId: line.ingredient_id, quantity: Number(line.quantity), unit: line.unit, canonicalQuantity: line.canonical_quantity === null || line.canonical_quantity === undefined ? undefined : Number(line.canonical_quantity) })) } as RecipeVersion; }); },
    async getBohWorkspace(actor, branchId): Promise<BohWorkspace> {
      assertPermission(actor, 'boh:read', branchId);
      const restaurant = await branchRestaurant(pool, branchId);

      const [poRows, poLineRows, receiptRows, receiptLineRows, balanceRows, requestRows, requestLineRows, countRows, countLineRows, wastageRows, ledgerRows, locations] = await Promise.all([
        pool.query('SELECT id, branch_id, supplier_id, status, created_at, updated_at FROM purchase_orders WHERE branch_id = $1 ORDER BY updated_at DESC', [branchId]),
        pool.query('SELECT pol.id, pol.purchase_order_id, pol.ingredient_id, pol.ordered_quantity, pol.received_quantity, pol.unit FROM purchase_order_lines pol JOIN purchase_orders po ON po.id = pol.purchase_order_id WHERE po.branch_id = $1', [branchId]),
        pool.query('SELECT id, branch_id, purchase_order_id, status, confirmed_at, created_at FROM goods_receipts WHERE branch_id = $1 ORDER BY created_at DESC', [branchId]),
        pool.query('SELECT grl.goods_receipt_id, grl.ingredient_id, grl.accepted_quantity, grl.damaged_quantity, grl.rejected_quantity, grl.unit, grl.note FROM goods_receipt_lines grl JOIN goods_receipts gr ON gr.id = grl.goods_receipt_id WHERE gr.branch_id = $1', [branchId]),
        pool.query('SELECT sb.location_id, sl.branch_id, sl.label AS location_label, sl.kind AS location_kind, sb.ingredient_id, sb.quantity, COALESCE(srp.reorder_point, 0) AS reorder_point, sb.unit, sb.updated_at, sb.reconciliation_required FROM stock_balances sb JOIN stock_locations sl ON sl.id = sb.location_id LEFT JOIN stock_reorder_points srp ON srp.location_id = sb.location_id AND srp.ingredient_id = sb.ingredient_id AND srp.unit = sb.unit WHERE sl.branch_id = $1 OR (sl.kind = \'WAREHOUSE\' AND sl.restaurant_id = $2)', [branchId, restaurant]),
        pool.query('SELECT sr.id, sr.from_location_id, sr.to_location_id, sr.status, sr.reason, sr.created_at, sr.updated_at FROM stock_requests sr JOIN stock_locations sl ON sl.id = sr.to_location_id WHERE sl.branch_id = $1 ORDER BY sr.updated_at DESC', [branchId]),
        pool.query('SELECT srl.stock_request_id, srl.ingredient_id, srl.requested_quantity, srl.approved_quantity, srl.shipped_quantity, srl.received_quantity, srl.unit FROM stock_request_lines srl JOIN stock_requests sr ON sr.id = srl.stock_request_id JOIN stock_locations sl ON sl.id = sr.to_location_id WHERE sl.branch_id = $1', [branchId]),
        pool.query('SELECT id, branch_id, business_date::text, status, submitted_at, created_at FROM daily_counts WHERE branch_id = $1 ORDER BY business_date DESC', [branchId]),
        pool.query('SELECT dcl.daily_count_id, dcl.ingredient_id, dcl.opening_quantity, dcl.received_quantity, dcl.theoretical_sold_quantity, dcl.theoretical_sold_status, dcl.closing_quantity, dcl.variance_quantity, dcl.unit FROM daily_count_lines dcl JOIN daily_counts dc ON dc.id = dcl.daily_count_id WHERE dc.branch_id = $1', [branchId]),
        pool.query('SELECT id, branch_id, ingredient_id, quantity, unit, reason, standard_price, value, status, note, created_at FROM wastage_records WHERE branch_id = $1 ORDER BY created_at DESC', [branchId]),
        pool.query('SELECT il.id, il.location_id, il.ingredient_id, il.quantity_delta, il.unit, il.event_type, il.source_type, il.source_id, il.created_at FROM inventory_ledger_stock_units il JOIN stock_locations sl ON sl.id = il.location_id WHERE sl.branch_id = $1 OR (sl.kind = \'WAREHOUSE\' AND sl.restaurant_id = $2) ORDER BY il.created_at DESC LIMIT 100', [branchId, restaurant]),
        pool.query<{ id: string; kind: 'WAREHOUSE' | 'BRANCH'; label: string }>(
          `SELECT id, kind, label FROM stock_locations
           WHERE status = 'ACTIVE' AND (branch_id = $1 OR (kind = 'WAREHOUSE' AND restaurant_id = $2))
           ORDER BY kind, label, id`, [branchId, restaurant]
        )
      ]);

      // SAFETY: The query selects every column in this domain row shape, and the repository maps numeric values explicitly below.
      const poLines = poLineRows.rows as { id: string; purchase_order_id: string; ingredient_id: string; ordered_quantity: NumericRow; received_quantity: NumericRow; unit: string }[];

      // SAFETY: The query selects every column in this domain row shape, and the repository maps numeric values explicitly below.
      const receiptLines = receiptLineRows.rows as { goods_receipt_id: string; ingredient_id: string; accepted_quantity: NumericRow; damaged_quantity: NumericRow; rejected_quantity: NumericRow; unit: string; note?: string }[];

      // SAFETY: The query selects every column in this domain row shape, and the repository maps numeric values explicitly below.
      const requestLines = requestLineRows.rows as { stock_request_id: string; ingredient_id: string; requested_quantity: NumericRow; approved_quantity?: NumericRow; shipped_quantity?: NumericRow; received_quantity?: NumericRow; unit: string }[];

      // SAFETY: The query selects every column in this domain row shape, and the repository maps numeric values explicitly below.
      const countLines = countLineRows.rows as { daily_count_id: string; ingredient_id: string; opening_quantity: NumericRow; received_quantity: NumericRow; theoretical_sold_quantity?: NumericRow; theoretical_sold_status: string; closing_quantity: NumericRow; variance_quantity: NumericRow; unit: string }[];

      return {
        stockLocations: locations.rows,
        // SAFETY: The order status has a database CHECK and the row mapper selects the branch-scoped PO fields.
        purchaseOrders: poRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, supplierId: row.supplier_id, status: row.status, lines: poLines.filter((line) => line.purchase_order_id === row.id).map((line) => ({ id: line.id, ingredientId: line.ingredient_id, orderedQuantity: Number(line.ordered_quantity), receivedQuantity: Number(line.received_quantity), unit: line.unit })), createdAt: row.created_at, updatedAt: row.updated_at } as PurchaseOrder)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        receipts: receiptRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, purchaseOrderId: row.purchase_order_id, status: row.status, lines: receiptLines.filter((line) => line.goods_receipt_id === row.id).map((line) => ({ ingredientId: line.ingredient_id, acceptedQuantity: Number(line.accepted_quantity), damagedQuantity: Number(line.damaged_quantity), rejectedQuantity: Number(line.rejected_quantity), unit: line.unit, note: line.note ?? undefined })), confirmedAt: row.confirmed_at ?? undefined, createdAt: row.created_at } as GoodsReceipt)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        stockBalances: balanceRows.rows.map((row) => ({ locationId: row.location_id, branchId: row.branch_id ?? undefined, locationLabel: row.location_label, locationKind: row.location_kind, ingredientId: row.ingredient_id, quantity: Number(row.quantity), reorderPoint: Number(row.reorder_point), unit: row.unit, updatedAt: row.updated_at, reconciliationRequired: row.reconciliation_required } as StockBalance)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        stockRequests: requestRows.rows.map((row) => ({ id: row.id, fromLocationId: row.from_location_id, toLocationId: row.to_location_id, status: row.status, reason: row.reason, lines: requestLines.filter((line) => line.stock_request_id === row.id).map((line) => ({ ingredientId: line.ingredient_id, requestedQuantity: Number(line.requested_quantity), approvedQuantity: line.approved_quantity === undefined ? undefined : Number(line.approved_quantity), shippedQuantity: line.shipped_quantity === undefined ? undefined : Number(line.shipped_quantity), receivedQuantity: line.received_quantity === undefined ? undefined : Number(line.received_quantity), unit: line.unit })), createdAt: row.created_at, updatedAt: row.updated_at } as StockRequest)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        dailyCounts: countRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, businessDate: row.business_date, status: row.status, submittedAt: row.submitted_at ?? undefined, lines: countLines.filter((line) => line.daily_count_id === row.id).map((line) => ({ ingredientId: line.ingredient_id, openingQuantity: Number(line.opening_quantity), receivedQuantity: Number(line.received_quantity), theoreticalSoldQuantity: line.theoretical_sold_quantity === undefined ? undefined : Number(line.theoretical_sold_quantity), theoreticalSoldStatus: line.theoretical_sold_status, closingQuantity: Number(line.closing_quantity), varianceQuantity: Number(line.variance_quantity), unit: line.unit })), createdAt: row.created_at } as DailyCount)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        wastage: wastageRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, ingredientId: row.ingredient_id, quantity: Number(row.quantity), unit: row.unit, reason: row.reason, standardPrice: Number(row.standard_price), value: Number(row.value), status: row.status, note: row.note ?? undefined, createdAt: row.created_at } as WastageRecord)),
        // SAFETY: Each projection is built only from rows returned by the branch-scoped queries above.
        ledger: ledgerRows.rows.map((row) => ({ id: row.id, locationId: row.location_id, ingredientId: row.ingredient_id, quantityDelta: Number(row.quantity_delta), unit: row.unit, eventType: row.event_type, sourceType: row.source_type, sourceId: row.source_id, createdAt: row.created_at } as StockLedgerEntry))
      };
    },
    async getDashboardReport(actor, filters: DashboardFilters): Promise<DashboardReport> {
      assert(filters.branchIds.length > 0, 'VALIDATION_ERROR', 'At least one branch is required');

      filters.branchIds.forEach((branchId) => assertPermission(actor, 'dashboard:read', branchId));

      const [balanceRows, ledgerRows, purchaseOrderRows, stockRequestRows, wastageRows, countRows, countLineRows] = await Promise.all([
        pool.query<{ location_id: string; branch_id?: string; location_label: string; location_kind: 'WAREHOUSE' | 'BRANCH'; ingredient_id: string; ingredient_name: string; quantity: NumericRow; reorder_point: NumericRow; unit: string; updated_at: string; reconciliation_required: boolean }>(`
          SELECT sb.location_id, sl.branch_id, sl.label AS location_label, sl.kind AS location_kind, sb.ingredient_id,
            i.name AS ingredient_name, sb.quantity, COALESCE(srp.reorder_point, 0) AS reorder_point,
            sb.unit, sb.updated_at, sb.reconciliation_required
          FROM stock_balances sb JOIN stock_locations sl ON sl.id = sb.location_id
          JOIN ingredients i ON i.id = sb.ingredient_id
          LEFT JOIN stock_reorder_points srp ON srp.location_id = sb.location_id AND srp.ingredient_id = sb.ingredient_id AND srp.unit = sb.unit
          WHERE sl.branch_id = ANY($1::text[])`, [filters.branchIds]),
        pool.query<{ id: string; location_id: string; ingredient_id: string; quantity_delta: NumericRow; unit: string; event_type: string; source_type: string; source_id: string; created_at: string }>(
          `SELECT min(il.id) AS id, il.location_id, il.ingredient_id, sum(il.quantity_delta) AS quantity_delta,
             il.unit, 'LEDGER_SUM' AS event_type, 'STOCK_LOCATION' AS source_type, il.location_id AS source_id,
             max(il.created_at) AS created_at
           FROM inventory_ledger_stock_units il JOIN stock_locations sl ON sl.id = il.location_id
           WHERE sl.branch_id = ANY($1::text[]) GROUP BY il.location_id, il.ingredient_id, il.unit`, [filters.branchIds]
        ),
        pool.query<{ id: string; branch_id: string; supplier_id: string; status: PurchaseOrder['status']; created_at: string; updated_at: string }>('SELECT id, branch_id, supplier_id, status, created_at, updated_at FROM purchase_orders WHERE branch_id = ANY($1::text[])', [filters.branchIds]),
        pool.query<{ id: string; to_location_id: string; status: StockRequest['status']; reason: string; created_at: string; updated_at: string }>('SELECT sr.id, sr.to_location_id, sr.status, sr.reason, sr.created_at, sr.updated_at FROM stock_requests sr JOIN stock_locations sl ON sl.id = sr.to_location_id WHERE sl.branch_id = ANY($1::text[])', [filters.branchIds]),
        pool.query<{ id: string; branch_id: string; ingredient_id: string; quantity: NumericRow; unit: string; reason: string; standard_price: NumericRow; value: NumericRow; status: WastageRecord['status']; created_at: string }>('SELECT id, branch_id, ingredient_id, quantity, unit, reason, standard_price, value, status, created_at FROM wastage_records WHERE branch_id = ANY($1::text[])', [filters.branchIds]),
        pool.query<{ id: string; branch_id: string; business_date: string; status: DailyCount['status']; created_at: string }>('SELECT id, branch_id, business_date::text, status, created_at FROM daily_counts WHERE branch_id = ANY($1::text[])', [filters.branchIds]),
        pool.query<{ daily_count_id: string; ingredient_id: string; opening_quantity: NumericRow; received_quantity: NumericRow; theoretical_sold_quantity?: NumericRow; theoretical_sold_status: DailyCount['lines'][number]['theoreticalSoldStatus']; closing_quantity: NumericRow; variance_quantity: NumericRow; unit: string }>('SELECT dcl.daily_count_id, dcl.ingredient_id, dcl.opening_quantity, dcl.received_quantity, dcl.theoretical_sold_quantity, dcl.theoretical_sold_status, dcl.closing_quantity, dcl.variance_quantity, dcl.unit FROM daily_count_lines dcl JOIN daily_counts dc ON dc.id = dcl.daily_count_id WHERE dc.branch_id = ANY($1::text[])', [filters.branchIds])
      ]);

      const workspace: BohWorkspace = {
        purchaseOrders: purchaseOrderRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, supplierId: row.supplier_id, status: row.status, lines: [], createdAt: row.created_at, updatedAt: row.updated_at })),
        receipts: [],
        stockBalances: balanceRows.rows.map((row) => ({ locationId: row.location_id, branchId: row.branch_id, locationLabel: row.location_label, locationKind: row.location_kind, ingredientId: row.ingredient_id, ingredientName: row.ingredient_name, quantity: Number(row.quantity), reorderPoint: Number(row.reorder_point), unit: row.unit, updatedAt: row.updated_at, reconciliationRequired: row.reconciliation_required })),
        stockRequests: stockRequestRows.rows.map((row) => ({ id: row.id, fromLocationId: '', toLocationId: row.to_location_id, status: row.status, reason: row.reason, lines: [], createdAt: row.created_at, updatedAt: row.updated_at })),
        dailyCounts: countRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, businessDate: row.business_date, status: row.status, lines: countLineRows.rows.filter((line) => line.daily_count_id === row.id).map((line) => ({ ingredientId: line.ingredient_id, openingQuantity: Number(line.opening_quantity), receivedQuantity: Number(line.received_quantity), theoreticalSoldQuantity: line.theoretical_sold_quantity === undefined ? undefined : Number(line.theoretical_sold_quantity), theoreticalSoldStatus: line.theoretical_sold_status, closingQuantity: Number(line.closing_quantity), varianceQuantity: Number(line.variance_quantity), unit: line.unit })), createdAt: row.created_at })),
        wastage: wastageRows.rows.map((row) => ({ id: row.id, branchId: row.branch_id, ingredientId: row.ingredient_id, quantity: Number(row.quantity), unit: row.unit, reason: row.reason, standardPrice: Number(row.standard_price), value: Number(row.value), status: row.status, createdAt: row.created_at })),
        ledger: ledgerRows.rows.map((row) => ({ id: row.id, locationId: row.location_id, ingredientId: row.ingredient_id, quantityDelta: Number(row.quantity_delta), unit: row.unit, eventType: row.event_type, sourceType: row.source_type, sourceId: row.source_id, createdAt: row.created_at }))
      };

      return buildDashboardReport([workspace], filters);
    },
    async createPurchaseOrder(actor, input: CreatePurchaseOrderInput, requestId, idempotencyKey) {
      assertPermission(actor, 'po:write', input.branchId); assert(input.lines.length > 0, 'VALIDATION_ERROR', 'Purchase order needs at least one line'); const rid = await branchRestaurant(pool, input.branchId);

      requireDistinctIngredients(input.lines);

      return transaction(async (client) => {
        const old = await replay<PurchaseOrder>(client, actor, idempotencyKey, 'PURCHASE_ORDER_CREATE', input);

        if (old) {
          assert(old.branchId === input.branchId, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        const supplier = await client.query('SELECT id FROM suppliers WHERE id = $1 AND restaurant_id = $2 AND status = \'ACTIVE\'', [input.supplierId, rid]); assert(supplier.rowCount, 'NOT_FOUND', 'Supplier not found', 404);
        const id = `po_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO purchase_orders (id, restaurant_id, branch_id, supplier_id) VALUES ($1, $2, $3, $4)', [id, rid, input.branchId, input.supplierId]); const lines: PurchaseOrder['lines'] = [];

        for (const inputLine of input.lines) { assert(inputLine.orderedQuantity > 0, 'VALIDATION_ERROR', 'Ordered quantity must be greater than zero'); const measure = await stockMeasure(client, rid, inputLine.ingredientId, inputLine.unit, true); await stockQuantity(client, inputLine.orderedQuantity, measure.factor); const lineId = `po_line_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO purchase_order_lines (id, purchase_order_id, ingredient_id, ordered_quantity, unit) VALUES ($1, $2, $3, $4, $5)', [lineId, id, inputLine.ingredientId, inputLine.orderedQuantity, inputLine.unit]); lines.push({ id: lineId, ingredientId: inputLine.ingredientId, orderedQuantity: inputLine.orderedQuantity, receivedQuantity: 0, unit: inputLine.unit }); }

        const now = new Date().toISOString(); const response: PurchaseOrder = { id, branchId: input.branchId, supplierId: input.supplierId, status: 'DRAFT', lines, createdAt: now, updatedAt: now }; await audit(client, actor, requestId, 'PURCHASE_ORDER_CREATED', 'PURCHASE_ORDER', id, input.branchId); await remember(client, actor, idempotencyKey, 'PURCHASE_ORDER_CREATE', response, input);

 return response;
      });
    },
    async commandPurchaseOrder(actor, purchaseOrderId, command, requestId, idempotencyKey) {
      return transaction(async (client) => { const po = await client.query<{ id: string; branch_id: string; supplier_id: string; status: PurchaseOrder['status']; created_at: string; updated_at: string }>('SELECT id, branch_id, supplier_id, status, created_at, updated_at FROM purchase_orders WHERE id = $1 FOR UPDATE', [purchaseOrderId]); assert(po.rowCount, 'NOT_FOUND', 'Purchase order not found', 404); assertPermission(actor, 'po:write', po.rows[0].branch_id);
 const old = await replay<PurchaseOrder>(client, actor, idempotencyKey, `PURCHASE_ORDER_${command.toUpperCase()}`, purchaseOrderId);

 if (old) {
   assert(old.id === purchaseOrderId, 'CONFLICT', 'Idempotency key already used', 409);

   return old;
 }

 const nextStatus: PurchaseOrder['status'] = command === 'send' ? 'SENT' : 'CANCELLED'; assert(command === 'send' ? po.rows[0].status === 'DRAFT' : (po.rows[0].status === 'DRAFT' || po.rows[0].status === 'SENT'), 'CONFLICT', 'Purchase order cannot transition from this state', 409); await client.query('UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1', [purchaseOrderId, nextStatus]); const lines = await client.query('SELECT id, ingredient_id, ordered_quantity, received_quantity, unit FROM purchase_order_lines WHERE purchase_order_id = $1', [purchaseOrderId]); const response: PurchaseOrder = { id: po.rows[0].id, branchId: po.rows[0].branch_id, supplierId: po.rows[0].supplier_id, status: nextStatus, lines: lines.rows.map((line) => ({ id: line.id, ingredientId: line.ingredient_id, orderedQuantity: Number(line.ordered_quantity), receivedQuantity: Number(line.received_quantity), unit: line.unit })), createdAt: po.rows[0].created_at, updatedAt: new Date().toISOString() }; await audit(client, actor, requestId, `PURCHASE_ORDER_${command.toUpperCase()}`, 'PURCHASE_ORDER', purchaseOrderId, po.rows[0].branch_id); await remember(client, actor, idempotencyKey, `PURCHASE_ORDER_${command.toUpperCase()}`, response, purchaseOrderId);

 return response; });
    },
    async confirmGoodsReceipt(actor, input: ConfirmGoodsReceiptInput, requestId, idempotencyKey) {
      assertPermission(actor, 'receipt:confirm', input.branchId); assert(input.lines.length > 0, 'VALIDATION_ERROR', 'Receipt needs at least one line');

      requireDistinctIngredients(input.lines);

      return transaction(async (client) => {
        const old = await replay<GoodsReceipt>(client, actor, idempotencyKey, 'GOODS_RECEIPT_CONFIRM', input);

        if (old) {
          assert(old.branchId === input.branchId && old.purchaseOrderId === input.purchaseOrderId, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        const po = await client.query<{ id: string; status: PurchaseOrder['status']; branch_id: string; restaurant_id: string }>('SELECT id, status, branch_id, restaurant_id FROM purchase_orders WHERE id = $1 AND branch_id = $2 FOR UPDATE', [input.purchaseOrderId, input.branchId]); assert(po.rowCount, 'NOT_FOUND', 'Purchase order not found', 404); assert(['SENT', 'PARTIALLY_RECEIVED'].includes(po.rows[0].status), 'CONFLICT', 'Purchase order cannot receive more goods', 409);

        const warehouse = await client.query<{ id: string }>(`SELECT location.id FROM stock_locations location JOIN branches branch ON branch.restaurant_id = location.restaurant_id
          WHERE branch.id = $1 AND location.kind = 'WAREHOUSE' AND location.status = 'ACTIVE' ORDER BY location.id LIMIT 1 FOR UPDATE OF location`, [input.branchId]);

 assert(warehouse.rowCount, 'CONFLICT', 'Warehouse location is not configured', 409); const receiptId = `receipt_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO goods_receipts (id, branch_id, purchase_order_id, status, confirmed_at) VALUES ($1, $2, $3, \'CONFIRMED\', now())', [receiptId, input.branchId, input.purchaseOrderId]);

        for (const line of [...input.lines].sort((left, right) => left.ingredientId.localeCompare(right.ingredientId))) {
          const measure = await stockMeasure(client, po.rows[0].restaurant_id, line.ingredientId, line.unit);

          const orderLine = await client.query<{ id: string; unit: string }>(
            'SELECT id, unit FROM purchase_order_lines WHERE purchase_order_id = $1 AND ingredient_id = $2 FOR UPDATE',
            [input.purchaseOrderId, line.ingredientId]
          );

          assert(orderLine.rows[0], 'VALIDATION_ERROR', 'Receipt line is not on the purchase order', 422);
          const poMeasure = await stockMeasure(client, po.rows[0].restaurant_id, line.ingredientId, orderLine.rows[0].unit);

          const converted = await client.query<{ valid: boolean; rounded: string }>(
            `SELECT amount > 0 AND round(amount, 6) = amount AS valid, round(amount, 6) AS rounded FROM (
               SELECT ($1::numeric + $2::numeric + $3::numeric) * $4::numeric / $5::numeric AS amount
             ) conversion`,
            [line.acceptedQuantity, line.damagedQuantity, line.rejectedQuantity, measure.factor, poMeasure.factor]
          );

          const total = converted.rows[0];
          assert(total.valid,
            'VALIDATION_ERROR', 'Số lượng nhận phải dương và biểu diễn được theo đơn vị trên PO', 422);

          const received = await client.query(
            `UPDATE purchase_order_lines SET received_quantity = received_quantity + $2
             WHERE id = $1 AND received_quantity + $2 <= ordered_quantity`,
            [orderLine.rows[0].id, total.rounded]
          );

          assert(received.rowCount, 'CONFLICT', 'Receipt exceeds ordered quantity', 409);
          await client.query(
            `INSERT INTO goods_receipt_lines (goods_receipt_id, ingredient_id, accepted_quantity, damaged_quantity, rejected_quantity, unit, note)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [receiptId, line.ingredientId, line.acceptedQuantity, line.damagedQuantity, line.rejectedQuantity, line.unit, line.note ?? null]
          );

          if (line.acceptedQuantity > 0) {
            await moveStock(client, {
              locationId: warehouse.rows[0].id, ingredientId: line.ingredientId,
              quantity: await stockQuantity(client, line.acceptedQuantity, measure.factor),
              unit: measure.stock_unit, actorId: actor.id, event: 'GOODS_RECEIPT_CONFIRMED', sourceId: receiptId, key: idempotencyKey
            });
          }
        }

        const refreshed = await client.query<{ ordered_quantity: NumericRow; received_quantity: NumericRow }>('SELECT ordered_quantity, received_quantity FROM purchase_order_lines WHERE purchase_order_id = $1', [input.purchaseOrderId]); const status: PurchaseOrder['status'] = refreshed.rows.every((line) => Number(line.received_quantity) >= Number(line.ordered_quantity)) ? 'RECEIVED' : 'PARTIALLY_RECEIVED'; await client.query('UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1', [input.purchaseOrderId, status]); const response: GoodsReceipt = { id: receiptId, branchId: input.branchId, purchaseOrderId: input.purchaseOrderId, status: 'CONFIRMED', lines: input.lines, confirmedAt: new Date().toISOString(), createdAt: new Date().toISOString() }; await audit(client, actor, requestId, 'GOODS_RECEIPT_CONFIRMED', 'GOODS_RECEIPT', receiptId, input.branchId); await remember(client, actor, idempotencyKey, 'GOODS_RECEIPT_CONFIRM', response, input);

 return response;
      });
    },
    async createStockRequest(actor, input: CreateStockRequestInput, requestId, idempotencyKey) {
      assert(input.lines.length > 0 && input.reason.trim().length >= 3, 'VALIDATION_ERROR', 'Stock request needs a reason and line');

      requireDistinctIngredients(input.lines);

      return transaction(async (client) => {
        const destination = await transferBranch(client, input.fromLocationId, input.toLocationId);
        assertPermission(actor, 'stock-request:submit', destination.branch_id);
        const old = await replay<StockRequest>(client, actor, idempotencyKey, 'STOCK_REQUEST_CREATE', input);

        if (old) {
          assert(old.fromLocationId === input.fromLocationId && old.toLocationId === input.toLocationId, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        const id = `request_${randomUUID().slice(0, 8)}`; await client.query('INSERT INTO stock_requests (id, from_location_id, to_location_id, reason) VALUES ($1, $2, $3, $4)', [id, input.fromLocationId, input.toLocationId, input.reason.trim()]); const lines: StockRequest['lines'] = [];

 for (const line of input.lines) { assert(line.requestedQuantity > 0, 'VALIDATION_ERROR', 'Requested quantity must be greater than zero'); const measure = await stockMeasure(client, destination.restaurant_id, line.ingredientId, line.unit, true); await stockQuantity(client, line.requestedQuantity, measure.factor); await client.query('INSERT INTO stock_request_lines (stock_request_id, ingredient_id, requested_quantity, unit) VALUES ($1, $2, $3, $4)', [id, line.ingredientId, line.requestedQuantity, line.unit]); lines.push({ ingredientId: line.ingredientId, requestedQuantity: line.requestedQuantity, unit: line.unit }); }

 const now = new Date().toISOString(); const response: StockRequest = { id, fromLocationId: input.fromLocationId, toLocationId: input.toLocationId, status: 'REQUESTED', lines, reason: input.reason.trim(), createdAt: now, updatedAt: now }; await audit(client, actor, requestId, 'STOCK_REQUEST_CREATED', 'STOCK_REQUEST', id, destination.branch_id); await remember(client, actor, idempotencyKey, 'STOCK_REQUEST_CREATE', response, input);

 return response; });
    },
    async commandStockRequest(actor, requestIdId, command, input) {
      return transaction(async (client) => { const result = await client.query<{ id: string; from_location_id: string; to_location_id: string; status: StockRequest['status']; reason: string; created_at: string; updated_at: string }>('SELECT sr.id, sr.from_location_id, sr.to_location_id, sr.status, sr.reason, sr.created_at, sr.updated_at FROM stock_requests sr JOIN stock_locations sl ON sl.id = sr.to_location_id WHERE sr.id = $1 FOR UPDATE', [requestIdId]); assert(result.rowCount, 'NOT_FOUND', 'Stock request not found', 404); const request = result.rows[0]; const destination = await transferBranch(client, request.from_location_id, request.to_location_id);
        assertPermission(actor, command === 'accept' ? 'stock-request:accept' : 'stock-request:fulfill', destination.branch_id);
        const old = await replay<StockRequest>(client, actor, input.idempotencyKey, `STOCK_REQUEST_${command.toUpperCase()}`, { id: requestIdId, reason: input.reason });

        if (old) {
          assert(old.id === request.id, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        const linesResult = await client.query<{ ingredient_id: string; requested_quantity: NumericRow; approved_quantity?: NumericRow; shipped_quantity?: NumericRow; received_quantity?: NumericRow; unit: string }>('SELECT ingredient_id, requested_quantity, approved_quantity, shipped_quantity, received_quantity, unit FROM stock_request_lines WHERE stock_request_id = $1 ORDER BY ingredient_id FOR UPDATE', [request.id]);

 if (command === 'approve') { assert(request.status === 'REQUESTED', 'CONFLICT', 'Only requested stock transfers can be approved', 409); await client.query('UPDATE stock_requests SET status = \'APPROVED\', updated_at = now() WHERE id = $1', [request.id]); await client.query('UPDATE stock_request_lines SET approved_quantity = requested_quantity WHERE stock_request_id = $1', [request.id]); }

 if (command === 'reject') { assert(request.status === 'REQUESTED', 'CONFLICT', 'Only requested stock transfers can be rejected', 409); assert(input.reason?.trim(), 'VALIDATION_ERROR', 'Rejection reason is required'); await client.query('UPDATE stock_requests SET status = \'REJECTED\', updated_at = now(), reason = reason || $2 WHERE id = $1', [request.id, ` · Rejected: ${input.reason.trim()}`]); }

 if (command === 'ship') { assert(request.status === 'APPROVED', 'CONFLICT', 'Only approved stock transfers can ship', 409);

 for (const line of linesResult.rows) {
   const measure = await stockMeasure(client, destination.restaurant_id, line.ingredient_id, line.unit);
   const quantity = await stockQuantity(client, line.approved_quantity ?? line.requested_quantity, measure.factor);
   await moveStock(client, { locationId: request.from_location_id, ingredientId: line.ingredient_id,
     quantity, unit: measure.stock_unit, actorId: actor.id, event: 'STOCK_SHIPPED', sourceId: request.id, key: input.idempotencyKey });
 }

 await client.query('UPDATE stock_request_lines SET shipped_quantity = COALESCE(approved_quantity, requested_quantity) WHERE stock_request_id = $1', [request.id]); await client.query('UPDATE stock_requests SET status = \'IN_TRANSIT\', updated_at = now() WHERE id = $1', [request.id]); }

 if (command === 'accept') { assert(request.status === 'IN_TRANSIT', 'CONFLICT', 'Only in-transit stock transfers can be accepted', 409);

 for (const line of linesResult.rows) {
   assert(line.shipped_quantity && Number(line.shipped_quantity) > 0, 'CONFLICT', 'Missing shipped quantity', 409);
   const measure = await stockMeasure(client, destination.restaurant_id, line.ingredient_id, line.unit);
   const quantity = await stockQuantity(client, line.shipped_quantity, measure.factor);
   await moveStock(client, { locationId: request.to_location_id, ingredientId: line.ingredient_id,
     quantity, unit: measure.stock_unit, actorId: actor.id, event: 'STOCK_RECEIVED', sourceId: request.id, key: input.idempotencyKey });
 }

 await client.query('UPDATE stock_request_lines SET received_quantity = shipped_quantity WHERE stock_request_id = $1', [request.id]); await client.query('UPDATE stock_requests SET status = \'CLOSED\', updated_at = now() WHERE id = $1', [request.id]); }

 const updated = await client.query('SELECT id, from_location_id, to_location_id, status, reason, created_at, updated_at FROM stock_requests WHERE id = $1', [request.id]); const updatedLines = await client.query('SELECT ingredient_id, requested_quantity, approved_quantity, shipped_quantity, received_quantity, unit FROM stock_request_lines WHERE stock_request_id = $1', [request.id]); const response: StockRequest = { id: updated.rows[0].id, fromLocationId: updated.rows[0].from_location_id, toLocationId: updated.rows[0].to_location_id, status: updated.rows[0].status, reason: updated.rows[0].reason, lines: updatedLines.rows.map((line) => ({ ingredientId: line.ingredient_id, requestedQuantity: Number(line.requested_quantity), approvedQuantity: line.approved_quantity === null ? undefined : Number(line.approved_quantity), shippedQuantity: line.shipped_quantity === null ? undefined : Number(line.shipped_quantity), receivedQuantity: line.received_quantity === null ? undefined : Number(line.received_quantity), unit: line.unit })), createdAt: updated.rows[0].created_at, updatedAt: updated.rows[0].updated_at }; await audit(client, actor, requestIdId, `STOCK_REQUEST_${command.toUpperCase()}`, 'STOCK_REQUEST', request.id, destination.branch_id); await remember(client, actor, input.idempotencyKey, `STOCK_REQUEST_${command.toUpperCase()}`, response, { id: requestIdId, reason: input.reason });

 return response; });
    },
    async listStockAdjustments(actor, branchId) {
      assertPermission(actor, 'boh:read', branchId);
      const roles = branchAccess(actor, branchId).roles;
      assert(roles.some((role) => ['OWNER', 'ADMIN', 'WAREHOUSE', 'MANAGER'].includes(role)), 'FORBIDDEN', 'Cần quyền xem điều chỉnh tồn', 403);

      const rows = await pool.query<AdjustmentRow & AdjustmentSource>(
        `SELECT a.*,l.location_id,l.ingredient_id FROM stock_adjustments a
         JOIN inventory_ledger l ON l.id=a.source_event_id JOIN stock_locations sl ON sl.id=l.location_id
         WHERE a.branch_id=$1 AND (($2::boolean AND sl.kind='WAREHOUSE') OR ($3::boolean AND sl.kind='BRANCH'))
         ORDER BY a.created_at DESC,a.id LIMIT 100`,
        [branchId, roles.some((role) => ['OWNER', 'ADMIN', 'WAREHOUSE'].includes(role)),
          roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role))]
      );

      return rows.rows.map((row) => mapAdjustment(row, row));
    },
    async createStockAdjustment(actor, input, requestId, key) {
      assertPermission(actor, 'boh:read', input.branchId);

      return transaction(async (client) => {
        const source = await adjustmentSource(client, input.branchId, input.sourceEventId);
        authorizeCorrection(actor, input.branchId, source.kind);
        const saved = await replay<StockAdjustment>(client, actor, key, 'STOCK_ADJUSTMENT_CREATE', input);

        if (saved) return saved;

        const id = `adjustment_${randomUUID()}`;
        let delta = source.quantity.startsWith('-') ? source.quantity.slice(1) : '-' + source.quantity;

        if (input.kind === 'ADJUSTMENT') {
          const measure = await stockMeasure(client, await branchRestaurant(client, input.branchId), source.ingredient_id, input.unit);
          const quantity = await stockQuantity(client, input.quantity, measure.factor);
          delta = input.direction === 'DECREASE' ? '-' + quantity : quantity;
        }

        const row = await client.query<AdjustmentRow>(
          `INSERT INTO stock_adjustments(id,branch_id,source_event_id,kind,quantity_delta,unit,reason,evidence,created_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [id, input.branchId, source.id, input.kind, delta, source.stock_unit, input.reason, input.evidence ?? null, actor.id]
        );

        const response = mapAdjustment(row.rows[0], source);
        await audit(client, actor, requestId, 'STOCK_ADJUSTMENT_DRAFTED', 'STOCK_ADJUSTMENT', id, input.branchId, input.reason);
        await remember(client, actor, key, 'STOCK_ADJUSTMENT_CREATE', response, input);

        return response;
      });
    },
    async commandStockAdjustment(actor, id, action, reason, requestId, key) {
      const review = action === 'approve' || action === 'reject';

      const transitions: Record<StockAdjustmentCommand, { from: StockAdjustment['status']; to: StockAdjustment['status'] }> = {
        submit: { from: 'DRAFT', to: 'SUBMITTED' }, approve: { from: 'SUBMITTED', to: 'APPROVED' },
        reject: { from: 'SUBMITTED', to: 'REJECTED' }, post: { from: 'APPROVED', to: 'POSTED' }
      };

      const command = 'STOCK_ADJUSTMENT_' + action.toUpperCase();
      const input = { id, reason };

      return transaction(async (client) => {
        const record = await client.query<AdjustmentRow>('SELECT * FROM stock_adjustments WHERE id=$1 FOR UPDATE', [id]);
        const current = record.rows[0];
        assert(current, 'NOT_FOUND', 'Không tìm thấy điều chỉnh tồn', 404);
        assertPermission(actor, 'boh:read', current.branch_id);
        const source = await adjustmentSource(client, current.branch_id, current.source_event_id, action === 'post');
        authorizeCorrection(actor, current.branch_id, source.kind, review);
        const saved = await replay<StockAdjustment>(client, actor, key, command, input);

        if (saved) return saved;

        assert(current.status === transitions[action].from, 'CONFLICT', 'Điều chỉnh chưa ở trạng thái phù hợp', 409);
        assert(!review || current.created_by !== actor.id, 'FORBIDDEN', 'Người tạo cần người khác duyệt điều chỉnh', 403);
        let eventId: string | null = null;

        if (action === 'post') {
          await requireOpenInventoryDay(client, current.branch_id, await businessToday(client, current.branch_id));
          assert(source.stock_unit === current.unit, 'CONFLICT', 'Đơn vị tồn đã thay đổi, cần lập yêu cầu mới', 409);

          if (current.kind === 'REVERSAL') {
            const expected = source.quantity.startsWith('-') ? source.quantity.slice(1) : '-' + source.quantity;
            assert(expected === current.quantity_delta, 'CONFLICT', 'Số lượng quy đổi nguồn đã thay đổi, cần lập yêu cầu mới', 409);
            const used = await client.query("SELECT 1 FROM inventory_ledger WHERE source_event_id=$1 AND event_type='STOCK_REVERSAL'", [source.id]);
            assert(!used.rowCount, 'CONFLICT', 'Bút toán nguồn đã được đảo', 409);
          }

          const decrease = current.quantity_delta.startsWith('-');
          eventId = await moveStock(client, {
            locationId: source.location_id, ingredientId: source.ingredient_id,
            quantity: decrease ? current.quantity_delta.slice(1) : current.quantity_delta, unit: current.unit,
            actorId: actor.id, event: current.kind === 'REVERSAL' ? 'STOCK_REVERSAL' : 'STOCK_ADJUSTMENT',
            sourceId: id, key, correction: { sourceEventId: source.id, direction: decrease ? 'DECREASE' : 'INCREASE' }
          });
        }

        const changed = await client.query<AdjustmentRow>(
          `UPDATE stock_adjustments SET status=$2,updated_at=now(),
             reviewed_by=COALESCE($3,reviewed_by),review_reason=COALESCE($4,review_reason),posted_event_id=COALESCE($5,posted_event_id)
           WHERE id=$1 RETURNING *`, [id, transitions[action].to, review ? actor.id : null, review ? reason ?? null : null, eventId]
        );

        const response = mapAdjustment(changed.rows[0], source);
        await audit(client, actor, requestId, command, 'STOCK_ADJUSTMENT', id, current.branch_id, reason ?? current.reason);
        await remember(client, actor, key, command, response, input);

        return response;
      });
    },
    async inventoryPeriod(actor, branchId, date) {
      assertPermission(actor, 'boh:read', branchId);

      return inventoryDay(pool, branchId, date);
    },
    async changeInventoryPeriod(actor, branchId, date, action, reason, requestId, key) {
      const locking = action === 'lock';
      authorizeInventoryReview(actor, branchId, !locking);
      const input = { id: JSON.stringify([branchId, date]), reason };
      const command = locking ? 'INVENTORY_PERIOD_LOCKED' : 'INVENTORY_PERIOD_REOPENED';

      return transaction(async (client) => {
        const today = await businessToday(client, branchId);
        const period = await inventoryDay(client, branchId, date, true);
        const saved = await replay<InventoryPeriod>(client, actor, key, command, input);

        if (saved) return saved;

        assert(date <= today, 'VALIDATION_ERROR', 'Chọn ngày hiện tại hoặc một ngày đã qua', 422);
        assert(period.locked !== locking, 'CONFLICT', locking ? 'Kỳ đã khóa' : 'Kỳ đang mở', 409);

        if (locking) {
          const pending = await client.query<{ exists: boolean }>(`SELECT EXISTS(
            SELECT 1 FROM daily_counts WHERE branch_id=$1 AND business_date=$2 AND status IN ('DRAFT','SUBMITTED')
            UNION ALL SELECT 1 FROM wastage_records WHERE branch_id=$1 AND business_date=$2 AND status IN ('DRAFT','SUBMITTED')
          )`, [branchId, date]);

          assert(!pending.rows[0].exists, 'CONFLICT', 'Cần xử lý các chứng từ nháp hoặc chờ duyệt trước khi khóa', 409);
        }

        const status = locking ? 'LOCKED' : 'APPROVED';
        const previous = locking ? 'APPROVED' : 'LOCKED';
        await client.query('UPDATE daily_counts SET status=$3 WHERE branch_id=$1 AND business_date=$2 AND status=$4', [branchId, date, status, previous]);
        await client.query('UPDATE wastage_records SET status=$3 WHERE branch_id=$1 AND business_date=$2 AND status=$4', [branchId, date, status, previous]);

        const updated = await client.query<PeriodRow>(
          `INSERT INTO inventory_periods(branch_id,business_date,locked,reason,updated_by) VALUES($1,$2,$3,$4,$5)
           ON CONFLICT (branch_id,business_date) DO UPDATE SET locked=EXCLUDED.locked,reason=EXCLUDED.reason,
             updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING locked,reason,updated_at`,
          [branchId, date, locking, reason, actor.id]
        );

        const response = { branchId, businessDate: date, locked: locking, reason, updatedAt: updated.rows[0].updated_at };
        await audit(client, actor, requestId, command, 'INVENTORY_PERIOD', date, branchId, reason);
        await remember(client, actor, key, command, response, input);

        return response;
      });
    },
    async reviewInventoryRecord(actor, kind, id, action, reason, requestId, key) {
      const resource = inventoryRecords[kind];
      const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
      const command = resource.type + '_' + status;
      const input = { id, reason };

      return transaction(async (client) => {
        const record = await inventoryRecordDay(client, kind, id);
        authorizeInventoryReview(actor, record.branch_id);
        const period = await inventoryDay(client, record.branch_id, record.business_date, true);
        const saved = await replay<{ id: string; status: typeof status }>(client, actor, key, command, input);

        if (saved) return saved;

        assert(!period.locked, 'PERIOD_LOCKED', 'Kỳ kiểm kê đã khóa', 409);

        const result = await client.query(
          `UPDATE ${resource.table} SET status=$2 WHERE id=$1 AND status='SUBMITTED'`, [id, status]
        );

        assert(result.rowCount, 'CONFLICT', 'Chỉ duyệt hoặc từ chối chứng từ đang chờ duyệt', 409);
        const response = { id, status } as const;
        await audit(client, actor, requestId, command, resource.type, id, record.branch_id, reason);
        await remember(client, actor, key, command, response, input);

        return response;
      });
    },
    async createDailyCount(actor, input: CreateDailyCountInput, requestId, idempotencyKey) {
      assertPermission(actor, 'inventory:count', input.branchId);

      requireDistinctIngredients(input.lines);

 return transaction(async (client) => { const old = await replay<DailyCount>(client, actor, idempotencyKey, 'DAILY_COUNT_CREATE', input);

 if (old) {
   assert(old.branchId === input.branchId, 'CONFLICT', 'Idempotency key already used', 409);

   return old;
 }

 await requireOpenInventoryDay(client, input.branchId, input.businessDate);
 const id = `count_${randomUUID().slice(0, 8)}`;
 const draft = await client.query('INSERT INTO daily_counts (id, branch_id, business_date) VALUES ($1,$2,$3) ON CONFLICT (branch_id,business_date) DO NOTHING', [id, input.branchId, input.businessDate]);
 assert(draft.rowCount, 'CONFLICT', 'Chi nhánh đã có chứng từ kiểm kê trong ngày này', 409);
 const lines: DailyCount['lines'] = [];

 const restaurant = await branchRestaurant(client, input.branchId);

 for (const line of input.lines) {
   const measure = await stockMeasure(client, restaurant, line.ingredientId, line.unit);
   const opening = await stockQuantity(client, line.openingQuantity, measure.factor);
   const received = await stockQuantity(client, line.receivedQuantity, measure.factor);
   const closing = await stockQuantity(client, line.closingQuantity, measure.factor);

   const theory = line.theoreticalSoldQuantity === undefined ? null
     : await stockQuantity(client, line.theoreticalSoldQuantity, measure.factor);

   const status = theory === null ? 'INCOMPLETE_THEORY' : 'AVAILABLE';

   const saved = await client.query<{ variance_quantity: string }>(
     `INSERT INTO daily_count_lines
      (daily_count_id, ingredient_id, opening_quantity, received_quantity, theoretical_sold_quantity, theoretical_sold_status,
       closing_quantity, variance_quantity, unit)
      VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $5::numeric IS NULL THEN 0 ELSE $7::numeric - ($3::numeric + $4::numeric - $5::numeric) END,$8)
      RETURNING variance_quantity`,
     [id, line.ingredientId, opening, received, theory, status, closing, measure.stock_unit]
   );

   lines.push({ ingredientId: line.ingredientId, openingQuantity: Number(opening), receivedQuantity: Number(received),
     closingQuantity: Number(closing), theoreticalSoldQuantity: theory === null ? undefined : Number(theory),
     varianceQuantity: Number(saved.rows[0].variance_quantity), theoreticalSoldStatus: status, unit: measure.stock_unit });
 }

 const response: DailyCount = { id, branchId: input.branchId, businessDate: input.businessDate, status: 'DRAFT', lines, createdAt: new Date().toISOString() }; await audit(client, actor, requestId, 'DAILY_COUNT_CREATED', 'DAILY_COUNT', id, input.branchId); await remember(client, actor, idempotencyKey, 'DAILY_COUNT_CREATE', response, input);

 return response; });
    },
    async submitDailyCount(actor, countId, requestId, idempotencyKey) {
      return transaction(async (client) => {
        const record = await inventoryRecordDay(client, 'daily-counts', countId);
        assertPermission(actor, 'inventory:count', record.branch_id);
        const period = await inventoryDay(client, record.branch_id, record.business_date, true);

        const count = await client.query<{ id: string; branch_id: string; business_date: string; status: DailyCount['status']; created_at: string; submitted_at?: string }>(
          'SELECT id, branch_id, business_date::text, status, created_at, submitted_at FROM daily_counts WHERE id=$1 FOR UPDATE', [countId]
        );

        const old = await replay<DailyCount>(client, actor, idempotencyKey, 'DAILY_COUNT_SUBMIT', countId);

        if (old) {
          assert(old.id === countId, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        assert(!period.locked, 'PERIOD_LOCKED', 'Kỳ kiểm kê đã khóa', 409);

 assert(count.rows[0].status === 'DRAFT' || count.rows[0].status === 'REJECTED', 'CONFLICT', 'Daily count cannot be submitted in this state', 409); await client.query('UPDATE daily_counts SET status = \'SUBMITTED\', submitted_at = now() WHERE id = $1', [countId]); const lines = await client.query('SELECT ingredient_id, opening_quantity, received_quantity, theoretical_sold_quantity, theoretical_sold_status, closing_quantity, variance_quantity, unit FROM daily_count_lines WHERE daily_count_id = $1', [countId]);

 // SAFETY: The row is selected by primary key, branch scope is checked, and the mapped fields match DailyCount's persisted contract.
 const response = { id: countId, branchId: count.rows[0].branch_id, businessDate: count.rows[0].business_date, status: 'SUBMITTED', lines: lines.rows.map((line) => ({ ingredientId: line.ingredient_id, openingQuantity: Number(line.opening_quantity), receivedQuantity: Number(line.received_quantity), theoreticalSoldQuantity: line.theoretical_sold_quantity === null ? undefined : Number(line.theoretical_sold_quantity), theoreticalSoldStatus: line.theoretical_sold_status, closingQuantity: Number(line.closing_quantity), varianceQuantity: Number(line.variance_quantity), unit: line.unit })), submittedAt: new Date().toISOString(), createdAt: count.rows[0].created_at } as DailyCount; await audit(client, actor, requestId, 'DAILY_COUNT_SUBMITTED', 'DAILY_COUNT', countId, count.rows[0].branch_id); await remember(client, actor, idempotencyKey, 'DAILY_COUNT_SUBMIT', response, countId);

 return response; }); },
    async createWastage(actor, input: CreateWastageInput, requestId, idempotencyKey) { assertPermission(actor, 'inventory:count', input.branchId); assert(input.quantity > 0 && input.reason.trim().length >= 3, 'VALIDATION_ERROR', 'Wastage quantity and reason are required'); const rid = await branchRestaurant(pool, input.branchId);

 return transaction(async (client) => { const old = await replay<WastageRecord>(client, actor, idempotencyKey, 'WASTAGE_CREATE', input);

 if (old) {
   assert(old.branchId === input.branchId, 'CONFLICT', 'Idempotency key already used', 409);

   return old;
 }

 const businessDate = await businessToday(client, input.branchId);
 await requireOpenInventoryDay(client, input.branchId, businessDate);

 const measure = await stockMeasure(client, rid, input.ingredientId, input.unit, true);
 const quantity = await stockQuantity(client, input.quantity, measure.factor);
 const id = `wastage_${randomUUID()}`;

 const saved = await client.query<{ value: string }>(
   `INSERT INTO wastage_records (id, branch_id, ingredient_id, quantity, unit, reason, standard_price, value, note, business_date)
    VALUES ($1,$2,$3,$4,$5,$6,$7,round($4::numeric / $8::numeric * $7::numeric, 2),$9,$10) RETURNING value`,
   [id, input.branchId, input.ingredientId, quantity, measure.stock_unit, input.reason.trim(),
     measure.standard_cost, measure.purchase_to_stock, input.note?.trim() ?? null, businessDate]
 );

 const response: WastageRecord = { id, branchId: input.branchId, ingredientId: input.ingredientId, quantity: Number(quantity),
   unit: measure.stock_unit, reason: input.reason.trim(), standardPrice: Number(measure.standard_cost), value: Number(saved.rows[0].value),
   status: 'DRAFT', note: input.note?.trim(), createdAt: new Date().toISOString() };

 await audit(client, actor, requestId, 'WASTAGE_CREATED', 'WASTAGE', id, input.branchId); await remember(client, actor, idempotencyKey, 'WASTAGE_CREATE', response, input);

 return response; }); },
    async submitWastage(actor, wastageId, requestId, idempotencyKey) {
      return transaction(async (client) => {
        const record = await inventoryRecordDay(client, 'wastage', wastageId);
        assertPermission(actor, 'inventory:count', record.branch_id);
        const period = await inventoryDay(client, record.branch_id, record.business_date, true);

        const row = await client.query<{ id: string; branch_id: string; ingredient_id: string; quantity: NumericRow; unit: string; reason: string; standard_price: NumericRow; value: NumericRow; status: WastageRecord['status']; note?: string; created_at: string }>(
          'SELECT id, branch_id, ingredient_id, quantity, unit, reason, standard_price, value, status, note, created_at FROM wastage_records WHERE id=$1 FOR UPDATE', [wastageId]
        );

        const old = await replay<WastageRecord>(client, actor, idempotencyKey, 'WASTAGE_SUBMIT', wastageId);

        if (old) {
          assert(old.id === wastageId, 'CONFLICT', 'Idempotency key already used', 409);

          return old;
        }

        assert(!period.locked, 'PERIOD_LOCKED', 'Kỳ kiểm kê đã khóa', 409);

 assert(row.rows[0].status === 'DRAFT' || row.rows[0].status === 'REJECTED', 'CONFLICT', 'Wastage cannot be submitted in this state', 409); await client.query('UPDATE wastage_records SET status = \'SUBMITTED\' WHERE id = $1', [wastageId]);

 // SAFETY: The row is selected by primary key, branch scope is checked, and the mapped fields match WastageRecord's persisted contract.
 const value = { id: row.rows[0].id, branchId: row.rows[0].branch_id, ingredientId: row.rows[0].ingredient_id, quantity: Number(row.rows[0].quantity), unit: row.rows[0].unit, reason: row.rows[0].reason, standardPrice: Number(row.rows[0].standard_price), value: Number(row.rows[0].value), status: 'SUBMITTED', note: row.rows[0].note ?? undefined, createdAt: row.rows[0].created_at } as WastageRecord; await audit(client, actor, requestId, 'WASTAGE_SUBMITTED', 'WASTAGE', wastageId, row.rows[0].branch_id); await remember(client, actor, idempotencyKey, 'WASTAGE_SUBMIT', value, wastageId);

 return value; }); }
  };
}
