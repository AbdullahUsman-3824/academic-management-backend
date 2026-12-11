import { amountToPaisa } from './money.util';

/**
 * Challan / voucher numbering, e.g. LAW-2027-0000042. The sequence is a
 * monotonic counter supplied by the caller; uniqueness is enforced by the DB
 * (service retries on collision).
 */
export function generateVoucherNo(year: number, seq: number): string {
  return `LAW-${year}-${String(seq).padStart(7, '0')}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FineInput {
  dueDate: Date | null;
  graceDays: number;
  dailyFineAmount: number | string | { toString(): string }; // PKR per day
  fineCap?: number | string | { toString(): string } | null; // PKR max, null = uncapped
  asOf?: Date;
}

/**
 * Late fine in integer paisa: accrues from (dueDate + graceDays) at
 * dailyFineAmount per day, capped at fineCap. Never negative.
 * No due date set yet → no fine can accrue.
 */
export function computeFinePaisa(input: FineInput): number {
  if (!input.dueDate) return 0;
  const asOf = (input.asOf ?? new Date()).getTime();
  const deadline =
    new Date(input.dueDate).getTime() + input.graceDays * DAY_MS;
  const daysOverdue = Math.max(0, Math.floor((asOf - deadline) / DAY_MS));
  if (daysOverdue === 0) return 0;

  const daily = amountToPaisa(input.dailyFineAmount);
  let fine = daysOverdue * daily;
  if (input.fineCap != null) {
    fine = Math.min(fine, amountToPaisa(input.fineCap));
  }
  return fine;
}
