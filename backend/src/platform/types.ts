export type RoleCode = 'OWNER' | 'ADMIN' | 'MANAGER' | 'HOST' | 'SERVER' | 'KITCHEN' | 'BAR' | 'CASHIER' | 'PURCHASING' | 'WAREHOUSE';

export type Actor = {
  id: string;
  email: string;
  displayName: string;
  roles: RoleCode[];
  permissions: string[];
  branchIds: string[];
  restaurantIds: string[];
  branchAccess?: Record<string, BranchAccess>;
};

export type BranchAccess = { roles: RoleCode[]; permissions: string[] };

export type BranchMember = { userId: string; displayName: string; email: string; roles: RoleCode[] };

export type MembershipCommand =
  | { action: 'grant'; email: string; roles: RoleCode[]; reason: string }
  | { action: 'revoke'; userId: string; reason: string };

export type CreateStaffAccount = { displayName: string; email: string; password: string; roles: RoleCode[] };

export type AuthenticatedUser = Actor & { sessionId: string };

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
};

export type Area = {
  id: string;
  branchId: string;
  name: string;
  sortOrder: number;
  status: 'ACTIVE' | 'INACTIVE';
};

export type RestaurantTable = {
  id: string;
  areaId: string;
  label: string;
  capacity: number;
  accessibilityTags: string[];
  status: 'READY' | 'BLOCKED' | 'MAINTENANCE' | 'INACTIVE';
};

export type SetupOverview = {
  restaurant: Restaurant;
  branches: Array<Branch & { areas: Array<Area & { tables: RestaurantTable[] }> }>;
};

export type PlatformRepository = {
  authenticate(email: string, password: string): Promise<Actor | null>;
  findActor(userId: string): Promise<Actor | null>;
  isSessionRevoked(sessionId: string): Promise<boolean>;
  revokeSession(sessionId: string, actor: Actor, requestId: string): Promise<void>;
  listWorkspaceBranches(actor: Actor): Promise<Branch[]>;
  getSetupOverview(actor: Actor): Promise<SetupOverview>;
  setBranchRoles?(actor: Actor, branchId: string, userId: string, roles: RoleCode[], requestId: string): Promise<BranchAccess>;
  listBranchMembers?(actor: Actor, branchId: string): Promise<BranchMember[]>;
  changeBranchMembership?(actor: Actor, branchId: string, input: MembershipCommand, key: string, requestId: string): Promise<{ userId: string; active: boolean }>;
  createStaffAccount?(actor: Actor, branchId: string, input: CreateStaffAccount, key: string, requestId: string): Promise<BranchMember>;
  deactivateStaffAccount?(actor: Actor, branchId: string, userId: string, reason: string, key: string, requestId: string): Promise<{ userId: string; active: false }>;
  getBranchSetup(actor: Actor, branchId: string): Promise<SetupOverview['branches'][number]>;
  createRestaurant(actor: Actor, input: CreateRestaurantInput, requestId: string): Promise<Restaurant>;
  createBranch(actor: Actor, restaurantId: string, input: CreateBranchInput, requestId: string): Promise<Branch>;
  updateBranch(actor: Actor, branchId: string, input: UpdateBranchInput, requestId: string): Promise<Branch>;
  createArea(actor: Actor, branchId: string, input: CreateAreaInput, requestId: string): Promise<Area>;
  createTable(actor: Actor, areaId: string, input: CreateTableInput, requestId: string): Promise<RestaurantTable>;
  getAuditLogs(actor: Actor, filters?: { branchId?: string; entityType?: string; action?: string; limit?: number }): Promise<AuditLogRecord[]>;
};

export type AuditLogRecord = {
  id: string;
  branchId?: string;
  actorId?: string;
  action: string;
  entityType: string;
  entityId: string;
  requestId: string;
  reason?: string;
  occurredAt: string;
};

export type CreateRestaurantInput = {
  name: string;
  defaultCurrency?: string;
  defaultLocale?: string;
};

export type CreateBranchInput = {
  name: string;
  code: string;
  timezone?: string;
  currency?: string;
  locale?: string;
  serviceHours?: Branch['serviceHours'];
};

export type UpdateBranchInput = Partial<Omit<CreateBranchInput, 'code'>> & { status?: Branch['status'] };

export type CreateAreaInput = { name: string; sortOrder?: number };

export type CreateTableInput = {
  label: string;
  capacity: number;
  accessibilityTags?: string[];
};
