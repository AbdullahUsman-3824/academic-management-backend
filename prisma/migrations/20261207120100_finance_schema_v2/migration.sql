-- Normalized finance schema v2.
--
-- BatchFeePlan becomes a versioned, degree-wide structure with a flat
-- FeePlanComponent table. Exactly one ACTIVE plan may exist per batch (partial
-- unique index). Only one live (ISSUED) challan may exist per record and
-- installment (partial unique index). Payments gain verification / rejection /
-- reversal audit columns. Existing data is migrated in place; nothing is
-- dropped that is not superseded.

-- =====================================================
-- BatchFeePlan: versioning + name backfill
-- =====================================================

ALTER TABLE "batch_fee_plans" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

UPDATE "batch_fee_plans"
SET "name" = 'Batch fee structure'
WHERE "name" IS NULL OR btrim("name") = '';
ALTER TABLE "batch_fee_plans" ALTER COLUMN "name" SET NOT NULL;

-- Pick one canonical plan per batch (degree-wide row first, then ACTIVE, then
-- newest). It becomes version 1 / ACTIVE; any other plan is archived.
WITH ranked AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "batch_id"
      ORDER BY
        ("academic_session_id" IS NULL) DESC,
        ("status" = 'ACTIVE') DESC,
        "created_at" DESC
    ) AS rn
  FROM "batch_fee_plans"
)
UPDATE "batch_fee_plans" AS p
SET
  "version" = r.rn,
  "status" = CASE
    WHEN r.rn = 1 THEN 'ACTIVE'::"FeePlanStatus"
    ELSE 'ARCHIVED'::"FeePlanStatus"
  END
FROM ranked AS r
WHERE p."id" = r."id";

-- =====================================================
-- FeePlanComponent (flat, typed components)
-- =====================================================

CREATE TABLE "fee_plan_components" (
    "id" UUID NOT NULL,
    "batch_fee_plan_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" TEXT NOT NULL,
    "type" "FeeComponentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fee_plan_components_pkey" PRIMARY KEY ("id")
);

