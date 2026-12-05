-- CreateEnum
CREATE TYPE "FeePlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FeeRecordStatus" AS ENUM ('PENDING', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InstallmentStatus" AS ENUM ('PENDING', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ScholarshipType" AS ENUM ('PERCENTAGE', 'FIXED');

-- CreateEnum
CREATE TYPE "ScholarshipScope" AS ENUM ('ALL_COMPONENTS', 'COMPONENT');

-- CreateEnum
CREATE TYPE "ScholarshipStatus" AS ENUM ('ACTIVE', 'REJECTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "VoucherStatus" AS ENUM ('ISSUED', 'PAID', 'EXPIRED', 'CANCELLED', 'REISSUED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK', 'JAZZCASH', 'EASYPAISA', 'ONLINE');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'REVERSED');

-- CreateTable
CREATE TABLE "batch_fee_plans" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "academic_session_id" UUID NOT NULL,
    "semester_id" UUID NOT NULL,
    "name" TEXT,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "installment_count" INTEGER NOT NULL DEFAULT 1,
    "due_date" DATE NOT NULL,
    "grace_days" INTEGER NOT NULL DEFAULT 0,
    "daily_fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "fine_cap" DECIMAL(12,2),
    "components" JSONB,
    "status" "FeePlanStatus" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "batch_fee_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_fee_records" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "student_academic_record_id" UUID NOT NULL,
    "batch_fee_plan_id" UUID NOT NULL,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paid_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net_amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "grace_days" INTEGER NOT NULL DEFAULT 0,
    "daily_fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "fine_cap" DECIMAL(12,2),
    "installment_count" INTEGER NOT NULL DEFAULT 1,
    "components_snapshot" JSONB,
    "scholarship_snapshot" JSONB,
    "status" "FeeRecordStatus" NOT NULL DEFAULT 'PENDING',
    "finalized_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "student_fee_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_installments" (
    "id" UUID NOT NULL,
    "student_fee_record_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paid_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "InstallmentStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "fee_installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scholarships" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "type" "ScholarshipType" NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "scope" "ScholarshipScope" NOT NULL DEFAULT 'ALL_COMPONENTS',
    "component_label" TEXT,
    "recurring" BOOLEAN NOT NULL DEFAULT true,
    "effective_from_semester_id" UUID,
    "effective_until_semester_id" UUID,
    "status" "ScholarshipStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" VARCHAR(500),
    "approved_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "scholarships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_vouchers" (
    "id" UUID NOT NULL,
    "student_fee_record_id" UUID NOT NULL,
    "installment_id" UUID,
    "voucher_no" TEXT NOT NULL,
    "amount_due" DECIMAL(12,2) NOT NULL,
    "fine_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_until" TIMESTAMP(3) NOT NULL,
    "payment_channel" TEXT,
    "bank_name" TEXT,
    "bank_branch" TEXT,
    "iban" VARCHAR(64),
    "snapshot_json" JSONB NOT NULL,
    "status" "VoucherStatus" NOT NULL DEFAULT 'ISSUED',
    "reissued_from_id" UUID,
    "printed_at" TIMESTAMP(3),
    "printed_by_id" UUID,
    "issued_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "fee_vouchers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_records" (
    "id" UUID NOT NULL,
    "student_fee_record_id" UUID NOT NULL,
    "voucher_id" UUID,
    "installment_id" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "transaction_ref" TEXT,
    "bank_name" TEXT,
    "paid_at" TIMESTAMP(3) NOT NULL,
    "received_by_id" UUID NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "remarks" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "payment_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_audit_logs" (
    "id" UUID NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "amount" DECIMAL(12,2),
    "before_json" JSONB,
    "after_json" JSONB,
    "remarks" VARCHAR(500),
    "actor_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "batch_fee_plans_academic_session_id_idx" ON "batch_fee_plans"("academic_session_id");

-- CreateIndex
CREATE INDEX "batch_fee_plans_semester_id_idx" ON "batch_fee_plans"("semester_id");

-- CreateIndex
CREATE UNIQUE INDEX "batch_fee_plans_batch_id_academic_session_id_semester_id_key" ON "batch_fee_plans"("batch_id", "academic_session_id", "semester_id");

-- CreateIndex
CREATE INDEX "student_fee_records_student_id_idx" ON "student_fee_records"("student_id");

-- CreateIndex
CREATE INDEX "student_fee_records_batch_fee_plan_id_idx" ON "student_fee_records"("batch_fee_plan_id");

-- CreateIndex
CREATE INDEX "student_fee_records_status_idx" ON "student_fee_records"("status");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_records_student_academic_record_id_batch_fee_pl_key" ON "student_fee_records"("student_academic_record_id", "batch_fee_plan_id");

-- CreateIndex
CREATE INDEX "fee_installments_student_fee_record_id_idx" ON "fee_installments"("student_fee_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_installments_student_fee_record_id_sequence_key" ON "fee_installments"("student_fee_record_id", "sequence");

-- CreateIndex
CREATE INDEX "scholarships_student_id_idx" ON "scholarships"("student_id");

-- CreateIndex
CREATE INDEX "scholarships_status_recurring_idx" ON "scholarships"("status", "recurring");

-- CreateIndex
CREATE UNIQUE INDEX "fee_vouchers_voucher_no_key" ON "fee_vouchers"("voucher_no");

-- CreateIndex
CREATE INDEX "fee_vouchers_student_fee_record_id_idx" ON "fee_vouchers"("student_fee_record_id");

-- CreateIndex
CREATE INDEX "fee_vouchers_installment_id_idx" ON "fee_vouchers"("installment_id");

-- CreateIndex
CREATE INDEX "fee_vouchers_status_valid_until_idx" ON "fee_vouchers"("status", "valid_until");

-- CreateIndex
CREATE INDEX "payment_records_student_fee_record_id_idx" ON "payment_records"("student_fee_record_id");

-- CreateIndex
CREATE INDEX "payment_records_voucher_id_idx" ON "payment_records"("voucher_id");

-- CreateIndex
CREATE INDEX "payment_records_installment_id_idx" ON "payment_records"("installment_id");

-- CreateIndex
CREATE INDEX "payment_records_status_paid_at_idx" ON "payment_records"("status", "paid_at");

-- CreateIndex
CREATE INDEX "finance_audit_logs_entity_entity_id_idx" ON "finance_audit_logs"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "finance_audit_logs_actor_id_idx" ON "finance_audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "finance_audit_logs_created_at_idx" ON "finance_audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "batch_fee_plans" ADD CONSTRAINT "batch_fee_plans_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch_fee_plans" ADD CONSTRAINT "batch_fee_plans_academic_session_id_fkey" FOREIGN KEY ("academic_session_id") REFERENCES "academic_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batch_fee_plans" ADD CONSTRAINT "batch_fee_plans_semester_id_fkey" FOREIGN KEY ("semester_id") REFERENCES "semesters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_records" ADD CONSTRAINT "student_fee_records_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_records" ADD CONSTRAINT "student_fee_records_student_academic_record_id_fkey" FOREIGN KEY ("student_academic_record_id") REFERENCES "student_academic_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_records" ADD CONSTRAINT "student_fee_records_batch_fee_plan_id_fkey" FOREIGN KEY ("batch_fee_plan_id") REFERENCES "batch_fee_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_installments" ADD CONSTRAINT "fee_installments_student_fee_record_id_fkey" FOREIGN KEY ("student_fee_record_id") REFERENCES "student_fee_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_effective_from_semester_id_fkey" FOREIGN KEY ("effective_from_semester_id") REFERENCES "semesters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_effective_until_semester_id_fkey" FOREIGN KEY ("effective_until_semester_id") REFERENCES "semesters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_vouchers" ADD CONSTRAINT "fee_vouchers_student_fee_record_id_fkey" FOREIGN KEY ("student_fee_record_id") REFERENCES "student_fee_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_vouchers" ADD CONSTRAINT "fee_vouchers_installment_id_fkey" FOREIGN KEY ("installment_id") REFERENCES "fee_installments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_vouchers" ADD CONSTRAINT "fee_vouchers_reissued_from_id_fkey" FOREIGN KEY ("reissued_from_id") REFERENCES "fee_vouchers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_vouchers" ADD CONSTRAINT "fee_vouchers_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_vouchers" ADD CONSTRAINT "fee_vouchers_printed_by_id_fkey" FOREIGN KEY ("printed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_student_fee_record_id_fkey" FOREIGN KEY ("student_fee_record_id") REFERENCES "student_fee_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "fee_vouchers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_installment_id_fkey" FOREIGN KEY ("installment_id") REFERENCES "fee_installments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_received_by_id_fkey" FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_audit_logs" ADD CONSTRAINT "finance_audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
