-- Fee plans become degree-wide templates: the payment due date moves out of
-- the plan and into a per-semester setting owned by the finance portal.

-- AlterTable
ALTER TABLE "batch_fee_plans" ALTER COLUMN "due_date" DROP NOT NULL;

-- AlterTable
ALTER TABLE "student_fee_records" ALTER COLUMN "due_date" DROP NOT NULL;

-- AlterTable
ALTER TABLE "fee_installments" ALTER COLUMN "due_date" DROP NOT NULL;

-- CreateTable
CREATE TABLE "semester_due_dates" (
    "id" UUID NOT NULL,
    "semester_id" UUID NOT NULL,
    "due_date" DATE NOT NULL,
    "set_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "semester_due_dates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "semester_due_dates_semester_id_key" ON "semester_due_dates"("semester_id");

-- AddForeignKey
ALTER TABLE "semester_due_dates" ADD CONSTRAINT "semester_due_dates_semester_id_fkey" FOREIGN KEY ("semester_id") REFERENCES "semesters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semester_due_dates" ADD CONSTRAINT "semester_due_dates_set_by_id_fkey" FOREIGN KEY ("set_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
