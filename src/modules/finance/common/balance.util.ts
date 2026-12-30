import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import {
  FeeRecordStatus,
  InstallmentStatus,
} from '../../../generated/prisma/enums';
import { amountToPaisa, paisaToAmount } from './money.util';

/**
 * The one place that decides what a fee still owes and how money, fines and
 * discounts are spread over its installments. A fee record and its installments
 * always describe the same debt:
 *
 *   net = Σ amount,  fine = Σ installment fine,  paid = Σ installment paid
 *
 * Every function that writes expects the caller to hold the fee record lock.
 */

type Tx = Prisma.TransactionClient;
type Money = { toString(): string } | string | number;

export interface RecordBalance {
  netAmount: Money;
  fineAmount: Money;
  paidAmount: Money;
}

export interface InstallmentBalance {
  id: string;
  amount: Money;
  fineAmount: Money;
  paidAmount: Money;
}

export interface Allocation {
  installmentId: string;
  amount: string;
}

export function recordRemainingPaisa(record: RecordBalance): number {
  return Math.max(
    0,
    amountToPaisa(record.netAmount) +
      amountToPaisa(record.fineAmount) -
      amountToPaisa(record.paidAmount),
  );
}

export function installmentRemainingPaisa(
  installment: Omit<InstallmentBalance, 'id'>,
): number {
  return Math.max(
    0,
    amountToPaisa(installment.amount) +
      amountToPaisa(installment.fineAmount) -
      amountToPaisa(installment.paidAmount),
  );
}

/** The part of the fines that is still owed; a settled row has paid its fine. */
export function unpaidFinePaisa(
  rows: Omit<InstallmentBalance, 'id'>[],
): number {
  return rows.reduce(
    (sum, row) =>
      sum +
      Math.min(amountToPaisa(row.fineAmount), installmentRemainingPaisa(row)),
    0,
  );
}

/** Nothing owed counts as PAID, also when a scholarship covered everything. */
export function deriveRecordStatus(
  paidPaisa: number,
  payablePaisa: number,
): FeeRecordStatus {
  if (paidPaisa >= payablePaisa) return FeeRecordStatus.PAID;
  return paidPaisa > 0 ? FeeRecordStatus.PARTIAL : FeeRecordStatus.PENDING;
}

export function deriveInstallmentStatus(
  paidPaisa: number,
  payablePaisa: number,
): InstallmentStatus {
  if (paidPaisa >= payablePaisa) return InstallmentStatus.PAID;
  return paidPaisa > 0 ? InstallmentStatus.PARTIAL : InstallmentStatus.PENDING;
}

const statusOf = (i: Omit<InstallmentBalance, 'id'>) =>
  deriveInstallmentStatus(
    amountToPaisa(i.paidAmount),
    amountToPaisa(i.amount) + amountToPaisa(i.fineAmount),
  );

async function loadFee(tx: Tx, recordId: string) {
  return tx.studentFeeRecord.findUniqueOrThrow({
    where: { id: recordId },
    include: { installments: { orderBy: { sequence: 'asc' } } },
  });
}

/** Save the record's new totals together with the status they imply. */
async function saveRecord(
  tx: Tx,
  recordId: string,
  money: { netPaisa: number; finePaisa: number; paidPaisa: number },
  extra: Prisma.StudentFeeRecordUpdateInput = {},
) {
  return tx.studentFeeRecord.update({
    where: { id: recordId },
    data: {
      netAmount: paisaToAmount(money.netPaisa),
      fineAmount: paisaToAmount(money.finePaisa),
      paidAmount: paisaToAmount(money.paidPaisa),
      status: deriveRecordStatus(
        money.paidPaisa,
        money.netPaisa + money.finePaisa,
      ),
      ...extra,
    },
  });
}

/**
 * Change the fine by `deltaPaisa`. A fine on the whole fee is put on the
 * earliest unpaid installment, so the schedule keeps adding up to the record.
 * Only the unpaid part of a fine can be taken away.
 */
export async function changeFine(
  tx: Tx,
  recordId: string,
  installmentId: string | null,
  deltaPaisa: number,
): Promise<void> {
  if (deltaPaisa === 0) return;
  const record = await loadFee(tx, recordId);

  const rows = installmentId
    ? record.installments.filter((i) => i.id === installmentId)
    : record.installments;
  let left = deltaPaisa;
  const setFine = async (row: (typeof rows)[number], finePaisa: number) => {
    const fineAmount = paisaToAmount(finePaisa);
    await tx.feeInstallment.update({
      where: { id: row.id },
      data: { fineAmount, status: statusOf({ ...row, fineAmount }) },
    });
  };

  if (left > 0) {
    const row =
      rows.find((i) => installmentRemainingPaisa(i) > 0) ??
      rows[rows.length - 1];
    if (row) await setFine(row, amountToPaisa(row.fineAmount) + left);
  } else {
    for (const row of [...rows].reverse()) {
      if (left >= 0) break;
      const finePaisa = amountToPaisa(row.fineAmount);
      const take = Math.min(-left, finePaisa, installmentRemainingPaisa(row));
      if (take <= 0) continue;
      await setFine(row, finePaisa - take);
      left += take;
    }
    // Lowering only the record would leave it out of step with its rows.
    if (left < 0 && rows.length > 0) {
      throw new ConflictException(
        'Part of this fine is already paid and cannot be taken away',
      );
    }
  }

  await saveRecord(tx, recordId, {
    netPaisa: amountToPaisa(record.netAmount),
    finePaisa: Math.max(0, amountToPaisa(record.fineAmount) + deltaPaisa),
    paidPaisa: amountToPaisa(record.paidAmount),
  });
}

