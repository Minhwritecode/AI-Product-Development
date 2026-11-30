ALTER TABLE notification_events
  ADD COLUMN delivered_at TIMESTAMPTZ,
  ADD COLUMN delivery_error TEXT;
