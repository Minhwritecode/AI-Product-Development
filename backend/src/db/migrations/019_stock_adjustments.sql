ALTER TABLE inventory_ledger ADD COLUMN source_event_id TEXT REFERENCES inventory_ledger(id);

CREATE UNIQUE INDEX inventory_ledger_one_reversal_idx
  ON inventory_ledger(source_event_id) WHERE event_type = 'STOCK_REVERSAL';

CREATE TABLE stock_adjustments (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  source_event_id TEXT NOT NULL REFERENCES inventory_ledger(id),
  kind TEXT NOT NULL CHECK (kind IN ('ADJUSTMENT', 'REVERSAL')),
  quantity_delta NUMERIC(18,6) NOT NULL CHECK (quantity_delta <> 0),
  unit TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) >= 3),
  evidence TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'POSTED')),
  created_by TEXT NOT NULL REFERENCES users(id),
  reviewed_by TEXT REFERENCES users(id),
  review_reason TEXT,
  posted_event_id TEXT UNIQUE REFERENCES inventory_ledger(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (reviewed_by IS NULL OR reviewed_by <> created_by),
  CHECK ((status = 'POSTED') = (posted_event_id IS NOT NULL))
);

CREATE INDEX stock_adjustments_branch_idx ON stock_adjustments(branch_id, created_at DESC, id);
