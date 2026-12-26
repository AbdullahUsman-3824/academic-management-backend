-- CreateEnum
CREATE TYPE "announcement_audience" AS ENUM ('ALL', 'STUDENTS', 'FACULTY');

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" "announcement_audience" NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "announcements_audience_created_at_idx" ON "announcements"("audience", "created_at");

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Permissions for databases that are already seeded; fresh databases get the
-- same rows from the permission and role-permission seeds.
INSERT INTO "permissions" ("id", "name")
SELECT gen_random_uuid(), v."name"
FROM (VALUES
    ('announcement:self:read'),
    ('announcement:create'),
    ('announcement:read'),
    ('announcement:update'),
    ('announcement:delete')
) AS v("name")
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p
  ON (r."name" = 'admin' AND p."name" LIKE 'announcement:%')
  OR (r."name" IN ('student', 'faculty') AND p."name" = 'announcement:self:read')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
