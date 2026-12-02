ALTER TABLE service_sessions
  ADD COLUMN merged_into_session_id TEXT REFERENCES service_sessions(id),
  ADD CONSTRAINT merged_session_must_be_closed
    CHECK (merged_into_session_id IS NULL OR (status = 'CLOSED' AND merged_into_session_id <> id));

CREATE INDEX service_sessions_merge_target_idx
  ON service_sessions(merged_into_session_id) WHERE merged_into_session_id IS NOT NULL;
