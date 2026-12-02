CREATE TABLE inventory_periods (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  business_date DATE NOT NULL,
  locked BOOLEAN NOT NULL,
  reason TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, business_date)
);

ALTER TABLE wastage_records ADD COLUMN business_date DATE;
UPDATE wastage_records w SET business_date = (w.created_at AT TIME ZONE b.timezone)::date
  FROM branches b WHERE b.id = w.branch_id;

CREATE FUNCTION set_wastage_business_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.business_date IS NULL THEN
    SELECT (NEW.created_at AT TIME ZONE timezone)::date INTO NEW.business_date FROM branches WHERE id = NEW.branch_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER set_wastage_business_date
  BEFORE INSERT ON wastage_records
  FOR EACH ROW EXECUTE FUNCTION set_wastage_business_date();

ALTER TABLE wastage_records ALTER COLUMN business_date SET NOT NULL;
CREATE INDEX wastage_records_branch_day_idx ON wastage_records(branch_id, business_date);
