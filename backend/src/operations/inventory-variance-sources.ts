import type pg from 'pg';
import type { GoodsReceipt, StockRequest, WastageRecord } from './types.js';

type Receipt = {
  id: string; purchaseOrderId: string; supplier: string; status: GoodsReceipt['status'];
  accepted: string; damaged: string; rejected: string; unit: string; occurredAt: Date; note: string | null;
};

type Transfer = {
  id: string; from: string; to: string; status: StockRequest['status'];
  requested: string; shipped: string | null; received: string | null; unit: string; occurredAt: Date; reason: string;
};

type Waste = {
  id: string; status: WastageRecord['status']; quantity: string; unit: string;
  occurredAt: Date; reason: string; note: string | null;
};

type Recipe = {
  id: string; version: number; dish: string; unit: string; quantityPerItem: string;
  portions: string; theoreticalUsage: string; occurredAt: Date;
};

type Movement = {
  id: string; kind: string; sourceType: string; sourceId: string; location: string;
  quantity: string; unit: string; occurredAt: Date;
};

const pageSize = 25;

export async function inventoryVarianceSources(client: pg.PoolClient, input: {
  branchId: string; ingredientId: string; from: Date; to: Date; locationId: string | null; day: string; page: number;
}) {
  const scope = [input.branchId, input.ingredientId, input.from, input.to];
  const paging = [pageSize + 1, (input.page - 1) * pageSize];

  const receipts = await client.query<Receipt>(`
    SELECT g.id, g.purchase_order_id AS "purchaseOrderId", s.name AS supplier, g.status,
      gl.accepted_quantity::text AS accepted, gl.damaged_quantity::text AS damaged,
      gl.rejected_quantity::text AS rejected, gl.unit, gl.note,
      COALESCE(g.confirmed_at, g.created_at) AS "occurredAt"
    FROM goods_receipts g JOIN goods_receipt_lines gl ON gl.goods_receipt_id = g.id
    JOIN purchase_orders po ON po.id = g.purchase_order_id AND po.branch_id = g.branch_id
    JOIN suppliers s ON s.id = po.supplier_id
    WHERE g.branch_id = $1 AND gl.ingredient_id = $2
      AND COALESCE(g.confirmed_at, g.created_at) >= $3 AND COALESCE(g.confirmed_at, g.created_at) < $4
    ORDER BY "occurredAt" DESC, g.id DESC LIMIT $5 OFFSET $6`, [...scope, ...paging]);

  const transfers = await client.query<Transfer>(`
    SELECT sr.id, src.label AS "from", dst.label AS "to", sr.status, rl.requested_quantity::text AS requested,
      rl.shipped_quantity::text AS shipped, rl.received_quantity::text AS received, rl.unit, sr.reason,
      GREATEST(movement.at,
        CASE WHEN sr.updated_at >= $3 AND sr.updated_at < $4 THEN sr.updated_at END,
        CASE WHEN sr.created_at >= $3 AND sr.created_at < $4 THEN sr.created_at END) AS "occurredAt"
    FROM stock_requests sr JOIN stock_request_lines rl ON rl.stock_request_id = sr.id
    JOIN stock_locations dst ON dst.id = sr.to_location_id
    JOIN stock_locations src ON src.id = sr.from_location_id
    LEFT JOIN LATERAL (
      SELECT max(l.created_at) AS at FROM inventory_ledger l
      WHERE l.source_type = 'STOCK_REQUEST' AND l.source_id = sr.id AND l.ingredient_id = rl.ingredient_id
        AND l.location_id IN (src.id, dst.id) AND l.created_at >= $3 AND l.created_at < $4
    ) movement ON true
    WHERE dst.branch_id = $1 AND dst.kind = 'BRANCH' AND rl.ingredient_id = $2
      AND ($7::text IS NULL OR dst.id = $7)
      AND ((sr.created_at >= $3 AND sr.created_at < $4) OR (sr.updated_at >= $3 AND sr.updated_at < $4) OR movement.at IS NOT NULL)
    ORDER BY "occurredAt" DESC, sr.id DESC LIMIT $5 OFFSET $6`, [...scope, ...paging, input.locationId]);

  const waste = await client.query<Waste>(`
    SELECT w.id, w.status, w.quantity::text, w.unit, w.reason, w.note, w.created_at AS "occurredAt"
    FROM wastage_records w
    WHERE w.branch_id = $1 AND w.ingredient_id = $2 AND w.business_date = $7::date
      AND w.created_at >= $3 AND w.created_at < $4
    ORDER BY w.created_at DESC, w.id DESC LIMIT $5 OFFSET $6`, [...scope, ...paging, input.day]);

  const recipes = await client.query<Recipe>(`
    SELECT rv.id, rv.version, line.item_name AS dish, u.unit, u.quantity_per_item::text AS "quantityPerItem",
      sum(line.quantity)::text AS portions, sum(u.quantity_per_item * line.quantity)::text AS "theoreticalUsage",
      max(t.served_at) AS "occurredAt"
    FROM ticket_snapshots t
    JOIN order_lines line ON line.order_id = t.order_id AND line.station_code = t.station_code
    JOIN order_line_recipe_usage u ON u.order_line_id = line.id
    JOIN recipe_versions rv ON rv.id = line.recipe_version_id
    WHERE t.branch_id = $1 AND u.ingredient_id = $2 AND t.status = 'SERVED'
      AND t.served_at >= $3 AND t.served_at < $4
    GROUP BY rv.id, rv.version, line.item_name, u.unit, u.quantity_per_item
    ORDER BY "occurredAt" DESC, rv.id DESC, line.item_name, u.unit, u.quantity_per_item
    LIMIT $5 OFFSET $6`, [...scope, ...paging]);

  const movements = await client.query<Movement>(`
    SELECT l.id, l.event_type AS kind, l.source_type AS "sourceType", l.source_id AS "sourceId",
      sl.label AS location, l.quantity_delta::text AS quantity, l.unit, l.created_at AS "occurredAt"
    FROM inventory_ledger_stock_units l JOIN stock_locations sl ON sl.id = l.location_id
    WHERE sl.branch_id = $1 AND sl.kind = 'BRANCH' AND l.ingredient_id = $2
      AND l.created_at >= $3 AND l.created_at < $4 AND ($7::text IS NULL OR sl.id = $7)
    ORDER BY l.created_at DESC, l.id DESC LIMIT $5 OFFSET $6`, [...scope, ...paging, input.locationId]);

  return {
    receipts: receipts.rows.slice(0, pageSize), transfers: transfers.rows.slice(0, pageSize),
    waste: waste.rows.slice(0, pageSize), recipes: recipes.rows.slice(0, pageSize), movements: movements.rows.slice(0, pageSize),
    page: input.page, hasMore: [receipts, transfers, waste, recipes, movements].some(({ rows }) => rows.length > pageSize)
  };
}
