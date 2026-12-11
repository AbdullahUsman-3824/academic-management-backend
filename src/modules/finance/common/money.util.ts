/**
 * Money helpers for the Finance module.
 *
 * All fee amounts are stored as `Decimal(12,2)` (PKR). To avoid floating-point
 * drift we do every calculation in integer **paisa** (1 PKR = 100 paisa) and
 * only convert back to a fixed 2-decimal string on the way out.
 */

const PAISA_PER_RUPEE = 100;

/** Convert a Decimal-ish value (number | string | {toString}) to integer paisa. */
export function amountToPaisa(value: number | string | { toString(): string }): number {
  const n =
    typeof value === 'number' ? value : Number(value.toString());
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid money value: ${String(value)}`);
  }
  return Math.round(n * PAISA_PER_RUPEE);
}

/** Convert integer paisa back to a fixed 2-decimal string, e.g. 12345 -> "123.45". */
export function paisaToAmount(paisa: number): string {
  const sign = paisa < 0 ? '-' : '';
  const abs = Math.abs(Math.round(paisa));
  const rupees = Math.floor(abs / PAISA_PER_RUPEE);
  const frac = (abs % PAISA_PER_RUPEE).toString().padStart(2, '0');
  return `${sign}${rupees}.${frac}`;
}

/**
 * Split a net amount (paisa) into `count` installments that sum EXACTLY to the
 * original. The last installment absorbs the rounding remainder (business rule).
 *
 * Example: 100000 paisa (1000.00) over 3 -> [33333, 33333, 33334].
 */
export function splitInstallments(
  netAmountPaisa: number,
  count: number,
): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 3) {
    throw new Error('installment count must be 1, 2 or 3');
  }
  if (!Number.isInteger(netAmountPaisa) || netAmountPaisa < 0) {
    throw new Error('net amount must be a non-negative integer (paisa)');
  }
  const base = Math.floor(netAmountPaisa / count);
  const parts = new Array<number>(count).fill(base);
  const remainder = netAmountPaisa - base * count;
  parts[count - 1] += remainder; // last absorbs remainder
  return parts;
}

/**
 * Split a fee into `count` installments quoted in WHOLE rupees — finance
 * desks never tell a student "26,666.66". Any leftover paisa the total
 * carries lands on the last installment, so the parts always add up exactly.
 *
 * Example: 8,000,000 paisa (80,000.00) over 3 -> [2,666,600, 2,666,700, 2,666,700].
 */
export function splitInstallmentsWhole(totalPaisa: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 3) {
    throw new Error('installment count must be 1, 2 or 3');
  }
  if (!Number.isInteger(totalPaisa) || totalPaisa < 0) {
    throw new Error('net amount must be a non-negative integer (paisa)');
  }

  const wholeRupees = Math.floor(totalPaisa / 100);
  const leftoverPaisa = totalPaisa - wholeRupees * 100;
  const base = Math.floor(wholeRupees / count);
  const extraRupees = wholeRupees - base * count;

  const parts = new Array<number>(count).fill(base * 100);
  // Hand the spare rupees to the last parts, then let the last one absorb
  // any paisa so nothing of the fee is lost.
  for (let i = count - extraRupees; i < count; i++) parts[i] += 100;
  parts[count - 1] += leftoverPaisa;

  return parts;
}

/** Add `months` to a date, clamping the day to the end of the shorter month. */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d;
}