/** Put verified money on the fee and return where exactly it went. */
export async function creditPayment(
  tx: Tx,
  recordId: string,
  installmentId: string | null,
  amountPaisa: number,
): Promise<Allocation[]> {
  const record = await loadFee(tx, recordId);
  const allocations: Allocation[] = [];

  // Money for the fee as a whole settles the installments oldest first.
  let left = amountPaisa;
  for (const row of record.installments) {
    if (left <= 0) break;
    if (installmentId && row.id !== installmentId) continue;
    const take = Math.min(installmentRemainingPaisa(row), left);
    if (take <= 0) continue;
    const paidAmount = paisaToAmount(amountToPaisa(row.paidAmount) + take);
    await tx.feeInstallment.update({
      where: { id: row.id },
      data: { paidAmount, status: statusOf({ ...row, paidAmount }) },
    });
    allocations.push({ installmentId: row.id, amount: paisaToAmount(take) });
    left -= take;
  }

  await saveRecord(tx, recordId, {
    netPaisa: amountToPaisa(record.netAmount),
    finePaisa: amountToPaisa(record.fineAmount),
    paidPaisa: amountToPaisa(record.paidAmount) + amountPaisa,
  });
  return allocations;
}

/**
 * Take a verified payment back from exactly the installments it went to.
 * Payments verified before allocations were stored fall back to their own
 * installment, or to the newest paid ones.
 */
export async function debitPayment(
  tx: Tx,
  payment: {
    studentFeeRecordId: string;
    installmentId: string | null;
    amount: Money;
    allocations: Prisma.JsonValue;
  },
): Promise<void> {
  const record = await loadFee(tx, payment.studentFeeRecordId);
  const amountPaisa = amountToPaisa(payment.amount);

  const takeFrom = new Map<string, number>();
  if (Array.isArray(payment.allocations)) {
    for (const a of payment.allocations as unknown as Allocation[]) {
      takeFrom.set(
        a.installmentId,
        (takeFrom.get(a.installmentId) ?? 0) + amountToPaisa(a.amount),
      );
    }
  } else if (payment.installmentId) {
    takeFrom.set(payment.installmentId, amountPaisa);
  } else {
    let left = amountPaisa;
    for (const row of [...record.installments].reverse()) {
      const take = Math.min(amountToPaisa(row.paidAmount), left);
      if (take > 0) takeFrom.set(row.id, take);
      left -= take;
    }
  }

  for (const row of record.installments) {
    const take = takeFrom.get(row.id);
    if (!take) continue;
    const paidAmount = paisaToAmount(
      Math.max(0, amountToPaisa(row.paidAmount) - take),
    );
    await tx.feeInstallment.update({
      where: { id: row.id },
      data: { paidAmount, status: statusOf({ ...row, paidAmount }) },
    });
  }

  await saveRecord(tx, payment.studentFeeRecordId, {
    netPaisa: amountToPaisa(record.netAmount),
    finePaisa: amountToPaisa(record.fineAmount),
    paidPaisa: Math.max(0, amountToPaisa(record.paidAmount) - amountPaisa),
  });
}

/**
 * New installment amounts for a changed net fee. What was already paid towards
 * a row stays on it; only the rest is spread again, in proportion to what each
 * row still owed, so a part-paid row shrinks (or grows) like the others.
 */
export function repriceInstallments(
  installments: InstallmentBalance[],
  netPaisa: number,
): Map<string, number> {
  const rows = installments.map((i) => {
    const amount = amountToPaisa(i.amount);
    const paidFee = Math.min(amountToPaisa(i.paidAmount), amount);
    return { id: i.id, paidFee, open: amount - paidFee };
  });
  const result = new Map(rows.map((r) => [r.id, r.paidFee]));
  if (rows.length === 0) return result;

  const toSpread = netPaisa - rows.reduce((sum, r) => sum + r.paidFee, 0);
  if (toSpread < 0) {
    throw new ConflictException(
      'The new fee is lower than what was already paid towards it',
    );
  }
  const openTotal = rows.reduce((sum, r) => sum + r.open, 0);
  const receivers = openTotal > 0 ? rows.filter((r) => r.open > 0) : [rows[rows.length - 1]];
  let left = toSpread;
  receivers.forEach((r, index) => {
    const share =
      index === receivers.length - 1
        ? left
        : Math.min(left, Math.floor((toSpread * r.open) / openTotal));
    result.set(r.id, r.paidFee + share);
    left -= share;
  });
  return result;
}

