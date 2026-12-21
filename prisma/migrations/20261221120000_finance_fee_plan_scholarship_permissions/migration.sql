-- Fee structures and scholarships are Finance Portal work. Grant the finance
-- role the matching permissions on databases that are already seeded; fresh
-- databases get them from the role-permission seed.

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'finance'
  AND p."name" IN (
    'batch_fee_plan:update',
    'scholarship:create',
    'scholarship:update'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
