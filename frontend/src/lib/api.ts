import type { OperationalReport, PosSale, PosReview, RecipeSuggestion, Copilot, Topic } from '../features/insights/types';
import type { BillingBill, BillingBody, BillingWorkspace, Receipt, Reconciliation } from '../features/billing/types';
import type { StockDayCommand, StockDayReport } from '../features/stock-day/types';

export type ApiError = { code: string; message: string; fields?: Record<string, string | number | boolean | null> };

export type BranchMember = { userId: string; displayName: string; email: string; roles: string[] };

export type StaffAccountInput = { displayName: string; email: string; password: string; roles: string[] };

export type StockAdjustment = {
  id: string; sourceEventId: string; locationId: string; ingredientId: string; quantityDelta: number; unit: string;
  kind: 'ADJUSTMENT' | 'REVERSAL'; status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'POSTED';
  reason: string; evidence?: string; reviewReason?: string; createdBy: string; postedEventId?: string;
};

export type StockAdjustmentInput = { branchId: string; sourceEventId: string; reason: string; evidence?: string } &
  ({ kind: 'ADJUSTMENT'; direction: 'INCREASE' | 'DECREASE'; quantity: number; unit: string } | { kind: 'REVERSAL' });

export type InventoryPeriod = { branchId: string; businessDate: string; locked: boolean; reason?: string; updatedAt?: string };

export type InventoryRecordStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'LOCKED';

export type ApiEnvelope<T> = {
  data: T | null;
  meta: { requestId: string };
  error: ApiError | null;
};

export type Restaurant = {
  id: string;
  name: string;
  defaultCurrency: string;
  defaultLocale: string;
  status: 'ACTIVE' | 'INACTIVE';
};

export type Branch = {
  id: string;
  restaurantId: string;
  name: string;
  code: string;
  timezone: string;
  currency: string;
  locale: string;
  serviceHours: Record<string, { open: string; close: string }>;
  status: 'ACTIVE' | 'INACTIVE';
  areas: Area[];
};

export type Area = {
  id: string;
  branchId: string;
  name: string;
  sortOrder: number;
  status: 'ACTIVE' | 'INACTIVE';
  tables: RestaurantTable[];
};

export type RestaurantTable = {
  id: string;
  areaId: string;
  label: string;
  capacity: number;
  accessibilityTags: string[];
  status: 'READY' | 'BLOCKED' | 'MAINTENANCE' | 'INACTIVE';
};

export type WorkspaceBranch = Omit<Branch, 'areas'>;

export type SetupOverview = { restaurant: Restaurant; branches: Branch[] };

export type BranchAccess = { roles: string[]; permissions: string[] };

export type SessionUser = BranchAccess & { id: string; email: string; displayName: string; branchIds: string[]; restaurantIds: string[]; branchAccess?: Record<string, BranchAccess> };

export type LoginData = { token: string; user: SessionUser };

export type StaffProfile = { id: string; branchId: string; displayName: string; email: string; status: 'ACTIVE' | 'INACTIVE'; roleCodes: string[]; stationCodes: string[] };

export type StationAssignment = { id: string; branchId: string; staffId: string; roleCode: string; stationCode: string; status: 'ACTIVE' | 'INACTIVE'; effectiveFrom: string; effectiveTo?: string };

