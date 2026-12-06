-- The finance desk stops/reopens a class's challans temporarily. A blocked
-- challan stays valid (status untouched) but is hidden from the student portal
-- until it is reopened. Date-window visibility (validFrom/validUntil) remains
-- the separate "show challan till date" control.

-- AlterTable
ALTER TABLE "fee_vouchers" ADD COLUMN     "blocked" BOOLEAN NOT NULL DEFAULT false;
