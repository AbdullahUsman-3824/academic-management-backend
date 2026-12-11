-- Section lifecycle: soft deactivation flag
ALTER TABLE "sections" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true;

-- Immutable section transfer audit trail
CREATE TABLE "student_section_transfer_history" (
    "id" UUID NOT NULL,
    "student_academic_record_id" UUID NOT NULL,
    "previous_section_id" UUID NOT NULL,
    "new_section_id" UUID NOT NULL,
    "reason" VARCHAR(500),
    "transferred_by_id" UUID,
    "transferred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_section_transfer_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "student_section_transfer_history_student_academic_record_id_transferred_at_idx"
    ON "student_section_transfer_history"("student_academic_record_id", "transferred_at");

CREATE INDEX "student_section_transfer_history_new_section_id_idx"
    ON "student_section_transfer_history"("new_section_id");

ALTER TABLE "student_section_transfer_history"
    ADD CONSTRAINT "student_section_transfer_history_student_academic_record_id_fkey"
    FOREIGN KEY ("student_academic_record_id") REFERENCES "student_academic_records"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "student_section_transfer_history"
    ADD CONSTRAINT "student_section_transfer_history_previous_section_id_fkey"
    FOREIGN KEY ("previous_section_id") REFERENCES "sections"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "student_section_transfer_history"
    ADD CONSTRAINT "student_section_transfer_history_new_section_id_fkey"
    FOREIGN KEY ("new_section_id") REFERENCES "sections"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "student_section_transfer_history"
    ADD CONSTRAINT "student_section_transfer_history_transferred_by_id_fkey"
    FOREIGN KEY ("transferred_by_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
