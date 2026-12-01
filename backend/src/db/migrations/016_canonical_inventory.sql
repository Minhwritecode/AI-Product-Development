ALTER TABLE idempotency_records ADD COLUMN request_fingerprint TEXT;
ALTER TABLE stock_balances ADD COLUMN reconciliation_required BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX inventory_ledger_location_ingredient_idx ON inventory_ledger(location_id, ingredient_id);


CREATE FUNCTION inventory_stock_factor(ingredient_key TEXT, source_unit TEXT)
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
  SELECT CASE
    WHEN source_unit = ingredient.stock_unit THEN 1::numeric
    WHEN source_unit = ingredient.purchase_unit THEN ingredient.purchase_to_stock
    WHEN source.dimension = canonical.dimension THEN source.to_base / canonical.to_base
  END
  FROM ingredients ingredient
  LEFT JOIN unit_catalog source ON source.code = source_unit
  LEFT JOIN unit_catalog canonical ON canonical.code = ingredient.stock_unit
  WHERE ingredient.id = ingredient_key
$$;

-- Convert legacy projections only when all known movements used their recorded
-- balance unit. Mixed historical units need physical reconciliation first.
UPDATE stock_balances balance SET reconciliation_required = true
WHERE EXISTS (
  SELECT 1 FROM inventory_ledger ledger
  WHERE ledger.location_id = balance.location_id AND ledger.ingredient_id = balance.ingredient_id
    AND ledger.unit <> balance.unit
);

WITH convertible AS (
  SELECT balance.location_id, balance.ingredient_id, ingredient.stock_unit,
         round(balance.quantity * inventory_stock_factor(balance.ingredient_id, balance.unit), 6) AS quantity
  FROM stock_balances balance JOIN ingredients ingredient ON ingredient.id = balance.ingredient_id
  WHERE balance.unit <> ingredient.stock_unit AND NOT balance.reconciliation_required
)
UPDATE stock_balances balance SET quantity = converted.quantity, unit = converted.stock_unit
FROM convertible converted
WHERE balance.location_id = converted.location_id AND balance.ingredient_id = converted.ingredient_id
  AND converted.quantity IS NOT NULL AND converted.quantity < 1000000000000;

UPDATE stock_balances balance SET reconciliation_required = true
FROM ingredients ingredient
WHERE ingredient.id = balance.ingredient_id AND balance.unit <> ingredient.stock_unit;

WITH convertible AS (
  SELECT point.location_id, point.ingredient_id, ingredient.stock_unit,
         round(point.reorder_point * inventory_stock_factor(point.ingredient_id, point.unit), 6) AS quantity
  FROM stock_reorder_points point JOIN ingredients ingredient ON ingredient.id = point.ingredient_id
  WHERE point.unit <> ingredient.stock_unit
)
UPDATE stock_reorder_points point SET reorder_point = converted.quantity, unit = converted.stock_unit
FROM convertible converted
WHERE point.location_id = converted.location_id AND point.ingredient_id = converted.ingredient_id
  AND converted.quantity IS NOT NULL AND converted.quantity < 1000000000000;

CREATE VIEW inventory_ledger_stock_units AS
SELECT ledger.id, ledger.location_id, ledger.ingredient_id,
  COALESCE(round(ledger.quantity_delta * inventory_stock_factor(ledger.ingredient_id, ledger.unit), 6), ledger.quantity_delta) AS quantity_delta,
  CASE WHEN inventory_stock_factor(ledger.ingredient_id, ledger.unit) IS NULL THEN ledger.unit ELSE ingredient.stock_unit END AS unit,
  ledger.event_type, ledger.source_type, ledger.source_id, ledger.created_at
FROM inventory_ledger ledger JOIN ingredients ingredient ON ingredient.id = ledger.ingredient_id;
