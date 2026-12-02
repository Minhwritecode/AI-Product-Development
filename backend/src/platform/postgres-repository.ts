import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { hashPassword, verifyPassword } from '../security/password.js';
import { AppError, assert, assertBranchScope, assertPermission, branchAccess } from './errors.js';
import { commandFingerprint, replayIdentity } from './replay-identity.js';
import type {
  Actor,
  Area,
  AuditLogRecord,
  Branch,
  BranchAccess,
  BranchMember,
  CreateAreaInput,
  CreateBranchInput,
  CreateRestaurantInput,
  CreateTableInput,
  PlatformRepository,
  Restaurant,
  RestaurantTable,
  SetupOverview,
  UpdateBranchInput
} from './types.js';

export function createPostgresRepository(pool: pg.Pool): PlatformRepository {
  type SqlExecutor = Pick<pg.Pool, 'query'>;

  async function withTransaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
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

  async function findActor(userId: string): Promise<Actor | null> {
    const user = await pool.query<{ id: string; email: string; display_name: string }>(
      "SELECT id, email, display_name FROM users WHERE id = $1 AND status = 'ACTIVE'",
      [userId]
    );

    if (!user.rowCount) return null;

    const [roles, permissions, memberships, restaurantMemberships, branchGrants] = await Promise.all([
      pool.query<{ code: Actor['roles'][number] }>('SELECT role_code AS code FROM user_roles WHERE user_id = $1', [userId]),
      pool.query<{ code: string }>('SELECT DISTINCT rp.permission_code AS code FROM user_roles ur JOIN role_permissions rp ON rp.role_code = ur.role_code WHERE ur.user_id = $1', [userId]),
      pool.query<{ branch_id: string; restaurant_id: string }>('SELECT bm.branch_id, b.restaurant_id FROM branch_memberships bm JOIN branches b ON b.id = bm.branch_id WHERE bm.user_id = $1 AND bm.revoked_at IS NULL', [userId]),
      pool.query<{ restaurant_id: string }>('SELECT restaurant_id FROM restaurant_memberships WHERE user_id = $1 ORDER BY restaurant_id', [userId]),
      pool.query<{ branch_id: string } & BranchAccess>(
        `SELECT membership.branch_id,
           COALESCE(array_agg(DISTINCT access_role.role_code) FILTER (WHERE access_role.role_code IS NOT NULL), '{}') AS roles,
           COALESCE(array_agg(DISTINCT permission.permission_code) FILTER (WHERE permission.permission_code IS NOT NULL), '{}') AS permissions
         FROM branch_memberships membership
         LEFT JOIN branch_access_roles access_role USING (user_id, branch_id)
         LEFT JOIN role_permissions permission USING (role_code)
         WHERE membership.user_id = $1 AND membership.revoked_at IS NULL GROUP BY membership.branch_id`, [userId]
      )
    ]);

    return {
      id: user.rows[0].id,
      email: user.rows[0].email,
      displayName: user.rows[0].display_name,
      roles: roles.rows.map((row) => row.code),
      permissions: permissions.rows.map((row) => row.code),
      branchAccess: Object.fromEntries(branchGrants.rows.map(({ branch_id, roles, permissions }) => [branch_id, { roles, permissions }])),
      branchIds: memberships.rows.map((row) => row.branch_id),
      restaurantIds: [...new Set([...memberships.rows.map((row) => row.restaurant_id), ...restaurantMemberships.rows.map((row) => row.restaurant_id)])]
    };
  }

  async function audit(executor: SqlExecutor, actor: Actor, requestId: string, action: string, entityType: string, entityId: string, branchId?: string): Promise<void> {
    await executor.query('INSERT INTO audit_logs (branch_id, actor_id, action, entity_type, entity_id, request_id) VALUES ($1, $2, $3, $4, $5, $6)', [branchId ?? null, actor.id, action, entityType, entityId, requestId]);
  }

  function assertMembershipAdmin(actor: Actor, branchId: string) {
    const roles = branchAccess(actor, branchId).roles;
    assert(roles.includes('OWNER') || roles.includes('ADMIN'), 'FORBIDDEN', 'Cần quyền quản trị chi nhánh', 403);
  }

  async function lockMembershipAdministration(client: pg.PoolClient, actor: Actor, branchId: string) {
    const branch = await client.query<{ restaurant_id: string }>('SELECT restaurant_id FROM branches WHERE id=$1 FOR UPDATE', [branchId]);

    const access = await client.query<{ role_code: Actor['roles'][number] }>(
      `SELECT r.role_code FROM branch_access_roles r JOIN users u ON u.id=r.user_id
       WHERE r.branch_id=$1 AND r.user_id=$2 AND r.role_code IN ('OWNER','ADMIN') AND u.status='ACTIVE'`, [branchId, actor.id]
    );

    assert(branch.rows[0] && access.rowCount, 'FORBIDDEN', 'Cần quyền quản trị chi nhánh', 403);

    return { restaurantId: branch.rows[0].restaurant_id, owner: access.rows.some(({ role_code }) => role_code === 'OWNER') };
  }

  async function readMemberRoles(client: pg.PoolClient, branchId: string, userId: string) {
    const access = await client.query<{ role_code: Actor['roles'][number] }>(
      'SELECT role_code FROM branch_access_roles WHERE user_id=$1 AND branch_id=$2 ORDER BY role_code', [userId, branchId]
    );

    return access.rows.map(({ role_code }) => role_code);
  }

  async function auditMembership(client: pg.PoolClient, actor: Actor, branchId: string, userId: string,
    action: string, requestId: string, detail: { before: Actor['roles']; after: Actor['roles']; reason?: string }) {
    await client.query(
      `INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id,reason)
       VALUES($1,$2,$3,'USER',$4,$5,$6)`, [branchId, actor.id, action, userId, requestId, JSON.stringify(detail)]
    );
  }

  async function branchSetup(actor: Actor, branchId: string): Promise<SetupOverview['branches'][number]> {
    assertBranchScope(actor, branchId);

    const branchResult = await pool.query<{
      id: string;
      restaurant_id: string;
      name: string;
      code: string;
      timezone: string;
      currency: string;
      locale: string;
      service_hours: Branch['serviceHours'];
      status: Branch['status'];
    }>('SELECT id, restaurant_id, name, code, timezone, currency, locale, service_hours, status FROM branches WHERE id = $1', [branchId]);

    assert(branchResult.rowCount, 'NOT_FOUND', 'Branch not found', 404);

    const areas = await pool.query<{ id: string; branch_id: string; name: string; sort_order: number; status: Area['status'] }>('SELECT id, branch_id, name, sort_order, status FROM areas WHERE branch_id = $1 ORDER BY sort_order, name', [branchId]);
    const tables = await pool.query<{ id: string; area_id: string; label: string; capacity: number; accessibility_tags: string[]; status: RestaurantTable['status'] }>('SELECT id, area_id, label, capacity, accessibility_tags, status FROM restaurant_tables WHERE area_id IN (SELECT id FROM areas WHERE branch_id = $1) ORDER BY label', [branchId]);
    const branch = branchResult.rows[0];

    return {
      id: branch.id,
      restaurantId: branch.restaurant_id,
      name: branch.name,
      code: branch.code,
      timezone: branch.timezone,
      currency: branch.currency,
      locale: branch.locale,
      serviceHours: branch.service_hours,
      status: branch.status,
      areas: areas.rows.map((area) => ({
        id: area.id,
        branchId: area.branch_id,
        name: area.name,
        sortOrder: area.sort_order,
        status: area.status,
        tables: tables.rows.filter((table) => table.area_id === area.id).map((table) => ({
          id: table.id,
          areaId: table.area_id,
          label: table.label,
          capacity: table.capacity,
          accessibilityTags: table.accessibility_tags ?? [],
          status: table.status
        }))
      }))
    };
  }

  function mapRestaurant(row: { id: string; name: string; default_currency: string; default_locale: string; status: Restaurant['status'] }): Restaurant {
    return { id: row.id, name: row.name, defaultCurrency: row.default_currency, defaultLocale: row.default_locale, status: row.status };
  }

  function mapBranch(row: { id: string; restaurant_id: string; name: string; code: string; timezone: string; currency: string; locale: string; service_hours: Branch['serviceHours']; status: Branch['status'] }): Branch {
    return { id: row.id, restaurantId: row.restaurant_id, name: row.name, code: row.code, timezone: row.timezone, currency: row.currency, locale: row.locale, serviceHours: row.service_hours, status: row.status };
  }

  return {
    async authenticate(email, password) {
      const result = await pool.query<{ id: string; password_hash: string }>("SELECT id, password_hash FROM users WHERE email = $1 AND status = 'ACTIVE'", [email]);

      if (!result.rowCount || !verifyPassword(password, result.rows[0].password_hash)) return null;

      return findActor(result.rows[0].id);
    },
    findActor,
    async isSessionRevoked(sessionId) {
      const result = await pool.query('SELECT 1 FROM session_revocations WHERE session_id = $1', [sessionId]);

      return Boolean(result.rowCount);
    },
    async revokeSession(sessionId, actor, requestId) {
      await withTransaction(async (client) => {
        const revoked = await client.query(
          'INSERT INTO session_revocations (session_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [sessionId, actor.id]
        );

        if (revoked.rowCount) await audit(client, actor, requestId, 'SESSION_REVOKED', 'SESSION', sessionId);
      });
    },
    async listWorkspaceBranches(actor) {
      if (!actor.restaurantIds.length) return [];

      const result = await pool.query<Parameters<typeof mapBranch>[0]>(
        `SELECT id, restaurant_id, name, code, timezone, currency, locale, service_hours, status
         FROM branches WHERE restaurant_id = $1 AND ('*' = ANY($2::text[]) OR id = ANY($2::text[]))
         ORDER BY name, id`, [actor.restaurantIds[0], actor.branchIds]
      );

      return result.rows.map(mapBranch);
    },
    async getSetupOverview(actor) {
      const restaurantResult = await pool.query<{ id: string; name: string; default_currency: string; default_locale: string; status: Restaurant['status'] }>('SELECT id, name, default_currency, default_locale, status FROM restaurants WHERE id = $1', [actor.restaurantIds[0]]);
      assert(restaurantResult.rowCount, 'NOT_FOUND', 'Restaurant not found', 404);
      const branches = await pool.query<{ id: string }>('SELECT id FROM branches WHERE restaurant_id = $1 AND ($2 = ANY($3::text[]) OR id = ANY($3::text[])) ORDER BY name', [actor.restaurantIds[0], '*', actor.branchIds]);

      return { restaurant: mapRestaurant(restaurantResult.rows[0]), branches: await Promise.all(branches.rows.map((row) => branchSetup(actor, row.id))) };
    },
    getBranchSetup: branchSetup,
    async listBranchMembers(actor, branchId) {
      assertMembershipAdmin(actor, branchId);

      const result = await pool.query<BranchMember>(
        `SELECT u.id AS "userId", u.display_name AS "displayName", u.email,
                COALESCE(array_agg(r.role_code ORDER BY r.role_code) FILTER (WHERE r.role_code IS NOT NULL), '{}') AS roles
         FROM branch_memberships m JOIN users u ON u.id=m.user_id
         LEFT JOIN branch_access_roles r USING (user_id, branch_id)
         WHERE m.branch_id=$1 AND m.revoked_at IS NULL AND u.status='ACTIVE'
         GROUP BY u.id ORDER BY u.display_name, u.id`, [branchId]
      );

      return result.rows;
    },
    async changeBranchMembership(actor, branchId, input, key, requestId) {
      assertMembershipAdmin(actor, branchId);
      const identity = replayIdentity('branch-membership', JSON.stringify([actor.id, branchId]), key);
      const fingerprint = commandFingerprint('BRANCH_MEMBERSHIP', JSON.stringify(input));

      return withTransaction(async (client) => {
        const scope = await lockMembershipAdministration(client, actor, branchId);

        const previous = await client.query<{ request_fingerprint: string; response: { userId: string; active: boolean } }>(
          'SELECT request_fingerprint,response FROM idempotency_records WHERE idempotency_key=$1', [identity]
        );

        if (previous.rows[0]) {
          assert(previous.rows[0].request_fingerprint === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

          return previous.rows[0].response;
        }

        const granting = input.action === 'grant';

        const contact = granting ? await client.query<{ id: string }>(
          `SELECT u.id FROM users u WHERE u.email=$1 AND u.status='ACTIVE'
           AND (EXISTS (SELECT 1 FROM restaurant_memberships rm WHERE rm.user_id=u.id AND rm.restaurant_id=$2)
             OR EXISTS (SELECT 1 FROM branch_memberships m JOIN branches b ON b.id=m.branch_id
               WHERE m.user_id=u.id AND b.restaurant_id=$2 AND (m.revoked_at IS NULL OR m.branch_id=$3)))
           FOR UPDATE OF u`,
          [input.email, scope.restaurantId, branchId]
        ) : undefined;

        const userId = granting ? contact?.rows[0]?.id : input.userId;
        assert(userId, 'NOT_FOUND', 'Không tìm thấy tài khoản trong nhà hàng', 404);
        assert(actor.id !== userId, 'FORBIDDEN', 'Cần quản trị viên khác để đổi quyền của bạn', 403);
        const before = await readMemberRoles(client, branchId, userId);
        const after = granting ? input.roles : [];
        assert(!before.includes('OWNER'), 'FORBIDDEN', 'Không thể thay quyền Owner tại đây', 403);
        assert(scope.owner || (!before.includes('ADMIN') && !after.includes('ADMIN')),
          'FORBIDDEN', 'Cần Owner để quản lý quyền Admin', 403);

        const result = granting
          ? await client.query(
            `INSERT INTO branch_memberships(user_id,branch_id,use_scoped_roles) VALUES($1,$2,true)
             ON CONFLICT (user_id,branch_id) DO UPDATE SET revoked_at=NULL,use_scoped_roles=true
             WHERE branch_memberships.revoked_at IS NOT NULL`, [userId, branchId]
          )
          : await client.query('UPDATE branch_memberships SET revoked_at=now() WHERE user_id=$1 AND branch_id=$2 AND revoked_at IS NULL', [userId, branchId]);

        assert(result.rowCount, 'CONFLICT', granting ? 'Tài khoản đã thuộc chi nhánh này' : 'Quyền truy cập đã được thu hồi hoặc không tồn tại', 409);
        await client.query('DELETE FROM branch_membership_roles WHERE user_id=$1 AND branch_id=$2', [userId, branchId]);

        if (granting) await client.query(
          'INSERT INTO branch_membership_roles(user_id,branch_id,role_code) SELECT $1,$2,unnest($3::text[])', [userId, branchId, after]
        );
        else await client.query('DELETE FROM notification_devices WHERE actor_id=$1 AND branch_id=$2', [userId, branchId]);

        const response = { userId, active: granting };
        const command = granting ? 'BRANCH_MEMBERSHIP_GRANTED' : 'BRANCH_MEMBERSHIP_REVOKED';
        await auditMembership(client, actor, branchId, userId, command, requestId, { before, after, reason: input.reason });
        await client.query(
          'INSERT INTO idempotency_records(idempotency_key,actor_id,command,response,request_fingerprint) VALUES($1,$2,$3,$4,$5)',
          [identity, actor.id, command, JSON.stringify(response), fingerprint]
        );

        return response;
      });
    },
    async createStaffAccount(actor, branchId, input, key, requestId) {
      assertMembershipAdmin(actor, branchId);
      const identity = replayIdentity('staff-account-create', JSON.stringify([actor.id, branchId]), key);
      const fingerprint = commandFingerprint('STAFF_ACCOUNT_CREATED', JSON.stringify([input.email, input.displayName, input.roles]));

      return withTransaction(async (client) => {
        const scope = await lockMembershipAdministration(client, actor, branchId);
        assert(scope.owner || !input.roles.includes('ADMIN'), 'FORBIDDEN', 'Cần Owner để cấp quyền Admin', 403);

        const saved = await client.query<{ request_fingerprint: string; response: BranchMember; password_hash: string }>(
          `SELECT i.request_fingerprint,i.response,u.password_hash FROM idempotency_records i
           JOIN users u ON u.id=i.response->>'userId' WHERE i.idempotency_key=$1`, [identity]
        );

        if (saved.rows[0]) {
          assert(saved.rows[0].request_fingerprint === fingerprint && verifyPassword(input.password, saved.rows[0].password_hash),
            'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

          return saved.rows[0].response;
        }

        const userId = `staff_account_${randomUUID()}`;

        const created = await client.query(
          `INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING`,
          [userId, input.email, input.displayName, hashPassword(input.password)]
        );

        assert(created.rowCount, 'CONFLICT', 'Email đã được dùng cho tài khoản khác', 409);
        await client.query('INSERT INTO restaurant_memberships(user_id,restaurant_id) VALUES($1,$2)', [userId, scope.restaurantId]);
        await client.query('INSERT INTO branch_memberships(user_id,branch_id,use_scoped_roles) VALUES($1,$2,true)', [userId, branchId]);
        await client.query('INSERT INTO branch_membership_roles(user_id,branch_id,role_code) SELECT $1,$2,unnest($3::text[])', [userId, branchId, input.roles]);
        const response = { userId, email: input.email, displayName: input.displayName, roles: input.roles };
        await auditMembership(client, actor, branchId, userId, 'STAFF_ACCOUNT_CREATED', requestId, { before: [], after: input.roles });
        await client.query(
          'INSERT INTO idempotency_records(idempotency_key,actor_id,command,response,request_fingerprint) VALUES($1,$2,$3,$4,$5)',
          [identity, actor.id, 'STAFF_ACCOUNT_CREATED', JSON.stringify(response), fingerprint]
        );

        return response;
      });
    },
    async deactivateStaffAccount(actor, branchId, userId, reason, key, requestId) {
      assertMembershipAdmin(actor, branchId);
      assert(actor.id !== userId, 'FORBIDDEN', 'Cần quản trị viên khác để vô hiệu hóa tài khoản của bạn', 403);
      const identity = replayIdentity('staff-account-deactivate', JSON.stringify([actor.id, branchId]), key);
      const fingerprint = commandFingerprint('STAFF_ACCOUNT_DEACTIVATED', JSON.stringify([userId, reason]));

      return withTransaction(async (client) => {
        const scope = await lockMembershipAdministration(client, actor, branchId);

        const saved = await client.query<{ request_fingerprint: string; response: { userId: string; active: false } }>(
          'SELECT request_fingerprint,response FROM idempotency_records WHERE idempotency_key=$1', [identity]
        );

        if (saved.rows[0]) {
          assert(saved.rows[0].request_fingerprint === fingerprint, 'CONFLICT', 'Idempotency-Key đã dùng cho lệnh khác', 409);

          return saved.rows[0].response;
        }

        const target = await client.query<{ status: 'ACTIVE' | 'REVOKED' }>(
          `SELECT u.status FROM users u JOIN branch_memberships m ON m.user_id=u.id
           WHERE u.id=$1 AND m.branch_id=$2 AND m.revoked_at IS NULL FOR UPDATE OF u`, [userId, branchId]
        );

        assert(target.rows[0], 'NOT_FOUND', 'Không tìm thấy tài khoản thuộc chi nhánh', 404);
        assert(target.rows[0].status === 'ACTIVE', 'CONFLICT', 'Tài khoản đã vô hiệu hóa', 409);

        const branches = await client.query<{ branch_id: string; restaurant_id: string; roles: Actor['roles'] }>(
          `SELECT m.branch_id,b.restaurant_id,COALESCE(array_agg(r.role_code) FILTER (WHERE r.role_code IS NOT NULL),'{}') AS roles
           FROM branch_memberships m JOIN branches b ON b.id=m.branch_id LEFT JOIN branch_access_roles r ON r.branch_id=m.branch_id AND r.user_id=m.user_id
           WHERE m.user_id=$1 AND m.revoked_at IS NULL GROUP BY m.branch_id,b.restaurant_id ORDER BY m.branch_id`, [userId]
        );

        const unrelated = await client.query(`SELECT 1 FROM restaurant_memberships WHERE user_id=$1 AND restaurant_id<>$2
          UNION ALL SELECT 1 FROM user_roles WHERE user_id=$1 AND (role_code='OWNER' OR (role_code='ADMIN' AND NOT $3::boolean))`,
        [userId, scope.restaurantId, scope.owner]);

        assert(!unrelated.rowCount, 'FORBIDDEN', 'Tài khoản có quyền quản trị hoặc thuộc nhà hàng khác', 403);

        for (const branch of branches.rows) {
          assertMembershipAdmin(actor, branch.branch_id);
          assert(branch.restaurant_id === scope.restaurantId, 'FORBIDDEN', 'Tài khoản thuộc nhiều nhà hàng', 403);

          const authorized = await client.query<{ role_code: Actor['roles'][number] }>(
            `SELECT r.role_code FROM branch_memberships m JOIN branch_access_roles r USING (branch_id,user_id)
             WHERE m.user_id=$1 AND m.branch_id=$2 AND r.role_code IN ('OWNER','ADMIN') FOR SHARE OF m`, [actor.id, branch.branch_id]
          );

          assert(authorized.rowCount && !branch.roles.includes('OWNER') &&
            (!branch.roles.includes('ADMIN') || authorized.rows.some(({ role_code }) => role_code === 'OWNER')),
            'FORBIDDEN', 'Cần Owner để vô hiệu hóa tài khoản quản trị', 403);
        }

        await client.query("UPDATE users SET status='REVOKED' WHERE id=$1", [userId]);
        await client.query('DELETE FROM notification_devices WHERE actor_id=$1', [userId]);
        const response = { userId, active: false } as const;

        for (const branch of branches.rows) await auditMembership(client, actor, branch.branch_id, userId, 'STAFF_ACCOUNT_DEACTIVATED', requestId, {
          before: branch.roles, after: [], reason
        });
        await client.query(
          'INSERT INTO idempotency_records(idempotency_key,actor_id,command,response,request_fingerprint) VALUES($1,$2,$3,$4,$5)',
          [identity, actor.id, 'STAFF_ACCOUNT_DEACTIVATED', JSON.stringify(response), fingerprint]
        );

        return response;
      });
    },
    async setBranchRoles(actor, branchId, userId, roles, requestId) {
      assertMembershipAdmin(actor, branchId);
      assert(actor.id !== userId, 'FORBIDDEN', 'Use another administrator to change your access', 403);

      return withTransaction(async (client) => {
        const scope = await lockMembershipAdministration(client, actor, branchId);

        const membership = await client.query<{ use_scoped_roles: boolean }>(
          `SELECT use_scoped_roles FROM branch_memberships WHERE user_id = $1 AND branch_id = $2 AND revoked_at IS NULL FOR UPDATE`,
          [userId, branchId]
        );

        assert(membership.rowCount, 'NOT_FOUND', 'Branch member not found', 404);

        const before = await readMemberRoles(client, branchId, userId);
        assert(!before.includes('OWNER'), 'FORBIDDEN', 'Owner access cannot be changed here', 403);
        assert(scope.owner || (!before.includes('ADMIN') && !roles.includes('ADMIN')), 'FORBIDDEN', 'Cần Owner để quản lý quyền Admin', 403);

        if (!membership.rows[0].use_scoped_roles || JSON.stringify(before) !== JSON.stringify([...roles].sort())) {
          await client.query('UPDATE branch_memberships SET use_scoped_roles = true WHERE user_id = $1 AND branch_id = $2', [userId, branchId]);
          await client.query('DELETE FROM branch_membership_roles WHERE user_id = $1 AND branch_id = $2', [userId, branchId]);
          await client.query(
            'INSERT INTO branch_membership_roles (user_id, branch_id, role_code) SELECT $1, $2, unnest($3::text[])',
            [userId, branchId, roles]
          );
          await auditMembership(client, actor, branchId, userId, 'BRANCH_ROLES_SET', requestId, { before, after: roles });
        }

        const grants = await client.query<{ permission_code: string }>(
          'SELECT DISTINCT permission_code FROM role_permissions WHERE role_code = ANY($1::text[]) ORDER BY permission_code', [roles]
        );

        return { roles, permissions: grants.rows.map(({ permission_code }) => permission_code) };
      });
    },
    async createRestaurant(actor, input: CreateRestaurantInput, requestId) {
      assertPermission(actor, 'restaurant:write');
      assert(input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Restaurant name must be at least 2 characters');
      const id = `rest_${randomUUID().slice(0, 8)}`;
      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        const result = await client.query<{ id: string; name: string; default_currency: string; default_locale: string; status: Restaurant['status'] }>('INSERT INTO restaurants (id, name, default_currency, default_locale) VALUES ($1, $2, $3, $4) RETURNING id, name, default_currency, default_locale, status', [id, input.name.trim(), input.defaultCurrency ?? 'VND', input.defaultLocale ?? 'vi-VN']);
        await client.query('INSERT INTO restaurant_memberships (user_id, restaurant_id) VALUES ($1, $2)', [actor.id, id]);
        await audit(client, actor, requestId, 'RESTAURANT_CREATED', 'RESTAURANT', id);
        await client.query('COMMIT');

        return mapRestaurant(result.rows[0]);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async createBranch(actor, restaurantId, input: CreateBranchInput, requestId) {
      assertPermission(actor, 'branch:write');
      assert(actor.restaurantIds.includes('*') || actor.restaurantIds.includes(restaurantId), 'OUT_OF_SCOPE', 'Restaurant is outside the actor scope', 403);
      assert(input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Branch name must be at least 2 characters');
      assert(/^[A-Z0-9_-]{2,24}$/.test(input.code), 'VALIDATION_ERROR', 'Branch code must use uppercase letters, numbers, _ or -');
      const id = `branch_${randomUUID().slice(0, 8)}`;

      try {
        return await withTransaction(async (client) => {
          const result = await client.query<{ id: string; restaurant_id: string; name: string; code: string; timezone: string; currency: string; locale: string; service_hours: Branch['serviceHours']; status: Branch['status'] }>('INSERT INTO branches (id, restaurant_id, name, code, timezone, currency, locale, service_hours) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, restaurant_id, name, code, timezone, currency, locale, service_hours, status', [id, restaurantId, input.name.trim(), input.code, input.timezone ?? 'Asia/Ho_Chi_Minh', input.currency ?? 'VND', input.locale ?? 'vi-VN', input.serviceHours ?? { daily: { open: '08:00', close: '23:00' } }]);
          await client.query('INSERT INTO branch_memberships (user_id, branch_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [actor.id, id]);
          await audit(client, actor, requestId, 'BRANCH_CREATED', 'BRANCH', id, id);

          return mapBranch(result.rows[0]);
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes('branches_code_key')) throw new AppError('CONFLICT', 'Branch code already exists', 409);
        throw error;
      }
    },
    async updateBranch(actor, branchId, input: UpdateBranchInput, requestId) {
      assertPermission(actor, 'branch:write', branchId);
      const current = await branchSetup(actor, branchId);

      return withTransaction(async (client) => {
        const result = await client.query<{ id: string; restaurant_id: string; name: string; code: string; timezone: string; currency: string; locale: string; service_hours: Branch['serviceHours']; status: Branch['status'] }>('UPDATE branches SET name = $2, timezone = $3, currency = $4, locale = $5, service_hours = $6, status = $7, updated_at = now() WHERE id = $1 RETURNING id, restaurant_id, name, code, timezone, currency, locale, service_hours, status', [branchId, input.name?.trim() ?? current.name, input.timezone ?? current.timezone, input.currency ?? current.currency, input.locale ?? current.locale, input.serviceHours ?? current.serviceHours, input.status ?? current.status]);
        await audit(client, actor, requestId, 'BRANCH_UPDATED', 'BRANCH', branchId, branchId);

        return mapBranch(result.rows[0]);
      });
    },
    async createArea(actor, branchId, input: CreateAreaInput, requestId) {
      assertPermission(actor, 'area:write', branchId);
      assert(input.name.trim().length >= 2, 'VALIDATION_ERROR', 'Area name must be at least 2 characters');
      const id = `area_${randomUUID().slice(0, 8)}`;

      try {
        return await withTransaction(async (client) => {
          const result = await client.query<{ id: string; branch_id: string; name: string; sort_order: number; status: Area['status'] }>('INSERT INTO areas (id, branch_id, name, sort_order) VALUES ($1, $2, $3, $4) RETURNING id, branch_id, name, sort_order, status', [id, branchId, input.name.trim(), input.sortOrder ?? 1]);
          await audit(client, actor, requestId, 'AREA_CREATED', 'AREA', id, branchId);
          const row = result.rows[0];

          return { id: row.id, branchId: row.branch_id, name: row.name, sortOrder: row.sort_order, status: row.status };
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes('areas_branch_id_name_key')) throw new AppError('CONFLICT', 'Area name already exists in this branch', 409);
        throw error;
      }
    },
    async createTable(actor, areaId, input: CreateTableInput, requestId) {
      const areaResult = await pool.query<{ branch_id: string }>('SELECT branch_id FROM areas WHERE id = $1', [areaId]);
      assert(areaResult.rowCount, 'NOT_FOUND', 'Area not found', 404);
      assertPermission(actor, 'table:write', areaResult.rows[0].branch_id);
      assert(input.label.trim().length >= 1, 'VALIDATION_ERROR', 'Table label is required');
      assert(Number.isInteger(input.capacity) && input.capacity > 0 && input.capacity <= 30, 'VALIDATION_ERROR', 'Table capacity must be an integer between 1 and 30');
      const id = `table_${randomUUID().slice(0, 8)}`;

      try {
        return await withTransaction(async (client) => {
          const result = await client.query<{ id: string; area_id: string; label: string; capacity: number; accessibility_tags: string[]; status: RestaurantTable['status'] }>('INSERT INTO restaurant_tables (id, area_id, label, capacity, accessibility_tags) VALUES ($1, $2, $3, $4, $5) RETURNING id, area_id, label, capacity, accessibility_tags, status', [id, areaId, input.label.trim(), input.capacity, JSON.stringify(input.accessibilityTags ?? [])]);
          await audit(client, actor, requestId, 'TABLE_CREATED', 'TABLE', id, areaResult.rows[0].branch_id);
          const row = result.rows[0];

          return { id: row.id, areaId: row.area_id, label: row.label, capacity: row.capacity, accessibilityTags: row.accessibility_tags ?? [], status: row.status };
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes('restaurant_tables_area_id_label_key')) throw new AppError('CONFLICT', 'Table label already exists in this area', 409);
        throw error;
      }
    },
    async getAuditLogs(actor, filters = {}): Promise<AuditLogRecord[]> {
      if (filters.branchId) assertBranchScope(actor, filters.branchId);
      const values: unknown[] = [];
      const clauses: string[] = [];

      if (filters.branchId) { values.push(filters.branchId); clauses.push(`branch_id = $${values.length}`); }

      if (filters.entityType) { values.push(filters.entityType); clauses.push(`entity_type = $${values.length}`); }

      if (filters.action) { values.push(filters.action); clauses.push(`action = $${values.length}`); }

      if (actor.branchAccess) {
        const ids = actor.branchIds.filter((id) => {
          const access = branchAccess(actor, id);

          return access.roles.some((role) => ['OWNER', 'ADMIN', 'MANAGER'].includes(role))
            || access.permissions.includes('dashboard:read') || access.permissions.includes('*');
        });

        values.push(ids);
        clauses.push(`branch_id = ANY($${values.length}::text[])`);
      }

      const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);

      values.push(limit);

      const result = await pool.query<AuditLogRecord & { branch_id?: string; actor_id?: string; entity_type: string; entity_id: string; request_id: string; occurred_at: string }>(`SELECT id::text, branch_id, actor_id, action, entity_type, entity_id, request_id, reason, occurred_at FROM audit_logs ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY occurred_at DESC LIMIT $${values.length}`, values);

      return result.rows.map((row) => ({ id: row.id, branchId: row.branch_id ?? undefined, actorId: row.actor_id ?? undefined, action: row.action, entityType: row.entity_type, entityId: row.entity_id, requestId: row.request_id, reason: row.reason ?? undefined, occurredAt: row.occurred_at }));
    }
  };
}
