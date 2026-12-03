CREATE TABLE branch_menu_availability (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SOLD_OUT', 'AVAILABLE')),
  ticket_id TEXT NOT NULL REFERENCES ticket_snapshots(id),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, menu_item_id)
);

CREATE INDEX branch_menu_availability_item_idx ON branch_menu_availability (menu_item_id);
CREATE INDEX branch_menu_availability_ticket_idx ON branch_menu_availability (ticket_id);
CREATE INDEX ticket_snapshots_branch_day_idx ON ticket_snapshots (branch_id, created_at);
