CREATE TABLE shift_incident_acknowledgements (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('TICKET_DELAY', 'TICKET_SHORTAGE', 'QR_REQUEST', 'CLEANING', 'STOCK_ALERT')),
  occurred_at TIMESTAMPTZ NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT NOT NULL,
  UNIQUE (actor_id, idempotency_key)
);

CREATE INDEX shift_incident_acknowledgements_branch_received
  ON shift_incident_acknowledgements(branch_id, acknowledged_at DESC);
