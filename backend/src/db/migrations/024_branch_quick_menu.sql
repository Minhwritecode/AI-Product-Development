CREATE TABLE branch_quick_menu_items (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  name_vi TEXT NOT NULL CHECK (char_length(btrim(name_vi)) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 120),
  prep_min_minutes INTEGER NOT NULL CHECK (prep_min_minutes > 0),
  prep_max_minutes INTEGER NOT NULL CHECK (prep_max_minutes BETWEEN prep_min_minutes AND 180),
  enabled BOOLEAN NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (branch_id, menu_item_id)
);

CREATE INDEX branch_quick_menu_items_menu_item_idx ON branch_quick_menu_items(menu_item_id);
