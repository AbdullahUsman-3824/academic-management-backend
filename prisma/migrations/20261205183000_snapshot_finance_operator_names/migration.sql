-- Finance operators are interchangeable and every account must be deletable,
-- so the money trail can no longer depend on a live user row. The operator's
-- username is snapshotted as text on vouchers/payments, and the FKs become
-- optional. Existing rows are backfilled from the users table.

-- AlterTable
ALTER TABLE "fee_vouchers" ALTER COLUMN "issued_by_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "payment_records" ALTER COLUMN "received_by_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "fee_vouchers" ADD COLUMN     "issued_by_name" VARCHAR(150),
ADD COLUMN     "printed_by_name" VARCHAR(150);

-- AlterTable
ALTER TABLE "payment_records" ADD COLUMN     "received_by_name" VARCHAR(150);

-- Backfill operator names for records already in the database.
UPDATE "fee_vouchers" v
SET    "issued_by_name" = u.username
FROM   "users" u
WHERE  u.id = v."issued_by_id" AND v."issued_by_name" IS NULL;

UPDATE "fee_vouchers" v
SET    "printed_by_name" = u.username
FROM   "users" u
WHERE  u.id = v."printed_by_id" AND v."printed_by_name" IS NULL;

UPDATE "payment_records" p
SET    "received_by_name" = u.username
FROM   "users" u
WHERE  u.id = p."received_by_id" AND p."received_by_name" IS NULL;
