import { Prisma } from '../../../generated/prisma/client';

/**
 * Row-lock the fee record for the rest of the transaction. Every balance
 * change (record, verify, reverse, voucher fine) reads the money columns and
 * writes them back, so concurrent changes on one fee record must run one at a
 * time or an update is lost. Always take this lock before touching a payment
 * or voucher row.
 */
export async function lockFeeRecord(
  tx: Prisma.TransactionClient,
  studentFeeRecordId: string,
) {
  await tx.$executeRaw`SELECT 1 FROM "student_fee_records" WHERE "id" = ${studentFeeRecordId}::uuid FOR UPDATE`;
}

/** Same lock for many records, always taken in id order to avoid deadlocks. */
export async function lockFeeRecords(
  tx: Prisma.TransactionClient,
  studentFeeRecordIds: string[],
) {
  await tx.$executeRaw`SELECT 1 FROM "student_fee_records" WHERE "id" = ANY(${studentFeeRecordIds}::uuid[]) ORDER BY "id" FOR UPDATE`;
}
