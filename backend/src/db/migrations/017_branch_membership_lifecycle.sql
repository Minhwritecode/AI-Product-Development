ALTER TABLE branch_memberships ADD COLUMN revoked_at TIMESTAMPTZ;

CREATE OR REPLACE VIEW branch_access_roles AS
SELECT membership.user_id, membership.branch_id, scoped.role_code
FROM branch_memberships AS membership
JOIN branch_membership_roles AS scoped USING (user_id, branch_id)
WHERE membership.use_scoped_roles AND membership.revoked_at IS NULL
UNION ALL
SELECT membership.user_id, membership.branch_id, legacy.role_code
FROM branch_memberships AS membership
JOIN user_roles AS legacy USING (user_id)
WHERE NOT membership.use_scoped_roles AND membership.revoked_at IS NULL;
