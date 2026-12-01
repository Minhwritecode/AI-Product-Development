CREATE TABLE billing_policies (
  branch_id TEXT PRIMARY KEY REFERENCES branches(id),
  tax_bps INTEGER NOT NULL CHECK (tax_bps BETWEEN 0 AND 10000),
  service_bps INTEGER NOT NULL CHECK (service_bps BETWEEN 0 AND 10000),
  cashier_discount_limit BIGINT NOT NULL CHECK (cashier_discount_limit >= 0)
);

CREATE TABLE bills (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES service_sessions(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  shift_id TEXT REFERENCES shifts(id),
  status TEXT NOT NULL CHECK (status IN ('OPEN','REVIEW','PARTIALLY_PAID','PAID','VOIDED')),
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bills_current_session ON bills(session_id) WHERE status <> 'VOIDED';
CREATE INDEX bills_branch_day ON bills(branch_id, business_date, shift_id);

CREATE TABLE bill_payment_parts (
  bill_id TEXT NOT NULL REFERENCES bills(id),
  part_number INTEGER NOT NULL CHECK (part_number > 0),
  amount BIGINT NOT NULL CHECK (amount >= 0),
  line_ids JSONB NOT NULL DEFAULT '[]',
  PRIMARY KEY (bill_id, part_number)
);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL,
  part_number INTEGER NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  shift_id TEXT REFERENCES shifts(id),
  method TEXT NOT NULL CHECK (method IN ('CASH','CARD','TRANSFER','EWALLET')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','SUCCEEDED','FAILED','CANCELLED')),
  provider_ref TEXT UNIQUE,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (bill_id, part_number) REFERENCES bill_payment_parts(bill_id, part_number)
);
CREATE INDEX payments_bill ON payments(bill_id, part_number);
CREATE INDEX payments_branch_day ON payments(branch_id, business_date, shift_id);

CREATE TABLE payment_refunds (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  shift_id TEXT REFERENCES shifts(id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','SUCCEEDED','FAILED')),
  reason TEXT NOT NULL,
  provider_ref TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payment_refunds_payment ON payment_refunds(payment_id);
CREATE INDEX payment_refunds_branch_day ON payment_refunds(branch_id, business_date, shift_id);

CREATE TABLE bill_receipts (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL UNIQUE REFERENCES bills(id),
  snapshot JSONB NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE billing_day_closes (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  scope TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  snapshot JSONB NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, business_date, scope)
);

CREATE TABLE billing_command_replays (
  actor_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  response JSONB NOT NULL,
  PRIMARY KEY (actor_id, key)
);
CREATE TABLE billing_provider_events (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL
);
