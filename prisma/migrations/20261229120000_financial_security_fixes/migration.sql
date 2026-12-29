-- Financial security fixes.
--
-- Written so that existing rows cannot make it fail: new rules are added NOT
-- VALID (they bind new writes only) and old duplicate bank references keep
-- their rows but only the first one holds the unique key.

-- 1. Sessions can be revoked -------------------------------------------------
ALTER TABLE "users" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;

-- 2. Fee plans are activated by a second person -------------------------------
ALTER TABLE "batch_fee_plans"
  ADD COLUMN "proposed_by_id" UUID,
  ADD COLUMN "activated_by_id" UUID,
  ADD COLUMN "activated_at" TIMESTAMP(3);

-- 3. Scholarships: one-time grants and two-person revocation ------------------
ALTER TABLE "scholarships"
  ADD COLUMN "applied_record_id" UUID,
  ADD COLUMN "revoke_requested_by_id" UUID,
  ADD COLUMN "revoke_requested_at" TIMESTAMP(3),
  ADD COLUMN "revoke_reason" VARCHAR(500);
CREATE INDEX "scholarships_applied_record_id_idx" ON "scholarships"("applied_record_id");

-- 4. Challans: late fine already charged, and fine waivers --------------------
ALTER TABLE "fee_vouchers"
  ADD COLUMN "late_fine_charged" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "waiver_fine_amount" DECIMAL(12,2),
  ADD COLUMN "waiver_requested_by_id" UUID,
  ADD COLUMN "waiver_requested_at" TIMESTAMP(3),
  ADD COLUMN "waiver_reason" VARCHAR(500);

-- A fine already applied to an open challan must not be charged a second time
-- when that challan is reissued.
UPDATE "fee_vouchers" v
SET "late_fine_charged" = LEAST(v."fine_amount", a."amount")
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "amount"
  FROM "finance_audit_logs"
  WHERE "entity" = 'FeeVoucher' AND "action" = 'apply_fine' AND "amount" IS NOT NULL
  ORDER BY "entity_id", "created_at" DESC
) a
WHERE a."entity_id" = v."id" AND v."status" IN ('ISSUED', 'EXPIRED');

-- 5. Payments: fine held until approval, unique bank references, exact reversal
ALTER TABLE "payment_records"
  ADD COLUMN "fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "reference_key" VARCHAR(160),
  ADD COLUMN "request_id" UUID,
  ADD COLUMN "allocations" JSONB;
CREATE UNIQUE INDEX "payment_records_request_id_key" ON "payment_records"("request_id");
CREATE INDEX "payment_records_reversed_at_idx" ON "payment_records"("reversed_at");

UPDATE "payment_records" p
SET "reference_key" = k."norm"
FROM (
  SELECT "id", "norm",
         ROW_NUMBER() OVER (PARTITION BY "norm" ORDER BY "created_at", "id") AS "rank"
  FROM (
    SELECT "id", "created_at",
           LEFT(LOWER(REGEXP_REPLACE("transaction_ref", '[^A-Za-z0-9]', '', 'g')), 160) AS "norm"
    FROM "payment_records"
    WHERE "status" IN ('PENDING', 'VERIFIED')
      AND "method" <> 'CASH'
      AND "transaction_ref" IS NOT NULL
  ) n
  WHERE "norm" <> ''
) k
WHERE k."id" = p."id" AND k."rank" = 1;

-- One bank transfer is credited once. Rejecting or reversing frees it again.
CREATE UNIQUE INDEX "payment_records_reference_key_active_unique"
  ON "payment_records"("reference_key")
  WHERE "reference_key" IS NOT NULL AND "status" IN ('PENDING', 'VERIFIED');

-- 6. Audit log: names are always filled in, rows can never change -------------
ALTER TABLE "finance_audit_logs" DROP CONSTRAINT IF EXISTS "finance_audit_logs_actor_id_fkey";

UPDATE "finance_audit_logs" a
SET "actor_name" = LEFT(u."username", 150)
FROM "users" u
WHERE a."actor_id" = u."id" AND a."actor_name" IS NULL;

CREATE FUNCTION "audit_fill_actor_name"() RETURNS trigger AS $$
BEGIN
  IF NEW."actor_name" IS NULL AND NEW."actor_id" IS NOT NULL THEN
    SELECT LEFT("username", 150) INTO NEW."actor_name" FROM "users" WHERE "id" = NEW."actor_id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "audit_refuse_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The audit log is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "finance_audit_logs_actor_name"
  BEFORE INSERT ON "finance_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_fill_actor_name"();
CREATE TRIGGER "finance_audit_logs_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "finance_audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_refuse_change"();
CREATE TRIGGER "system_setting_audit_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "system_setting_audit"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_refuse_change"();

-- 7. Money can never go negative or be collected beyond what is owed ----------
ALTER TABLE "fee_plan_components"
  ADD CONSTRAINT "fee_plan_components_amount_check" CHECK ("amount" > 0) NOT VALID;
ALTER TABLE "student_fee_records"
  ADD CONSTRAINT "student_fee_records_money_check" CHECK (
    "total_amount" >= 0 AND "discount_amount" >= 0 AND "fine_amount" >= 0
    AND "paid_amount" >= 0 AND "net_amount" >= 0
  ) NOT VALID;
ALTER TABLE "fee_installments"
  ADD CONSTRAINT "fee_installments_money_check" CHECK (
    "amount" >= 0 AND "fine_amount" >= 0 AND "paid_amount" >= 0
  ) NOT VALID;
ALTER TABLE "fee_vouchers"
  ADD CONSTRAINT "fee_vouchers_money_check" CHECK (
    "amount_due" >= 0 AND "fine_amount" >= 0 AND "total_amount" >= 0
    AND "late_fine_charged" >= 0
  ) NOT VALID;
ALTER TABLE "payment_records"
  ADD CONSTRAINT "payment_records_money_check" CHECK ("amount" > 0 AND "fine_amount" >= 0) NOT VALID;
ALTER TABLE "scholarships"
  ADD CONSTRAINT "scholarships_value_check" CHECK (
    "value" >= 0 AND ("type" <> 'PERCENTAGE' OR "value" <= 100)
  ) NOT VALID;

-- A trigger instead of a CHECK: a fee that was over-collected in the past must
-- stay editable, so that the extra payment can be reversed.
CREATE FUNCTION "refuse_over_collection"() RETURNS trigger AS $$
DECLARE
  payable DECIMAL(14,2);
BEGIN
  IF TG_TABLE_NAME = 'student_fee_records' THEN
    payable := NEW."net_amount" + NEW."fine_amount";
  ELSE
    payable := NEW."amount" + NEW."fine_amount";
  END IF;
  IF NEW."paid_amount" > OLD."paid_amount" AND NEW."paid_amount" > payable THEN
    RAISE EXCEPTION 'Payment exceeds the amount owed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "student_fee_records_no_over_collection"
  BEFORE UPDATE ON "student_fee_records"
  FOR EACH ROW EXECUTE FUNCTION "refuse_over_collection"();
CREATE TRIGGER "fee_installments_no_over_collection"
  BEFORE UPDATE ON "fee_installments"
  FOR EACH ROW EXECUTE FUNCTION "refuse_over_collection"();

-- 8. Faculty accounts get their own first password; students keep one default --
DELETE FROM "system_settings"
WHERE "key" = 'faculty.defaultPassword';
