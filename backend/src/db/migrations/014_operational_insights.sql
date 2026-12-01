ALTER TABLE order_lines ADD COLUMN recipe_version_id TEXT REFERENCES recipe_versions(id);

CREATE TABLE order_line_recipe_usage (
  order_line_id TEXT NOT NULL REFERENCES order_lines(id),
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  unit TEXT NOT NULL,
  quantity_per_item NUMERIC(18,6) NOT NULL CHECK (quantity_per_item > 0),
  PRIMARY KEY (order_line_id, ingredient_id)
);

CREATE TABLE pos_sales_review (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  source TEXT NOT NULL,
  event_key TEXT NOT NULL,
  external_item_code TEXT NOT NULL,
  sold_at TIMESTAMPTZ NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('QUARANTINED','READY_FOR_REVIEW')),
  issue TEXT,
  matched_recipe_version_id TEXT REFERENCES recipe_versions(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(branch_id,source,event_key)
);

CREATE INDEX pos_sales_review_branch_updated ON pos_sales_review(branch_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS reservations_branch_reserved ON reservations(branch_id,reserved_for);
CREATE INDEX IF NOT EXISTS queue_entries_branch_created ON queue_entries(branch_id,created_at);
CREATE INDEX IF NOT EXISTS orders_branch_sent ON orders(branch_id,sent_at) WHERE status='SENT';
CREATE INDEX IF NOT EXISTS ticket_snapshots_branch_served ON ticket_snapshots(branch_id,served_at) WHERE status='SERVED';

CREATE TABLE notification_devices (
  actor_id TEXT NOT NULL REFERENCES users(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios','android')),
  device_token TEXT NOT NULL,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id,branch_id,session_id,platform)
);
CREATE INDEX notification_devices_branch ON notification_devices(branch_id, refreshed_at DESC);
