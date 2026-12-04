import type pg from 'pg';
import { assert, assertPermission, branchAccess } from '../platform/errors.js';
import { commandFingerprint, replayIdentity } from '../platform/replay-identity.js';
import type { Actor } from '../platform/types.js';

export type QuickMenuSettings = {
  nameVi: string;
  nameEn: string;
  prepMinMinutes: number;
  prepMaxMinutes: number;
  enabled: boolean;
  version: number;
};

type ConfigurationRow = {
  menuItemId: string;
  catalogName: string;
  published: boolean;
  soldOut: boolean;
  settings: QuickMenuSettings | null;
};

type GuestItem = Pick<QuickMenuSettings, 'nameVi' | 'nameEn' | 'prepMinMinutes' | 'prepMaxMinutes'> & {
  menuItemId: string;
  price: string;
  currency: string;
};

function authorize(actor: Actor, branchId: string) {
  const { roles } = branchAccess(actor, branchId);

  assert(roles.some((role) => role === 'OWNER' || role === 'ADMIN' || role === 'MANAGER'),
    'FORBIDDEN', 'Cần quyền quản lý chi nhánh để cấu hình menu nhanh.', 403);
  assertPermission(actor, 'queue:write', branchId);
}

const settingsColumns = `name_vi AS "nameVi", name_en AS "nameEn", prep_min_minutes AS "prepMinMinutes",
  prep_max_minutes AS "prepMaxMinutes", enabled, version`;

export function createQuickMenuRepository(pool: pg.Pool) {
  async function activeBranch(branchId: string) {
    const result = await pool.query('SELECT 1 FROM branches WHERE id=$1 AND status=\'ACTIVE\'', [branchId]);

    assert(result.rowCount, 'NOT_FOUND', 'Không tìm thấy chi nhánh.', 404);
  }

  return {
    async guestMenu(branchId: string) {
      await activeBranch(branchId);

      const result = await pool.query<GuestItem>(`
        SELECT mi.id AS "menuItemId", q.name_vi AS "nameVi", q.name_en AS "nameEn",
          q.prep_min_minutes AS "prepMinMinutes", q.prep_max_minutes AS "prepMaxMinutes", mi.price::text, mi.currency
        FROM branch_quick_menu_items q
        JOIN branches b ON b.id=q.branch_id AND b.status='ACTIVE'
        JOIN menu_items mi ON mi.id=q.menu_item_id AND mi.restaurant_id=b.restaurant_id AND mi.status='PUBLISHED'
        LEFT JOIN branch_menu_availability a ON a.branch_id=q.branch_id AND a.menu_item_id=mi.id AND a.status='SOLD_OUT'
        WHERE q.branch_id=$1 AND q.enabled AND a.menu_item_id IS NULL
        ORDER BY q.prep_max_minutes, q.prep_min_minutes, mi.id`, [branchId]);

      return { branchId, items: result.rows, asOf: new Date().toISOString() };
    },

    async configuration(actor: Actor, branchId: string) {
      authorize(actor, branchId);
      await activeBranch(branchId);

      const result = await pool.query<ConfigurationRow>(`
        SELECT mi.id AS "menuItemId", mi.name AS "catalogName", mi.status='PUBLISHED' AS published,
          COALESCE(a.status='SOLD_OUT', false) AS "soldOut",
          (SELECT row_to_json(settings) FROM (SELECT ${settingsColumns}) settings WHERE q.menu_item_id IS NOT NULL) AS settings
        FROM branches b JOIN menu_items mi ON mi.restaurant_id=b.restaurant_id
        LEFT JOIN branch_quick_menu_items q ON q.branch_id=b.id AND q.menu_item_id=mi.id
        LEFT JOIN branch_menu_availability a ON a.branch_id=b.id AND a.menu_item_id=mi.id
        WHERE b.id=$1 AND (mi.status='PUBLISHED' OR q.menu_item_id IS NOT NULL)
        ORDER BY mi.name, mi.id`, [branchId]);

      return { branchId, items: result.rows };
    },

    async save(actor: Actor, branchId: string, menuItemId: string, input: QuickMenuSettings, key: string, requestId: string) {
      authorize(actor, branchId);
      const { prepMinMinutes, prepMaxMinutes, enabled, version } = input;
      const nameVi = input.nameVi.trim();
      const nameEn = input.nameEn.trim();

      assert(nameVi && nameEn, 'VALIDATION_ERROR', 'Nhập tên món bằng tiếng Việt và tiếng Anh.', 422);
      assert(prepMinMinutes <= prepMaxMinutes, 'VALIDATION_ERROR', 'Thời gian chuẩn bị tối đa phải bằng hoặc lớn hơn tối thiểu.', 422);

      const command = 'QUICK_MENU_SAVE';
      const identity = replayIdentity('quick-menu', actor.id, key);
      const fingerprint = commandFingerprint(command, JSON.stringify([branchId, menuItemId, nameVi, nameEn, prepMinMinutes, prepMaxMinutes, enabled, version]));
      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [identity]);

        const existing = (await client.query<{ request_fingerprint: string; response: QuickMenuSettings }>(
          'SELECT request_fingerprint,response FROM idempotency_records WHERE idempotency_key=$1', [identity])).rows[0];

        if (existing) {
          assert(existing.request_fingerprint === fingerprint, 'CONFLICT', 'Mã thao tác đã dùng cho cấu hình khác.', 409);
          await client.query('COMMIT');

          return existing.response;
        }

        const item = await client.query(`SELECT 1 FROM branches b JOIN menu_items mi ON mi.restaurant_id=b.restaurant_id
          WHERE b.id=$1 AND b.status='ACTIVE' AND mi.id=$2`, [branchId, menuItemId]);

        assert(item.rowCount, 'NOT_FOUND', 'Món không thuộc thực đơn của chi nhánh.', 404);

        const params = [branchId, menuItemId, nameVi, nameEn, prepMinMinutes, prepMaxMinutes, enabled];

        const saved = version === 0 ? await client.query<QuickMenuSettings>(`
          INSERT INTO branch_quick_menu_items(branch_id,menu_item_id,name_vi,name_en,prep_min_minutes,prep_max_minutes,enabled)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (branch_id,menu_item_id) DO NOTHING RETURNING ${settingsColumns}`, params)
          : await client.query<QuickMenuSettings>(`
          UPDATE branch_quick_menu_items SET name_vi=$3,name_en=$4,prep_min_minutes=$5,prep_max_minutes=$6,enabled=$7,version=version+1
          WHERE branch_id=$1 AND menu_item_id=$2 AND version=$8 RETURNING ${settingsColumns}`, [...params, version]);

        const settings = saved.rows[0];

        assert(settings, 'CONFLICT', 'Cấu hình đã thay đổi. Tải lại menu nhanh trước khi lưu.', 409);
        await client.query(`INSERT INTO audit_logs(branch_id,actor_id,action,entity_type,entity_id,request_id)
          VALUES($1,$2,$3,'MENU_ITEM',$4,$5)`, [branchId, actor.id, command, menuItemId, requestId]);
        await client.query(`INSERT INTO idempotency_records(idempotency_key,actor_id,command,response,request_fingerprint)
          VALUES($1,$2,$3,$4,$5)`, [identity, actor.id, command, JSON.stringify(settings), fingerprint]);
        await client.query('COMMIT');

        return settings;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
