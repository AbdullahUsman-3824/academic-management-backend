-- Finance users could not read their own session or log out, so the server kept
-- their login cookie after "Log out". Grant the same self-service permissions
-- the student and faculty roles have; fresh databases get them from the seed.

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'finance'
  AND p."name" IN ('auth:self:read', 'auth:self:logout')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
