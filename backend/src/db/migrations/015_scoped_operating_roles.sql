ALTER TABLE branch_memberships ADD COLUMN use_scoped_roles BOOLEAN NOT NULL DEFAULT false;

INSERT INTO roles (code, display_name) VALUES
  ('OWNER', 'Owner'), ('ADMIN', 'Admin'), ('MANAGER', 'Manager'),
  ('HOST', 'Host'), ('SERVER', 'Server'), ('KITCHEN', 'Kitchen'),
  ('BAR', 'Bar'), ('CASHIER', 'Cashier'), ('PURCHASING', 'Purchasing'), ('WAREHOUSE', 'Warehouse')
ON CONFLICT DO NOTHING;

CREATE TABLE branch_membership_roles (
  user_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  role_code TEXT NOT NULL REFERENCES roles(code),
  PRIMARY KEY (user_id, branch_id, role_code),
  FOREIGN KEY (user_id, branch_id) REFERENCES branch_memberships(user_id, branch_id) ON DELETE CASCADE
);

CREATE INDEX branch_membership_roles_role_idx ON branch_membership_roles(role_code);

CREATE VIEW branch_access_roles AS
SELECT membership.user_id, membership.branch_id, scoped.role_code
FROM branch_memberships AS membership
JOIN branch_membership_roles AS scoped USING (user_id, branch_id)
WHERE membership.use_scoped_roles
UNION ALL
SELECT membership.user_id, membership.branch_id, legacy.role_code
FROM branch_memberships AS membership
JOIN user_roles AS legacy USING (user_id)
WHERE NOT membership.use_scoped_roles;

INSERT INTO permissions (code, description) VALUES
  ('queue:read', 'Read FOH queue'), ('queue:write', 'Operate FOH queue'),
  ('reservation:read', 'Read reservations'), ('reservation:write', 'Manage reservations'),
  ('dashboard:read', 'Read operational dashboard'), ('branch:write', 'Configure branch settings'),
  ('area:write', 'Configure floor areas'), ('table:write', 'Configure restaurant tables'),
  ('staff:write', 'Manage branch staff'), ('shift:write', 'Manage branch shifts'),
  ('task:write', 'Manage branch tasks'),
  ('boh:read', 'Read branch BOH workspace'), ('po:write', 'Manage purchase orders'),
  ('receipt:confirm', 'Confirm warehouse goods receipts'),
  ('stock-request:submit', 'Request transfers into a branch'),
  ('stock-request:fulfill', 'Approve, reject or ship warehouse requests'),
  ('stock-request:accept', 'Accept transfers at a destination branch'),
  ('inventory:count', 'Record branch counts and wastage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT role_code, permissions.code
FROM (VALUES ('OWNER'), ('ADMIN')) AS access(role_code)
CROSS JOIN permissions
WHERE permissions.code IN ('boh:read','po:write','receipt:confirm','stock-request:submit','stock-request:fulfill','stock-request:accept','inventory:count',
  'queue:read','queue:write','reservation:read','reservation:write','dashboard:read',
  'area:write','table:write','staff:write','shift:write','task:write')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('HOST','queue:read'), ('HOST','queue:write'), ('HOST','reservation:read'), ('HOST','reservation:write'),
  ('SERVER','queue:read'), ('SERVER','queue:write'),
  ('MANAGER','queue:read'), ('MANAGER','queue:write'), ('MANAGER','reservation:read'), ('MANAGER','reservation:write'),
  ('MANAGER','staff:write'), ('MANAGER','shift:write'), ('MANAGER','task:write'),
  ('MANAGER','dashboard:read'), ('MANAGER','boh:read'), ('MANAGER','stock-request:submit'),
  ('MANAGER','stock-request:accept'), ('MANAGER','inventory:count'),
  ('PURCHASING','boh:read'), ('PURCHASING','po:write'),
  ('WAREHOUSE','boh:read'), ('WAREHOUSE','receipt:confirm'), ('WAREHOUSE','stock-request:fulfill')
ON CONFLICT DO NOTHING;

ALTER TABLE stock_locations ADD COLUMN restaurant_id TEXT REFERENCES restaurants(id);
CREATE INDEX stock_locations_restaurant_idx ON stock_locations(restaurant_id) WHERE kind = 'WAREHOUSE';

UPDATE stock_locations AS location
SET restaurant_id = branch.restaurant_id
FROM branches AS branch
WHERE location.branch_id = branch.id;

WITH owners AS (
  SELECT location_id, ingredient.restaurant_id
  FROM stock_balances balance JOIN ingredients ingredient ON ingredient.id = balance.ingredient_id
  UNION
  SELECT location_id, ingredient.restaurant_id
  FROM inventory_ledger ledger JOIN ingredients ingredient ON ingredient.id = ledger.ingredient_id
  UNION
  SELECT request.from_location_id, branch.restaurant_id
  FROM stock_requests request
  JOIN stock_locations location ON location.id = request.to_location_id
  JOIN branches branch ON branch.id = location.branch_id
), unambiguous AS (
  SELECT location_id, min(restaurant_id) AS restaurant_id FROM owners
  GROUP BY location_id HAVING count(*) = 1
)
UPDATE stock_locations AS location SET restaurant_id = unambiguous.restaurant_id
FROM unambiguous WHERE location.id = unambiguous.location_id AND location.kind = 'WAREHOUSE'
AND location.branch_id IS NULL;

-- An unused legacy warehouse may be assigned automatically only in a single-restaurant database.
UPDATE stock_locations AS location
SET restaurant_id = (SELECT min(id) FROM restaurants)
WHERE kind = 'WAREHOUSE' AND restaurant_id IS NULL
  AND (SELECT count(*) FROM restaurants) = 1;