-- Carry the canonical plan's charges into rows. Recurring charges win; legacy
-- flat components are the fallback; a flat total is the last resort.
WITH charge_rows AS (
  SELECT
    p."id" AS plan_id,
    ch ->> 'name' AS name,
    COALESCE((ch ->> 'amount')::numeric, 0) AS amount,
    'RECURRING'::"FeeComponentType" AS type,
    ord AS ord
  FROM "batch_fee_plans" AS p
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(p."recurring_charges", '[]'::jsonb)
  ) WITH ORDINALITY AS r(ch, ord)
  WHERE p."version" = 1

  UNION ALL

  SELECT
    p."id",
    ch ->> 'name',
    COALESCE((ch ->> 'amount')::numeric, 0),
    'ONE_TIME'::"FeeComponentType",
    1000 + ord
  FROM "batch_fee_plans" AS p
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(p."one_time_charges", '[]'::jsonb)
  ) WITH ORDINALITY AS r(ch, ord)
  WHERE p."version" = 1
    AND jsonb_array_length(COALESCE(p."recurring_charges", '[]'::jsonb)) > 0

  UNION ALL

  SELECT
    p."id",
    ch ->> 'name',
    COALESCE((ch ->> 'amount')::numeric, 0),
    'RECURRING'::"FeeComponentType",
    ord
  FROM "batch_fee_plans" AS p
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(p."components", '[]'::jsonb)
  ) WITH ORDINALITY AS r(ch, ord)
  WHERE p."version" = 1
    AND jsonb_array_length(COALESCE(p."recurring_charges", '[]'::jsonb)) = 0

  UNION ALL

  SELECT
    p."id",
    'Semester Fee',
    p."total_amount",
    'RECURRING'::"FeeComponentType",
    1
  FROM "batch_fee_plans" AS p
  WHERE p."version" = 1
    AND p."total_amount" IS NOT NULL
    AND jsonb_array_length(COALESCE(p."recurring_charges", '[]'::jsonb)) = 0
    AND jsonb_array_length(COALESCE(p."components", '[]'::jsonb)) = 0
),
cleaned AS (
  SELECT
    plan_id,
    btrim(name) AS name,
    amount,
    type,
    ord,
    trim(both '_' from left(
      regexp_replace(lower(btrim(name)), '[^a-z0-9]+', '_', 'g'),
      40
    )) AS base_code
  FROM charge_rows
  WHERE amount > 0 AND btrim(COALESCE(name, '')) <> ''
),
coded AS (
  SELECT
    plan_id,
    name,
    amount,
    type,
    ord,
    CASE
      WHEN row_number() OVER (PARTITION BY plan_id, base_code ORDER BY ord) = 1
        THEN base_code
      ELSE base_code || '_' || row_number() OVER (PARTITION BY plan_id, base_code ORDER BY ord)
    END AS code
  FROM cleaned
)
INSERT INTO "fee_plan_components" (
  "id", "batch_fee_plan_id", "code", "name", "type", "amount",
  "display_order", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(),
  c.plan_id,
  CASE WHEN c.code = '' THEN 'component_' || c.ord ELSE c.code END,
  c.name,
  c.type,
  c.amount,
  c.ord,
  now(),
  now()
FROM coded AS c;

ALTER TABLE "fee_plan_components"
  ADD CONSTRAINT "fee_plan_components_batch_fee_plan_id_fkey"
  FOREIGN KEY ("batch_fee_plan_id") REFERENCES "batch_fee_plans"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "fee_plan_components_batch_fee_plan_id_code_key"
  ON "fee_plan_components"("batch_fee_plan_id", "code");
CREATE INDEX "fee_plan_components_batch_fee_plan_id_type_idx"
  ON "fee_plan_components"("batch_fee_plan_id", "type");

-- =====================================================
-- Drop the superseded BatchFeePlan scope/JSON columns
-- =====================================================

ALTER TABLE "batch_fee_plans" DROP CONSTRAINT "batch_fee_plans_academic_session_id_fkey";
ALTER TABLE "batch_fee_plans" DROP CONSTRAINT "batch_fee_plans_semester_id_fkey";

DROP INDEX "batch_fee_plans_batch_id_academic_session_id_semester_id_key";
DROP INDEX "batch_fee_plans_academic_session_id_idx";
DROP INDEX "batch_fee_plans_semester_id_idx";
DROP INDEX "batch_fee_plans_batch_id_idx";

ALTER TABLE "batch_fee_plans"
  DROP COLUMN "academic_session_id",
  DROP COLUMN "semester_id",
  DROP COLUMN "total_amount",
  DROP COLUMN "recurring_charges",
  DROP COLUMN "one_time_charges",
  DROP COLUMN "components",
  DROP COLUMN "due_date";

CREATE UNIQUE INDEX "batch_fee_plans_batch_id_version_key"
  ON "batch_fee_plans"("batch_id", "version");
CREATE INDEX "batch_fee_plans_batch_id_status_idx"
  ON "batch_fee_plans"("batch_id", "status");

-- Business rule: only one ACTIVE plan per batch.
CREATE UNIQUE INDEX "batch_fee_plans_one_active_per_batch"
  ON "batch_fee_plans"("batch_id")
  WHERE "status" = 'ACTIVE';

-- =====================================================
-- StudentFeeRecord: one record per academic record
-- =====================================================

UPDATE "student_fee_records"
SET "components_snapshot" = '[]'::jsonb
WHERE "components_snapshot" IS NULL;
ALTER TABLE "student_fee_records"
  ALTER COLUMN "components_snapshot" SET NOT NULL;

DROP INDEX "student_fee_records_student_academic_record_id_batch_fee_pl_key";
DROP INDEX "student_fee_records_student_id_idx";
DROP INDEX "student_fee_records_status_idx";

CREATE UNIQUE INDEX "student_fee_records_student_academic_record_id_key"
  ON "student_fee_records"("student_academic_record_id");
CREATE INDEX "student_fee_records_student_id_status_idx"
  ON "student_fee_records"("student_id", "status");
CREATE INDEX "student_fee_records_status_due_date_idx"
  ON "student_fee_records"("status", "due_date");

-- =====================================================
-- FeeInstallment: restrict deletion + status index
-- =====================================================

ALTER TABLE "fee_installments"
  DROP CONSTRAINT "fee_installments_student_fee_record_id_fkey";
ALTER TABLE "fee_installments"
  ADD CONSTRAINT "fee_installments_student_fee_record_id_fkey"
  FOREIGN KEY ("student_fee_record_id") REFERENCES "student_fee_records"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "fee_installments_student_fee_record_id_idx";
CREATE INDEX "fee_installments_student_fee_record_id_status_idx"
  ON "fee_installments"("student_fee_record_id", "status");
CREATE INDEX "fee_installments_status_due_date_idx"
  ON "fee_installments"("status", "due_date");

-- =====================================================
-- Scholarship: component code + approval timestamp
-- =====================================================

ALTER TABLE "scholarships" RENAME COLUMN "component_label" TO "component_code";
ALTER TABLE "scholarships" ADD COLUMN "approved_at" TIMESTAMP(3);
UPDATE "scholarships"
SET "approved_at" = "created_at"
WHERE "approved_by_id" IS NOT NULL AND "approved_at" IS NULL;
ALTER TABLE "scholarships" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- =====================================================
-- FeeVoucher: type + duplicate live challan protection
-- =====================================================

-- Keep the newest live challan for each record/installment; cancel older
-- duplicates so the unique index below can be created.
WITH live AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY
        "student_fee_record_id",
        COALESCE("installment_id", '00000000-0000-0000-0000-000000000000'::uuid)
      ORDER BY "created_at" DESC, "id" DESC
    ) AS rn
  FROM "fee_vouchers"
  WHERE "status" = 'ISSUED'
)
UPDATE "fee_vouchers" AS v
SET "status" = 'CANCELLED'
FROM live AS l
WHERE v."id" = l."id" AND l.rn > 1;

