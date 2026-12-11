-- Enum additions for the normalized finance schema.
-- Split into its own migration because PostgreSQL cannot use a newly added
-- enum value in the same transaction that created it.

CREATE TYPE "FeeComponentType" AS ENUM ('RECURRING', 'ONE_TIME');
CREATE TYPE "VoucherType" AS ENUM ('FULL', 'INSTALLMENT');

ALTER TYPE "ScholarshipStatus" ADD VALUE IF NOT EXISTS 'PENDING';
