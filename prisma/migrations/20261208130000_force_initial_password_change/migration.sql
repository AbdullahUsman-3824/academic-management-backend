ALTER TABLE "users"
  ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;

-- Existing student and faculty accounts were issued shared/default credentials.
UPDATE "users" AS u
SET "must_change_password" = true
FROM "roles" AS r
WHERE r."id" = u."role_id"
  AND lower(r."name") IN ('student', 'faculty');