ALTER TABLE "fee_vouchers" ADD COLUMN "type" "VoucherType";
UPDATE "fee_vouchers"
SET "type" = CASE
  WHEN "installment_id" IS NULL THEN 'FULL'::"VoucherType"
  ELSE 'INSTALLMENT'::"VoucherType"
END;
ALTER TABLE "fee_vouchers" ALTER COLUMN "type" SET NOT NULL;

ALTER TABLE "fee_vouchers"
  ALTER COLUMN "valid_from" TYPE TIMESTAMPTZ(6)
  USING "valid_from" AT TIME ZONE 'UTC';
ALTER TABLE "fee_vouchers"
  ALTER COLUMN "valid_until" TYPE TIMESTAMPTZ(6)
  USING "valid_until" AT TIME ZONE 'UTC';

DROP INDEX "fee_vouchers_student_fee_record_id_idx";
DROP INDEX "fee_vouchers_installment_id_idx";
CREATE INDEX "fee_vouchers_student_fee_record_id_status_idx"
  ON "fee_vouchers"("student_fee_record_id", "status");
CREATE INDEX "fee_vouchers_installment_id_status_idx"
  ON "fee_vouchers"("installment_id", "status");

-- Business rule: at most one live challan per record (and per installment).
CREATE UNIQUE INDEX "fee_vouchers_active_unique"
  ON "fee_vouchers" (
    "student_fee_record_id",
    COALESCE("installment_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "status" = 'ISSUED';

-- =====================================================
-- PaymentRecord: verification / rejection / reversal trail
-- =====================================================

ALTER TABLE "payment_records"
  ADD COLUMN "attachment_url" TEXT,
  ADD COLUMN "verified_by_id" UUID,
  ADD COLUMN "verified_at" TIMESTAMP(3),
  ADD COLUMN "rejected_by_id" UUID,
  ADD COLUMN "rejected_at" TIMESTAMP(3),
  ADD COLUMN "rejection_reason" VARCHAR(500),
  ADD COLUMN "reversed_at" TIMESTAMP(3),
  ADD COLUMN "reversed_by_id" UUID,
  ADD COLUMN "reversal_reason" VARCHAR(500);

ALTER TABLE "payment_records"
  ALTER COLUMN "paid_at" TYPE TIMESTAMPTZ(6)
  USING "paid_at" AT TIME ZONE 'UTC';

ALTER TABLE "payment_records"
  ADD CONSTRAINT "payment_records_verified_by_id_fkey"
  FOREIGN KEY ("verified_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payment_records"
  ADD CONSTRAINT "payment_records_rejected_by_id_fkey"
  FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payment_records"
  ADD CONSTRAINT "payment_records_reversed_by_id_fkey"
  FOREIGN KEY ("reversed_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "payment_records_transaction_ref_idx"
  ON "payment_records"("transaction_ref");

-- =====================================================
-- AuditLog: UUID entity ids + actor name snapshot
-- =====================================================

UPDATE "finance_audit_logs"
SET "entity_id" = CASE
  WHEN "entity_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN "entity_id"
  WHEN strpos("entity_id", ':') > 0
    THEN right("entity_id", 36)
  ELSE '00000000-0000-0000-0000-000000000000'
END;

ALTER TABLE "finance_audit_logs"
  ALTER COLUMN "entity_id" TYPE UUID
  USING "entity_id"::uuid;

ALTER TABLE "finance_audit_logs" ADD COLUMN "actor_name" VARCHAR(150);
