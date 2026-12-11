-- Payment deadlines move onto the issued voucher itself.
--
-- A FeeVoucher now carries exactly one due date. Every existing voucher row
-- has a valid_until deadline, so migrate that value into the new due_date
-- column before the old visibility window is dropped. Student fee records and
-- installments no longer carry deadlines, and the per-semester due date
-- setting is superseded and removed.

-- =====================================================
-- FeeVoucher: due date owns the deadline
-- =====================================================

ALTER TABLE "fee_vouchers" ADD COLUMN "due_date" DATE;

UPDATE "fee_vouchers"
SET "due_date" = ("valid_until" AT TIME ZONE 'UTC')::date
WHERE "due_date" IS NULL;

ALTER TABLE "fee_vouchers" ALTER COLUMN "due_date" SET NOT NULL;

DROP INDEX IF EXISTS "fee_vouchers_status_valid_until_idx";
CREATE INDEX "fee_vouchers_status_due_date_idx"
  ON "fee_vouchers"("status", "due_date");

ALTER TABLE "fee_vouchers"
  DROP COLUMN "valid_from",
  DROP COLUMN "valid_until";

-- =====================================================
-- StudentFeeRecord / FeeInstallment: deadlines are voucher-only
-- =====================================================

DROP INDEX IF EXISTS "student_fee_records_status_due_date_idx";
ALTER TABLE "student_fee_records" DROP COLUMN "due_date";

DROP INDEX IF EXISTS "fee_installments_status_due_date_idx";
ALTER TABLE "fee_installments" DROP COLUMN "due_date";

-- =====================================================
-- SemesterDueDate: superseded by FeeVoucher.dueDate
-- =====================================================

DROP TABLE "semester_due_dates";

DELETE FROM "role_permissions" rp
USING "permissions" p
WHERE rp."permission_id" = p."id"
  AND p."name" IN ('semester_due_date:read', 'semester_due_date:update');

DELETE FROM "permissions"
WHERE "name" IN ('semester_due_date:read', 'semester_due_date:update');
