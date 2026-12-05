CREATE TABLE stock_day_lines (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  unit TEXT NOT NULL,
  opening_quantity NUMERIC(18,6) NOT NULL CHECK (opening_quantity >= 0),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  opened_by TEXT NOT NULL REFERENCES users(id),
  expected_demand NUMERIC(18,6) CHECK (expected_demand >= 0),
  forecast_sample_days INTEGER NOT NULL DEFAULT 0 CHECK (forecast_sample_days >= 0),
  reorder_point NUMERIC(18,6) CHECK (reorder_point >= 0),
  closing_quantity NUMERIC(18,6) CHECK (closing_quantity >= 0),
  closed_at TIMESTAMPTZ,
  closed_by TEXT REFERENCES users(id),
  served_usage NUMERIC(18,6) CHECK (served_usage >= 0),
  movement_delta NUMERIC(18,6),
  recorded_waste NUMERIC(18,6) CHECK (recorded_waste >= 0),
  PRIMARY KEY (branch_id, business_date, ingredient_id),
  CHECK ((closed_at IS NULL AND closed_by IS NULL AND closing_quantity IS NULL)
    OR (closed_at IS NOT NULL AND closed_by IS NOT NULL AND closing_quantity IS NOT NULL))
);

CREATE TABLE stock_day_incidents (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  category TEXT NOT NULL CHECK (category IN ('RUSH', 'WRONG_ITEM', 'SPILL_BREAKAGE', 'SPOILAGE', 'REPORTED_UNAUTHORIZED_USE', 'OTHER')),
  note TEXT NOT NULL,
  reported_by TEXT NOT NULL REFERENCES users(id),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  wastage_id TEXT UNIQUE REFERENCES wastage_records(id),
  task_id TEXT NOT NULL UNIQUE REFERENCES operational_tasks(id),
  FOREIGN KEY (branch_id, business_date, ingredient_id)
    REFERENCES stock_day_lines(branch_id, business_date, ingredient_id)
);

CREATE INDEX stock_day_incidents_branch_date_idx ON stock_day_incidents(branch_id, business_date, reported_at DESC);
CREATE INDEX stock_day_lines_ingredient_idx ON stock_day_lines(ingredient_id);
CREATE INDEX inventory_ledger_stock_day_idx ON inventory_ledger(location_id, ingredient_id, created_at);
