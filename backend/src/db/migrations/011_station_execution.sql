ALTER TABLE ticket_snapshots
  ADD COLUMN ready_at TIMESTAMPTZ,
  ADD COLUMN handover JSONB,
  ADD COLUMN shortage JSONB;

CREATE TABLE station_command_replays (
  actor_id TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  response JSONB NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);

UPDATE ticket_snapshots ticket
SET snapshot = jsonb_set(ticket.snapshot, '{lines}', normalized.lines)
FROM (
  SELECT t.id, jsonb_agg(
    CASE WHEN item.line ? 'menu_item_id' THEN jsonb_strip_nulls(jsonb_build_object(
      'menuItemId', item.line -> 'menu_item_id',
      'itemName', item.line -> 'item_name',
      'quantity', item.line -> 'quantity',
      'stationCode', item.line -> 'station_code',
      'modifierOptionIds', item.line -> 'modifiers',
      'allergenNote', item.line -> 'allergen_note',
      'guestNote', item.line -> 'guest_note'
    )) ELSE item.line END ORDER BY item.position
  ) AS lines
  FROM ticket_snapshots t
  CROSS JOIN LATERAL jsonb_array_elements(t.snapshot -> 'lines') WITH ORDINALITY AS item(line, position)
  GROUP BY t.id
  HAVING bool_or(item.line ? 'menu_item_id')
) normalized
WHERE normalized.id = ticket.id;
