
/*
  Warnings:

  - The old enum values are converted to uppercase.
  - The following columns on student_course_results will be dropped:
      calculated_at, credit_hours, grade, grade_point, total_percentage
  - The existing status column will be replaced with a new ResultStatus
    column defaulting to DRAFT.
  - The grade_scales table will be dropped.
  - The CourseResultStatus enum will be dropped.
*/


-- AlterEnum: CourseAllocationStatus
BEGIN;

CREATE TYPE "CourseAllocationStatus_new" AS ENUM ('ACTIVE', 'INACTIVE');

ALTER TABLE "course_allocations"
    ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "course_allocations"
    ALTER COLUMN "status" TYPE "CourseAllocationStatus_new"
    USING (UPPER("status"::text)::"CourseAllocationStatus_new");

ALTER TYPE "CourseAllocationStatus"
    RENAME TO "CourseAllocationStatus_old";

ALTER TYPE "CourseAllocationStatus_new"
    RENAME TO "CourseAllocationStatus";

DROP TYPE "CourseAllocationStatus_old";

ALTER TABLE "course_allocations"
    ALTER COLUMN "status" SET DEFAULT 'ACTIVE';

COMMIT;


-- AlterEnum: CourseEnrollmentStatus
BEGIN;

CREATE TYPE "CourseEnrollmentStatus_new" AS ENUM (
    'ENROLLED',
    'DROPPED',
    'COMPLETED',
    'FAILED',
    'REAPPEAR'
);

ALTER TABLE "course_enrollments"
    ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "course_enrollments"
    ALTER COLUMN "status" TYPE "CourseEnrollmentStatus_new"
    USING (UPPER("status"::text)::"CourseEnrollmentStatus_new");

ALTER TYPE "CourseEnrollmentStatus"
    RENAME TO "CourseEnrollmentStatus_old";

ALTER TYPE "CourseEnrollmentStatus_new"
    RENAME TO "CourseEnrollmentStatus";

DROP TYPE "CourseEnrollmentStatus_old";

ALTER TABLE "course_enrollments"
    ALTER COLUMN "status" SET DEFAULT 'ENROLLED';

COMMIT;


-- AlterTable: Ensure defaults
ALTER TABLE "course_allocations"
    ALTER COLUMN "status" SET DEFAULT 'ACTIVE';

ALTER TABLE "course_enrollments"
    ALTER COLUMN "status" SET DEFAULT 'ENROLLED';


-- AlterTable: student_course_results
ALTER TABLE "student_course_results"
    DROP COLUMN "calculated_at",
    DROP COLUMN "credit_hours",
    DROP COLUMN "grade",
    DROP COLUMN "grade_point",
    DROP COLUMN "total_percentage",
    ADD COLUMN "result" "CourseResult",
    DROP COLUMN "status",
    ADD COLUMN "status" "ResultStatus" NOT NULL DEFAULT 'DRAFT';


-- DropTable
DROP TABLE "grade_scales";


-- DropEnum
DROP TYPE "CourseResultStatus";