/**
 * Make one installment ask for exactly `duePaisa` and move the difference to
 * the others, so fee, fine and payments of the record stay as they are. A
 * smaller amount pushes the rest to the next unpaid installment, or to a new
 * one at the end; a larger amount is taken from the installments that follow.
 */
export async function planCustomInstallment(
  tx: Tx,
  record: {
    id: string;
    installments: (InstallmentBalance & { sequence: number })[];
  },
  installmentId: string,
  duePaisa: number,
): Promise<void> {
  type Row = {
    id: string | null;
    sequence: number;
    amount: number;
    fine: number;
    paid: number;
    changed: boolean;
  };
  const rows = record.installments.map((i): Row => ({
    id: i.id,
    sequence: i.sequence,
    amount: amountToPaisa(i.amount),
    fine: amountToPaisa(i.fineAmount),
    paid: amountToPaisa(i.paidAmount),
    changed: false,
  }));
  const index = rows.findIndex((r) => r.id === installmentId);
  const target = rows[index];
  const remaining = (r: Row) => Math.max(0, r.amount + r.fine - r.paid);
  // The fee goes first; a fine only moves when the fee alone is not enough.
  const move = (from: Row, to: Row, paisa: number) => {
    const amount = Math.min(paisa, Math.max(0, from.amount - from.paid));
    const fine = Math.min(paisa - amount, from.fine, remaining(from) - amount);
    from.amount -= amount;
    from.fine -= fine;
    to.amount += amount;
    to.fine += fine;
    from.changed = to.changed = true;
    return amount + fine;
  };

  const diff = remaining(target) - duePaisa;
  if (diff > 0) {
    const later = rows.slice(index + 1);
    let next =
      later.find((r) => remaining(r) > 0) ??
      later.find((r) => r.amount + r.fine + r.paid === 0);
    if (!next) {
      next = {
        id: null,
        sequence: Math.max(...rows.map((r) => r.sequence)) + 1,
        amount: 0,
        fine: 0,
        paid: 0,
        changed: true,
      };
      rows.push(next);
    }
    move(target, next, diff);
  } else if (diff < 0) {
    let left = -diff;
    for (const row of [...rows.slice(index + 1), ...rows.slice(0, index)]) {
      if (left <= 0) break;
      if (remaining(row) > 0) left -= move(row, target, Math.min(left, remaining(row)));
    }
  }
  if (remaining(target) !== duePaisa) {
    throw new ConflictException('This amount does not fit the outstanding fee');
  }

  for (const row of rows.filter((r) => r.changed)) {
    const data = {
      amount: paisaToAmount(row.amount),
      fineAmount: paisaToAmount(row.fine),
      status: deriveInstallmentStatus(row.paid, row.amount + row.fine),
    };
    if (row.id) {
      await tx.feeInstallment.update({ where: { id: row.id }, data });
    } else {
      await tx.feeInstallment.create({
        data: { studentFeeRecordId: record.id, sequence: row.sequence, ...data },
      });
    }
  }
  await tx.studentFeeRecord.update({
    where: { id: record.id },
    data: { installmentCount: rows.length },
  });
}

/** Fee money (not fines) already received; the net fee cannot go below it. */
export function paidFeePaisa(record: {
  fineAmount: Money;
  paidAmount: Money;
  installments: InstallmentBalance[];
}): number {
  const onRows = record.installments.reduce(
    (sum, i) => sum + Math.min(amountToPaisa(i.paidAmount), amountToPaisa(i.amount)),
    0,
  );
  return Math.max(
    onRows,
    amountToPaisa(record.paidAmount) - amountToPaisa(record.fineAmount),
    0,
  );
}

/** Set a new net fee on the record and re-plan its installments to match. */
export async function changeNet(
  tx: Tx,
  recordId: string,
  netPaisa: number,
  extra: Prisma.StudentFeeRecordUpdateInput = {},
) {
  const record = await loadFee(tx, recordId);
  const amounts = repriceInstallments(record.installments, netPaisa);
  for (const row of record.installments) {
    const amount = paisaToAmount(amounts.get(row.id) ?? 0);
    await tx.feeInstallment.update({
      where: { id: row.id },
      data: { amount, status: statusOf({ ...row, amount }) },
    });
  }
  return saveRecord(
    tx,
    recordId,
    {
      netPaisa,
      finePaisa: amountToPaisa(record.fineAmount),
      paidPaisa: amountToPaisa(record.paidAmount),
    },
    extra,
  );
}