export type OperationalTask = { id: string; branchId: string; title: string; sourceType: string; priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'; requiredRole?: string; stationCode?: string; ownerId?: string; dueAt?: string; status: 'OPEN' | 'CLAIMED' | 'IN_PROGRESS' | 'ESCALATED' | 'RESOLVED' | 'CANCELLED'; resolutionNote?: string; escalationLevel: number; createdAt: string; updatedAt: string };

export type Shift = { id: string; branchId: string; label: string; startsAt: string; endsAt: string; status: string; assignments: { id: string; staffId: string; roleCode: string; stationCode?: string; status: string }[] };

export type StaffWorkspace = { staff: StaffProfile[]; stationAssignments: StationAssignment[]; shifts: Shift[]; tasks: OperationalTask[] };

export type Ingredient = { id: string; name: string; purchaseUnit: string; stockUnit: string; purchaseToStock: number; standardCost: number; status: string };

export type MenuCategory = { id: string; name: string; sortOrder: number; status: string };

export type MenuItem = { id: string; categoryId: string; name: string; description: string; price: number; currency: string; status: 'DRAFT' | 'PUBLISHED' | 'UNAVAILABLE' | 'INACTIVE'; allergenCodes: string[]; stationCode: 'KITCHEN' | 'BAR'; publishedVersionId?: string };

export type RecipeVersion = { id: string; menuItemId: string; version: number; status: string; stationCode: 'KITCHEN' | 'BAR'; lines: { ingredientId: string; quantity: number; unit: string; canonicalQuantity?: number }[]; publishedAt?: string };

export type UnitDefinition = { code: string; dimension: string; toBase: number; status: string };

export type Allergen = { code: string; label: string; status: string };

export type MasterDataOverview = { ingredients: Ingredient[]; suppliers: { id: string; code: string; name: string; status: string }[]; categories: MenuCategory[]; menuItems: MenuItem[]; menuVersions: { id: string; menuItemId: string; version: number; price: number; effectiveFrom: string; status: string }[]; modifierGroups: { id: string; menuItemId: string; name: string; required: boolean; options: { id: string; label: string; priceDelta: number }[] }[]; recipes: RecipeVersion[]; units: UnitDefinition[]; allergens: Allergen[] };

export type BohWorkspace = { stockLocations?: Array<{ id: string; kind: 'WAREHOUSE' | 'BRANCH'; label: string }>; purchaseOrders: { id: string; branchId: string; supplierId: string; status: string; lines: { id: string; ingredientId: string; orderedQuantity: number; receivedQuantity: number; unit: string }[]; createdAt: string; updatedAt: string }[]; receipts: { id: string; branchId: string; purchaseOrderId: string; status: string; lines: { ingredientId: string; acceptedQuantity: number; damagedQuantity: number; rejectedQuantity: number; unit: string; note?: string }[]; confirmedAt?: string; createdAt: string }[]; stockBalances: { locationId: string; locationLabel: string; locationKind: string; ingredientId: string; quantity: number; unit: string; updatedAt: string; reconciliationRequired?: boolean }[]; stockRequests: { id: string; fromLocationId: string; toLocationId: string; status: string; lines: { ingredientId: string; requestedQuantity: number; approvedQuantity?: number; shippedQuantity?: number; receivedQuantity?: number; unit: string }[]; reason: string; createdAt: string; updatedAt: string }[]; dailyCounts: { id: string; branchId: string; businessDate: string; status: InventoryRecordStatus; lines: { ingredientId: string; openingQuantity: number; receivedQuantity: number; theoreticalSoldQuantity?: number; theoreticalSoldStatus: string; closingQuantity: number; varianceQuantity: number; unit: string }[]; submittedAt?: string; createdAt: string }[]; wastage: { id: string; branchId: string; ingredientId: string; quantity: number; unit: string; reason: string; standardPrice: number; value: number; status: InventoryRecordStatus; note?: string; createdAt: string }[]; ledger: { id: string; locationId: string; ingredientId: string; quantityDelta: number; unit: string; eventType: string; sourceType: string; sourceId: string; createdAt: string }[] };

export type DashboardStockComparison = {
  branchId?: string; locationId: string; locationLabel: string; ingredientId: string; ingredientName: string;
  projectedQuantity: number; ledgerQuantity: number | null; varianceQuantity: number | null;
  unit: string; status: 'MATCHED' | 'MISMATCH' | 'UNIT_REVIEW';
};

export type DashboardReport = { asOf: string; sourceUpdatedAt: string | null; freshness: 'FRESH' | 'STALE'; branchIds: string[]; branchSummaries: { branchId: string; lowStockCount: number; openPurchaseOrders: number; pendingStockRequests: number; incompleteTheoryCount: number; sourceCount: number }[]; summary: { stockValue: { value: number; unit: string; sourceCount: number }; lowStockCount: { value: number; unit: string; sourceCount: number }; openPurchaseOrders: { value: number; unit: string; sourceCount: number }; pendingStockRequests: { value: number; unit: string; sourceCount: number }; varianceValue: { value: number; unit: string; sourceCount: number }; wastageValue: { value: number; unit: string; sourceCount: number }; pendingWastage?: { value: number; unit: string; sourceCount: number }; incompleteTheoryCount: { value: number; unit: string; sourceCount: number } }; lowStock: { locationId: string; ingredientId: string; quantity: number; reorderPoint: number; unit: string; status: 'LOW' | 'OUT' }[]; discrepancies: DashboardStockComparison[]; wastageBreakdown: { key: string; value: number; sourceCount: number }[]; audit: { id: string; branchId?: string; actorId?: string; action: string; entityType: string; entityId: string; requestId: string; reason?: string; occurredAt: string }[] };

export type InventoryVarianceCount = {
  ingredientId: string; ingredient: string; unit: string;
  status: 'MISMATCH' | 'MATCHED' | 'UNIT_REVIEW' | 'INCOMPLETE_THEORY' | 'INCOMPLETE_MOVEMENTS'; missingTheory: boolean;
  source: 'STOCK_DAY' | 'DAILY_COUNT'; sourceId: string; sourceStatus: string;
  opening: string; movement: string | null; usage: string | null; waste: string | null;
  closing: string; variance: string | null; openedAt: string | null; closedAt: string | null;
};

type InventoryVarianceScope = { branchId: string; day: string; localDay: string; timezone: string; asOf: string };

export type InventoryVarianceReport = InventoryVarianceScope & { items: InventoryVarianceCount[] };

type InventorySource = { id: string; unit: string; occurredAt: string };

export type InventoryVarianceDetail = InventoryVarianceScope & {
  ingredientId: string; ingredient: string; location: string | null; from: string; to: string; count: InventoryVarianceCount | null;
  page: number; hasMore: boolean;
  receipts: (InventorySource & { purchaseOrderId: string; supplier: string; status: string; accepted: string; damaged: string; rejected: string; note: string | null })[];
  transfers: (InventorySource & { from: string; to: string; status: string; requested: string; shipped: string | null; received: string | null; reason: string })[];
  waste: (InventorySource & { status: string; quantity: string; reason: string; note: string | null })[];
  recipes: (InventorySource & { version: number; dish: string; quantityPerItem: string; portions: string; theoreticalUsage: string })[];
  movements: (InventorySource & { kind: string; sourceType: string; sourceId: string; location: string; quantity: string })[];
};

export type FrontDoorStatus = { branchId: string; operatingState: 'OPEN' | 'PAUSED' | 'FULL' | 'CLOSED'; availableTables: number; queueSize: number; queueCapacity: number; estimatedWait: { min: number; max: number; unit: 'MINUTES' }; asOf: string; confidence: 'HIGH' | 'MEDIUM' | 'LOW'; limitations: string[] };

export type QuickMenuSettings = {
  nameVi: string; nameEn: string; prepMinMinutes: number; prepMaxMinutes: number; enabled: boolean; version: number;
};

export type GuestQuickMenuItem = Pick<QuickMenuSettings, 'nameVi' | 'nameEn' | 'prepMinMinutes' | 'prepMaxMinutes'> & {
  menuItemId: string; price: string; currency: string;
};

export type GuestQuickMenu = { branchId: string; items: GuestQuickMenuItem[]; asOf: string };

export type QuickMenuConfiguration = { branchId: string; items: Array<{
  menuItemId: string; catalogName: string; published: boolean; soldOut: boolean; settings: QuickMenuSettings | null;
}> };

export type QueueEntry = { id: string; branchId: string; queueCode: string; accessToken: string; status: 'WAITING' | 'CALLED' | 'SEATED' | 'LEFT' | 'CANCELLED' | 'EXPIRED'; partySize: number; timeBudgetMinutes: number; language: 'vi' | 'en'; nickname?: string; notificationOptIn: boolean; createdAt: string; calledAt?: string; completedAt?: string };

export type Reservation = { id: string; branchId: string; status: 'HELD' | 'CONFIRMED' | 'ARRIVED' | 'CANCELLED' | 'NO_SHOW' | 'EXPIRED'; partySize: number; reservedFor: string; durationMinutes: number; holdUntil?: string; language: 'vi' | 'en'; nickname?: string; createdAt: string; updatedAt: string };

export type FloorTable = { id: string; areaId: string; label: string; capacity: number; accessibilityTags: string[]; status: 'READY' | 'HELD' | 'BLOCKED' | 'MAINTENANCE' | 'INACTIVE' | 'IN_USE' | 'WAITING_CLEANING' | 'CLEANING' };

export type FloorSession = { id: string; branchId: string; tableId: string; partySize: number; status: 'ACTIVE' | 'CLOSED'; sourceType: 'WALK_IN' | 'QUEUE' | 'RESERVATION'; sourceId?: string; openedAt: string };

export type FloorCleaning = { id: string; branchId: string; tableId: string; status: 'OPEN' | 'CLAIMED' | 'COMPLETE'; priority: 'NORMAL' | 'HIGH'; createdAt: string };

export type FloorBoard = { tables: FloorTable[]; sessions: FloorSession[]; cleaningTasks: FloorCleaning[]; asOf: string };

export type SessionOrder = { id: string; branchId: string; serviceSessionId: string; status: 'DRAFT' | 'SENT' | 'CANCELLED'; roundNumber: number; coursePolicy: 'AS_READY' | 'SERVE_TOGETHER'; lines: Array<{ menuItemId: string; quantity: number; modifierOptionIds?: string[]; allergenNote?: string; guestNote?: string; itemName: string; unitPrice: number; currency: string; stationCode: 'KITCHEN' | 'BAR' }> };

export type GuestTableMenu = { branchId: string; tableId: string; tableLabel: string; serviceSessionId: string; items: Array<{ id: string; name: string; description: string; price: number; currency: string; allergenCodes: string[]; stationCode: 'KITCHEN' | 'BAR'; available: boolean }> };

export type MenuAvailabilityCommand = 'suspend' | 'resume' | 'dismiss';

export type BranchMenuAvailability = {
  unavailableItemIds: string[];
  canManage: boolean;
  items: Array<{ menuItemId: string; itemName: string; stationCode: StationCode; status: 'PENDING' | 'SOLD_OUT'; ticketId: string; reason: string; updatedAt: string }>;
  postSendRejection: { rejected: number; sent: number } | null;
  asOf: string;
};

export type FohRequest = { id: string; branchId: string; serviceSessionId: string; status: 'SUBMITTED' | 'ACKNOWLEDGED' | 'REJECTED' | 'COMPLETED'; lines: Array<{ menuItemId: string; quantity: number; modifierOptionIds?: string[]; allergenNote?: string; guestNote?: string }>; orderId?: string; createdAt: string };

export type StationCode = 'KITCHEN' | 'BAR';

export type TicketStatus = 'NEW' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'PICKED_UP' | 'SERVED' | 'DELAYED' | 'REJECTED' | 'CANCELLED';

export type StationTicket = {
  id: string;
  orderId: string;
  branchId: string;
  stationCode: StationCode;
  status: TicketStatus;
  tableLabel: string;
  roundNumber: number;
  coursePolicy: 'AS_READY' | 'SERVE_TOGETHER';
  lines: Array<{ menuItemId: string; itemName: string; quantity: number; modifierOptionIds?: string[]; modifierLabels?: string[]; allergenNote?: string; guestNote?: string; stationCode: StationCode }>;
  createdAt: string;
  readyAt?: string;
  waitingFor?: StationCode[];
  handover?: { recipientId: string; recipientName: string; at: string; reason: string };
  shortage?: { lineIndex: number; quantity: number; reason: string; at: string };
  acceptedAt?: string;
  preparedAt?: string;
  pickedUpAt?: string;
  servedAt?: string;
  delayedAt?: string;
  delayReason?: string;
  rejectedAt?: string;
  rejectReason?: string;
};

export type GuestRoundStatus = 'PREPARING' | 'READY' | 'SERVED' | 'NEEDS_ASSISTANCE';

export type GuestServiceStatus = { asOf: string; rounds: Array<{ number: number; status: GuestRoundStatus }> };

export type StationCommand = 'accept' | 'start' | 'ready' | 'delay' | 'reject' | 'shortage' | 'handover' | 'pick-up' | 'serve';

export type ShiftIncident = {
  id: string; kind: 'TICKET_DELAY' | 'TICKET_SHORTAGE' | 'QR_REQUEST' | 'CLEANING' | 'STOCK_ALERT';
  sourceId: string; targetId: string; station: 'KITCHEN' | 'BAR' | null;
  location: string; detail: string | null; owner: string | null; occurredAt: string; acknowledgedAt: string | null;
};

export type ShiftIncidents = { asOf: string; truncated: boolean; items: ShiftIncident[] };

export type StationCommandDetails = { reason: string; recipientId?: string; lineIndex?: number; quantity?: number };

export class ApiRequestError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export function createApiClient(baseUrl: string, onUnauthorized?: (token: string) => void) {
  const root = baseUrl.replace(/\/$/, '');

  async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Chưa có kết nối. Vui lòng thử lại khi có mạng.');
    }

    const headers = new Headers(options.headers);

    if (options.body != null) headers.set('Content-Type', 'application/json');

    if (token) headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(`${root}${path}`, {
      signal: AbortSignal.timeout(10000),
      ...options,
      headers
    });

    if (response.status === 401 && token && path !== '/v1/auth/logout') onUnauthorized?.(token);

    // SAFETY: The backend contract always returns an ApiEnvelope JSON response, including errors.
    const envelope = (await response.json()) as ApiEnvelope<T>;

    if (!response.ok || envelope.error) {
      const error = new ApiRequestError(envelope.error?.message ?? `Request failed with status ${response.status}`, response.status);

      if (path === '/v1/guest/table-status' && response.status === 401) error.name = 'GuestQrUnavailable';
      throw error;
    }

    if (envelope.data === null) throw new Error('The API returned no data');

    return envelope.data;
  }

  return {
    shiftIncidents: (token: string, branchId: string) => request<ShiftIncidents>(`/v1/branches/${encodeURIComponent(branchId)}/shift-incidents`, {}, token),
    acknowledgeShiftIncident: (token: string, branchId: string, id: string, key: string) =>
      request<{ id: string; acknowledged: boolean }>(`/v1/branches/${encodeURIComponent(branchId)}/shift-incidents/${encodeURIComponent(id)}/acknowledge`, {
        method: 'POST', headers: { 'Idempotency-Key': key }
      }, token),
    operationalReport: (token: string, branchId: string, day?: string, shiftId?: string, exportFile = false) => {
      const query = new URLSearchParams();

      if (day) query.set('day', day);

      if (shiftId) query.set('shiftId', shiftId);

      return request<OperationalReport>(`/v1/branches/${encodeURIComponent(branchId)}/operational-report${exportFile ? '/export' : ''}?${query}`, {}, token);
    },
    posReview: (token: string, branchId: string) => request<PosReview[]>(`/v1/branches/${encodeURIComponent(branchId)}/integrations/pos/review`, {}, token),
    stagePosSale: (token: string, branchId: string, sale: PosSale, key: string) => request<PosReview>(
      `/v1/branches/${encodeURIComponent(branchId)}/integrations/pos/review`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(sale) }, token),
    replayPosSale: (token: string, branchId: string, id: string, recipeVersionId: string, key: string) => request<PosReview>(
      `/v1/branches/${encodeURIComponent(branchId)}/integrations/pos/review/${encodeURIComponent(id)}/replay`,
      { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ recipeVersionId }) }, token),
    copilot: (token: string, branchId: string, day: string, topic: Topic) => request<Copilot>(
      '/v1/ai/copilot/query', { method: 'POST', body: JSON.stringify({ branchId, day, topic }) }, token),
    recipeSuggestion: (token: string, branchId: string, menuItemId: string, text: string) => request<RecipeSuggestion>(
      '/v1/ai/recipes/suggest', { method: 'POST', body: JSON.stringify({ branchId, menuItemId, text }) }, token),
    notificationDevice: (auth: string, branchId: string) =>
      request<{ enabled: boolean; registered: boolean }>(`/v1/branches/${encodeURIComponent(branchId)}/notification-device`, {}, auth),
    saveNotificationDevice: (auth: string, branchId: string, platform: 'ios' | 'android', token: string) =>
      request<{ enabled: boolean; registered: boolean }>(`/v1/branches/${encodeURIComponent(branchId)}/notification-device`,
        { method: 'PUT', body: JSON.stringify({ platform, token }) }, auth),
    removeNotificationDevice: (auth: string, branchId: string) =>
      request<{ enabled: boolean; registered: boolean }>(`/v1/branches/${encodeURIComponent(branchId)}/notification-device`,
        { method: 'DELETE' }, auth),
    billingWorkspace: (token: string, branchId: string) => request<BillingWorkspace>(`/v1/branches/${encodeURIComponent(branchId)}/billing`, {}, token),
    billingBill: (token: string, id: string) => request<BillingBill>(`/v1/bills/${encodeURIComponent(id)}`, {}, token),
    billingReceipt: (token: string, id: string) => request<Receipt>(`/v1/bills/${encodeURIComponent(id)}/receipt`, {}, token),
    billingReport: (token: string, branchId: string, day: string, shiftId?: string) => {
      const query = new URLSearchParams({ day });

      if (shiftId) query.set('shiftId', shiftId);

      return request<Reconciliation>(`/v1/branches/${encodeURIComponent(branchId)}/end-of-day/reconciliation?${query}`, {}, token);
    },
    billingCommand: (token: string, path: string, key: string, body?: BillingBody) => request<{ id?: string; status?: string; reference?: string }>(
      `/v1/${path}`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: body ? JSON.stringify(body) : undefined }, token),
    login: (email: string, password: string) => request<LoginData>('/v1/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
    logout: (token: string) => request<{ revoked: boolean }>('/v1/auth/logout', { method: 'POST' }, token),
    me: async (token: string) => (await request<{ user: SessionUser }>('/v1/auth/me', {}, token)).user,
    workspaceContext: (token: string) => request<{ user: SessionUser; branches: WorkspaceBranch[] }>('/v1/workspace/context', {}, token),
    branchSetup: (token: string, branchId: string) => request<Branch>(`/v1/branches/${encodeURIComponent(branchId)}/setup`, {}, token),
    branchMembers: (token: string, branchId: string) =>
      request<BranchMember[]>(`/v1/branches/${encodeURIComponent(branchId)}/memberships`, {}, token),
    membershipCommand: (token: string, branchId: string, action: string, key: string, input: { email?: string; roles?: string[]; reason?: string }) =>
      request<unknown>(`/v1/branches/${encodeURIComponent(branchId)}/memberships/${action}`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }, token),
    createStaffAccount: (token: string, branchId: string, input: StaffAccountInput, key: string) =>
      request<BranchMember>(`/v1/branches/${encodeURIComponent(branchId)}/accounts`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }, token),
    deactivateStaffAccount: (token: string, branchId: string, userId: string, reason: string, key: string) =>
      request<{ userId: string; active: false }>(`/v1/branches/${encodeURIComponent(branchId)}/accounts/${encodeURIComponent(userId)}/deactivate`,
        { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token),
    overview: (token: string) => request<SetupOverview>('/v1/setup/overview', {}, token),
    floorBoard: (token: string, branchId: string) => request<FloorBoard>(`/v1/branches/${encodeURIComponent(branchId)}/floor`, {}, token),
    holdTable: (token: string, input: { branchId: string; tableId: string; partySize: number; minutes: number }) => request<{ id: string; tableId: string; expiresAt: string }>('/v1/table-holds', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(input) }, token),
    seatTable: (token: string, input: { branchId: string; tableId: string; partySize: number; sourceType: 'WALK_IN' | 'QUEUE' | 'RESERVATION'; sourceId?: string }) => request<FloorSession>('/v1/service-sessions', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(input) }, token),
    vacateSession: (token: string, sessionId: string) => request<FloorCleaning>(`/v1/service-sessions/${encodeURIComponent(sessionId)}/vacate`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }, token),
    transferSession: (token: string, sessionId: string, tableId: string) => request<FloorSession>(`/v1/service-sessions/${encodeURIComponent(sessionId)}/transfer`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ tableId }) }, token),
    mergeSession: (token: string, sessionId: string, input: { targetSessionId: string; reason: string }, key: string) =>
      request<FloorSession>(`/v1/service-sessions/${encodeURIComponent(sessionId)}/merge`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }, token),
    claimCleaning: (token: string, taskId: string) => request<FloorCleaning>(`/v1/cleaning-tasks/${encodeURIComponent(taskId)}/claim`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }, token),
    completeCleaning: (token: string, taskId: string) => request<FloorCleaning>(`/v1/cleaning-tasks/${encodeURIComponent(taskId)}/complete`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }, token),
    issueTableQr: (token: string, tableId: string) => request<{ token: string; expiresAt: string }>(`/v1/tables/${encodeURIComponent(tableId)}/qr-token`, { method: 'POST' }, token),
    changeTableQr: (token: string, tableId: string, action: 'rotate' | 'revoke', reason: string, key: string) =>
      request<{ token?: string; expiresAt?: string; revoked: boolean }>(`/v1/tables/${encodeURIComponent(tableId)}/token/${action}`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token),
    createOrderDraft: (token: string, sessionId: string, input: { branchId: string; coursePolicy: 'AS_READY' | 'SERVE_TOGETHER'; lines: Array<{ menuItemId: string; quantity: number; modifierOptionIds?: string[]; allergenNote?: string; guestNote?: string }> }) => request<SessionOrder>(`/v1/service-sessions/${encodeURIComponent(sessionId)}/orders`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(input) }, token),
    updateOrderDraft: (token: string, orderId: string, input: { coursePolicy: 'AS_READY' | 'SERVE_TOGETHER'; lines: Array<{ menuItemId: string; quantity: number; modifierOptionIds?: string[]; allergenNote?: string; guestNote?: string }> }) => request<SessionOrder>(`/v1/orders/${encodeURIComponent(orderId)}`, { method: 'PATCH', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(input) }, token),
    sendOrder: (token: string, orderId: string) => request<SessionOrder>(`/v1/orders/${encodeURIComponent(orderId)}/send`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }, token),
    guestServiceStatus: (tableToken: string) => request<GuestServiceStatus>('/v1/guest/table-status', { headers: { 'X-Table-Token': tableToken } }),
    guestTableMenu: (tableToken: string) => request<GuestTableMenu>('/v1/guest/table-menu', { headers: { 'X-Table-Token': tableToken } }),
    submitGuestTableRequest: (tableToken: string, lines: FohRequest['lines'], key: string = crypto.randomUUID()) => request<FohRequest>('/v1/guest/table-requests', { method: 'POST', headers: { 'X-Table-Token': tableToken, 'Idempotency-Key': key }, body: JSON.stringify({ lines }) }),
    fohRequests: (token: string, branchId: string) => request<FohRequest[]>(`/v1/foh/requests?branchId=${encodeURIComponent(branchId)}`, {}, token),
    commandFohRequest: (token: string, requestId: string, command: 'acknowledge' | 'reject' | 'complete') => request<FohRequest>(`/v1/foh/requests/${encodeURIComponent(requestId)}/${command}`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }, token),
    menuAvailability: (token: string, branchId: string) => request<BranchMenuAvailability>(`/v1/branches/${encodeURIComponent(branchId)}/menu-availability`, {}, token),
    commandMenuAvailability: (token: string, branchId: string, menuItemId: string, command: MenuAvailabilityCommand, reason: string, key: string) =>
      request<{ status: 'SOLD_OUT' | 'AVAILABLE' }>(`/v1/branches/${encodeURIComponent(branchId)}/menu-availability/${encodeURIComponent(menuItemId)}/${command}`,
        { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token),
    stationTickets: (token: string, station: StationCode, branchId: string, status?: TicketStatus) => request<StationTicket[]>(`/v1/stations/${encodeURIComponent(station)}/tickets?branchId=${encodeURIComponent(branchId)}${status ? `&status=${encodeURIComponent(status)}` : ''}`, {}, token),
    servingQueue: (token: string, branchId: string) => request<StationTicket[]>(`/v1/branches/${encodeURIComponent(branchId)}/serving-queue`, {}, token),
    stationRecipients: (token: string, station: StationCode, branchId: string) => request<Array<{ id: string; name: string }>>(`/v1/stations/${station}/recipients?branchId=${encodeURIComponent(branchId)}`, {}, token),
    commandTicket: (token: string, ticketId: string, command: StationCommand, details?: StationCommandDetails, key = crypto.randomUUID().toString()) =>
      request<StationTicket>(`/v1/tickets/${encodeURIComponent(ticketId)}/${command}`, {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: details ? JSON.stringify(details) : undefined
      }, token),
    operationsWorkspace: (token: string, branchId: string) => request<StaffWorkspace>(`/v1/operations/workspace?branchId=${encodeURIComponent(branchId)}`, {}, token),
    masterData: (token: string, branchId: string) => request<MasterDataOverview>(`/v1/master-data/overview?branchId=${encodeURIComponent(branchId)}`, {}, token),
    createTask: (token: string, input: { branchId: string; title: string; sourceType: string; priority?: string }) => request<OperationalTask>('/v1/operational-tasks', { method: 'POST', body: JSON.stringify(input) }, token),
    createStaff: (token: string, input: { branchId: string; displayName: string; email: string; roleCodes: string[]; stationAssignments?: { roleCode: string; stationCode: string }[] }) => request<StaffProfile>('/v1/staff', { method: 'POST', body: JSON.stringify(input) }, token),
    createShift: (token: string, input: { branchId: string; label: string; startsAt: string; endsAt: string }) => request<Shift>(`/v1/shifts`, { method: 'POST', body: JSON.stringify(input) }, token),
    openShift: (token: string, shiftId: string) => request<Pick<Shift, 'id' | 'status'>>(
      `/v1/shifts/${encodeURIComponent(shiftId)}/open`, { method: 'POST' }, token
    ),
    assignShift: (token: string, shiftId: string, input: { staffId: string; roleCode: string; stationCode?: string }) => request<Shift['assignments'][number]>(`/v1/shifts/${shiftId}/assignments`, { method: 'POST', body: JSON.stringify(input) }, token),
    createArea: (token: string, branchId: string, input: { name: string; sortOrder?: number }) => request<Area>(`/v1/branches/${branchId}/areas`, { method: 'POST', body: JSON.stringify(input) }, token),
    createTable: (token: string, areaId: string, input: { label: string; capacity: number; accessibilityTags?: string[] }) => request<RestaurantTable>(`/v1/areas/${areaId}/tables`, { method: 'POST', body: JSON.stringify(input) }, token),
    commandTask: (token: string, taskId: string, command: 'claim' | 'route' | 'resolve' | 'escalate' | 'handover', body: { note?: string; ownerId?: string; stationCode?: string } = {}) => request<OperationalTask>(`/v1/operational-tasks/${taskId}/${command}`, { method: 'POST', body: JSON.stringify(body) }, token),
    createIngredient: (token: string, input: Omit<Ingredient, 'id' | 'status'>) => request<Ingredient>('/v1/ingredients', { method: 'POST', body: JSON.stringify(input) }, token),
    createMenuItem: (token: string, input: { categoryId: string; name: string; description?: string; price: number; currency?: string; allergenCodes?: string[]; stationCode: 'KITCHEN' | 'BAR' }) => request<MenuItem>('/v1/menu/items', { method: 'POST', body: JSON.stringify(input) }, token),
    publishMenuItem: (token: string, menuItemId: string) => request<MenuItem>(`/v1/menu/items/${menuItemId}/publish`, { method: 'POST' }, token),
    createMenuVersion: (token: string, input: { menuItemId: string; price: number; effectiveFrom: string }) => request<MasterDataOverview['menuVersions'][number]>('/v1/menu/versions', { method: 'POST', body: JSON.stringify(input) }, token),
    createModifierGroup: (token: string, input: { menuItemId: string; name: string; required?: boolean; options: { label: string; priceDelta?: number }[] }) => request<MasterDataOverview['modifierGroups'][number]>('/v1/menu/modifier-groups', { method: 'POST', body: JSON.stringify(input) }, token),
    setMenuItemAllergens: (token: string, menuItemId: string, allergenCodes: string[]) => request<MenuItem>(`/v1/menu/items/${menuItemId}/allergens`, { method: 'POST', body: JSON.stringify({ allergenCodes }) }, token),
    setMenuItemAvailability: (token: string, menuItemId: string, input: { status: 'PUBLISHED' | 'UNAVAILABLE' | 'INACTIVE'; reason?: string }) => request<MenuItem>(`/v1/menu/items/${menuItemId}/availability`, { method: 'POST', body: JSON.stringify(input) }, token),
    createRecipe: (token: string, input: { menuItemId: string; stationCode: 'KITCHEN' | 'BAR'; lines: { ingredientId: string; quantity: number; unit: string }[] }) => request<RecipeVersion>('/v1/recipes', { method: 'POST', body: JSON.stringify(input) }, token),
    publishRecipe: (token: string, recipeId: string) => request<RecipeVersion>(`/v1/recipes/${recipeId}/publish`, { method: 'POST' }, token),
    bohWorkspace: (token: string, branchId: string) => request<BohWorkspace>(`/v1/boh/workspace?branchId=${encodeURIComponent(branchId)}`, {}, token),
    stockDay: (token: string, branchId: string, date?: string) =>
      request<StockDayReport>(`/v1/branches/${encodeURIComponent(branchId)}/stock-day${date ? `?date=${encodeURIComponent(date)}` : ''}`, {}, token),
    stockDayIncidentForm: (token: string, branchId: string) =>
      request<{ date: string; locked: boolean; ingredients: Array<{ ingredientId: string; name: string; unit: string }> }>(
        `/v1/branches/${encodeURIComponent(branchId)}/stock-day/incident-form`, {}, token),
    commandStockDay: (token: string, branchId: string, { action, ...body }: StockDayCommand, key: string) =>
      request<{ id: string }>(`/v1/branches/${encodeURIComponent(branchId)}/stock-day/${action}`,
        { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body) }, token),
    dashboardSummary: (token: string, branchIds: string[]) => request<DashboardReport>(`/v1/dashboard/summary?branchIds=${encodeURIComponent(branchIds.join(','))}`, {}, token),
    inventoryVariance: (token: string, branchId: string, day?: string) => request<InventoryVarianceReport>(
      `/v1/branches/${encodeURIComponent(branchId)}/inventory-variance${day ? `?day=${encodeURIComponent(day)}` : ''}`, {}, token),
    inventoryVarianceDetail: (token: string, branchId: string, ingredientId: string, options: { day?: string; locationId?: string; page: number }) => {
      const query = new URLSearchParams({ page: String(options.page) });

      if (options.day) query.set('day', options.day);

      if (options.locationId) query.set('locationId', options.locationId);

      return request<InventoryVarianceDetail>(`/v1/branches/${encodeURIComponent(branchId)}/inventory-variance/${encodeURIComponent(ingredientId)}?${query}`, {}, token);
    },
    frontDoorStatus: (branchId: string) => request<FrontDoorStatus>(`/v1/guest/front-door/status?branchId=${encodeURIComponent(branchId)}`),
    guestQuickMenu: (branchId: string) => request<GuestQuickMenu>(`/v1/guest/front-door/quick-menu?branchId=${encodeURIComponent(branchId)}`),
    quickMenuConfiguration: (token: string, branchId: string) =>
      request<QuickMenuConfiguration>(`/v1/branches/${encodeURIComponent(branchId)}/quick-menu`, {}, token),
    saveQuickMenuSettings: (token: string, branchId: string, menuItemId: string, input: QuickMenuSettings, key: string) =>
      request<QuickMenuSettings>(`/v1/branches/${encodeURIComponent(branchId)}/quick-menu/${encodeURIComponent(menuItemId)}/save`, {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input)
      }, token),
    joinQueue: (input: { branchId: string; partySize: number; timeBudgetMinutes: number; language: 'vi' | 'en'; nickname?: string; notificationOptIn?: boolean; contact?: string }, idempotencyKey: string) => request<QueueEntry>('/v1/guest/queues', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }),
    guestQueue: (queueId: string, accessToken: string) => request<QueueEntry>(`/v1/guest/queues/${encodeURIComponent(queueId)}`, { headers: { 'X-Queue-Access-Token': accessToken } }),
    leaveQueue: (queueId: string, accessToken: string, idempotencyKey: string) => request<QueueEntry>(`/v1/guest/queues/${encodeURIComponent(queueId)}/leave`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey, 'X-Queue-Access-Token': accessToken } }),
    fohQueue: (token: string, branchId: string) => request<QueueEntry[]>(`/v1/foh/queues?branchId=${encodeURIComponent(branchId)}`, {}, token),
    commandQueue: (token: string, queueId: string, command: 'call' | 'seat' | 'cancel' | 'expire', reason?: string) => request<QueueEntry>(`/v1/foh/queues/${encodeURIComponent(queueId)}/${command}`, { method: 'POST', body: JSON.stringify({ reason }) }, token),
    reservations: (token: string, branchId: string, date?: string) => request<Reservation[]>(`/v1/reservations?branchId=${encodeURIComponent(branchId)}${date ? `&date=${encodeURIComponent(date)}` : ''}`, {}, token),
    commandReservation: (token: string, reservationId: string, command: 'confirm' | 'arrive' | 'no-show') => request<Reservation>(`/v1/reservations/${encodeURIComponent(reservationId)}/${command}`, { method: 'POST', headers: { 'Idempotency-Key': `reservation-${command}-${reservationId}-${crypto.randomUUID()}` } }, token),
    rescheduleReservation: (token: string, reservationId: string, input: { reservedFor: string; durationMinutes: number; reason: string }, key: string) =>
      request<Reservation>(`/v1/reservations/${encodeURIComponent(reservationId)}/reschedule`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }, token),
    createPurchaseOrder: (token: string, input: { branchId: string; supplierId: string; lines: { ingredientId: string; orderedQuantity: number; unit: string }[] }, idempotencyKey: string) => request<BohWorkspace['purchaseOrders'][number]>('/v1/purchase-orders', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }, token),
    commandPurchaseOrder: (token: string, purchaseOrderId: string, command: 'send' | 'cancel', idempotencyKey: string) => request<BohWorkspace['purchaseOrders'][number]>(`/v1/purchase-orders/${purchaseOrderId}/${command}`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey } }, token),
    confirmGoodsReceipt: (token: string, input: { branchId: string; purchaseOrderId: string; lines: { ingredientId: string; acceptedQuantity: number; damagedQuantity: number; rejectedQuantity: number; unit: string; note?: string }[] }, idempotencyKey: string) => request<BohWorkspace['receipts'][number]>('/v1/goods-receipts/confirm', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }, token),
    createStockRequest: (token: string, input: { fromLocationId: string; toLocationId: string; reason: string; lines: { ingredientId: string; requestedQuantity: number; unit: string }[] }, idempotencyKey: string) => request<BohWorkspace['stockRequests'][number]>('/v1/stock-requests', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }, token),
    commandStockRequest: (token: string, requestId: string, command: 'approve' | 'reject' | 'ship' | 'accept', idempotencyKey: string, reason?: string) => request<BohWorkspace['stockRequests'][number]>(`/v1/stock-requests/${requestId}/${command}`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ reason }) }, token),
    createDailyCount: (token: string, input: { branchId: string; businessDate: string; lines: { ingredientId: string; openingQuantity: number; receivedQuantity: number; theoreticalSoldQuantity?: number; closingQuantity: number; unit: string }[] }, idempotencyKey: string) => request<BohWorkspace['dailyCounts'][number]>('/v1/daily-counts', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }, token),
    submitDailyCount: (token: string, countId: string, idempotencyKey: string) => request<BohWorkspace['dailyCounts'][number]>(`/v1/daily-counts/${countId}/submit`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey } }, token),
    createWastage: (token: string, input: { branchId: string; ingredientId: string; quantity: number; unit: string; reason: string; note?: string }, idempotencyKey: string) => request<BohWorkspace['wastage'][number]>('/v1/wastage', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input) }, token),
    submitWastage: (token: string, wastageId: string, idempotencyKey: string) => request<BohWorkspace['wastage'][number]>(`/v1/wastage/${wastageId}/submit`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey } }, token),
    reviewInventoryRecord: (token: string, kind: 'daily-counts' | 'wastage', id: string, action: 'approve' | 'reject', key: string, reason?: string) =>
      request<{ id: string; status: string }>(`/v1/${kind}/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token),
    inventoryPeriod: (token: string, branchId: string, date: string) =>
      request<InventoryPeriod>(`/v1/branches/${encodeURIComponent(branchId)}/inventory-periods/${encodeURIComponent(date)}`, {}, token),
    changeInventoryPeriod: (token: string, branchId: string, date: string, action: 'lock' | 'reopen', reason: string, key: string) =>
      request<InventoryPeriod>(`/v1/branches/${encodeURIComponent(branchId)}/inventory-periods/${encodeURIComponent(date)}/${action}`,
        { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token),
    stockAdjustments: (token: string, branchId: string) => request<StockAdjustment[]>(`/v1/stock-adjustments?branchId=${encodeURIComponent(branchId)}`, {}, token),
    createStockAdjustment: (token: string, input: StockAdjustmentInput, key: string) =>
      request<StockAdjustment>('/v1/stock-adjustments', { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }, token),
    commandStockAdjustment: (token: string, id: string, action: 'submit' | 'approve' | 'reject' | 'post', key: string, reason?: string) =>
      request<StockAdjustment>(`/v1/stock-adjustments/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }) }, token)
  };
}
