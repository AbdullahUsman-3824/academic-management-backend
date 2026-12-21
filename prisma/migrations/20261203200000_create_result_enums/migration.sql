-- The next migration (20261203210401_statuses) uses these two enums, but no
-- migration ever created them, so building an empty database stopped there.
-- Databases that already have them are left unchanged.

DO $$
BEGIN
  IF to_regtype('"CourseResult"') IS NULL THEN
    CREATE TYPE "CourseResult" AS ENUM ('PASS', 'FAIL');
  END IF;

  IF to_regtype('"ResultStatus"') IS NULL THEN
    CREATE TYPE "ResultStatus" AS ENUM ('DRAFT', 'FINALIZED');
  END IF;
END
$$;
