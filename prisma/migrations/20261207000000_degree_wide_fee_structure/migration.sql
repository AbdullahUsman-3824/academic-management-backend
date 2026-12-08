-- Degree-wide fee structure (per batch).
--
-- BatchFeePlan changes from "one fixed fee per batch + session + semester" to
-- ONE structure for the whole degree: recurring charges every semester plus
-- optional one-time charges on the first semester. Every change below is
-- additive or relaxes a constraint; no existing column/data is dropped.
--
--   * academic_session_id / semester_id / total_amount become nullable so the
--     degree-wide row can live without a scope. (The compound unique index
--     still exists and, in Postgres, NULL scope rows never collide.)
--   * recurring_charges / one_time_charges hold the new charge breakdown.
--   * Existing plans are preserved. For each batch, its most relevant plan
--     (ACTIVE first, then newest) becomes the degree-wide structure: its scope
--     is cleared and its old components/total are carried over as one
--     recurring charge. Older rows stay behind as legacy, untouched.

-- AlterTable
ALTER TABLE "batch_fee_plans" ALTER COLUMN "academic_session_id" DROP NOT NULL;
ALTER TABLE "batch_fee_plans" ALTER COLUMN "semester_id" DROP NOT NULL;
ALTER TABLE "batch_fee_plans" ALTER COLUMN "total_amount" DROP NOT NULL;

-- New structure columns
ALTER TABLE "batch_fee_plans" ADD COLUMN "recurring_charges" JSONB;
ALTER TABLE "batch_fee_plans" ADD COLUMN "one_time_charges" JSONB;

-- Backfill one degree-wide structure per batch from its best existing plan.
WITH picked AS (
  SELECT DISTINCT ON ("batch_id")
    "id",
    "components",
    "total_amount"
  FROM "batch_fee_plans"
  ORDER BY
    "batch_id",
    ("status" = 'ACTIVE') DESC,
    "created_at" DESC
)
UPDATE "batch_fee_plans" AS p
SET
  "academic_session_id" = NULL,
  "semester_id" = NULL,
  "recurring_charges" = CASE
    WHEN picked."components" IS NOT NULL THEN picked."components"
    WHEN picked."total_amount" IS NOT NULL THEN jsonb_build_array(
      jsonb_build_object(
        'name', 'Semester Fee',
        'amount', picked."total_amount"::float8
      )
    )
    ELSE '[]'::jsonb
  END,
  "one_time_charges" = '[]'::jsonb,
  "status" = 'ACTIVE'
FROM picked
WHERE p."id" = picked."id";

-- Structure lookups filter on batch_id with a null scope.
CREATE INDEX IF NOT EXISTS "batch_fee_plans_batch_id_idx"
  ON "batch_fee_plans" ("batch_id");
