import type { Prisma } from '../../../generated/prisma/client';
import {
  PaymentStatus,
  VoucherStatus,
} from '../../../generated/prisma/enums';
import { auditEntry } from './audit.util';
import {
  installmentRemainingPaisa,
  recordRemainingPaisa,
} from './balance.util';
import { buildChallanSnapshot, CHALLAN_RECORD_INCLUDE } from './challan.util';
import { amountToPaisa, paisaToAmount } from './money.util';

type Tx = Prisma.TransactionClient;

const LIVE: VoucherStatus[] = [VoucherStatus.ISSUED, VoucherStatus.EXPIRED];

/**
 * Bring every open challan of a fee back in line with its balance. Call it
 * after anything that changes the balance (payment, reversal, fine, discount,
 * new installment plan), while holding the fee record lock:
 *
 *  - what the challan asks for is fully paid      → PAID
 *  - nothing is owed any more, without a payment  → CANCELLED
 *  - a paid challan whose money was taken back    → open again
 *  - the amounts changed                          → new amounts, same number
 */
export async function syncChallans(
  tx: Tx,
  recordId: string,
  actorId?: string | null,
): Promise<void> {
  const record = await tx.studentFeeRecord.findUniqueOrThrow({
    where: { id: recordId },
    include: CHALLAN_RECORD_INCLUDE,
  });
  const vouchers = await tx.feeVoucher.findMany({
    where: {
      studentFeeRecordId: recordId,
      status: { in: [...LIVE, VoucherStatus.PAID] },
    },
    orderBy: { createdAt: 'desc' },
    include: {
      payments: {
        where: { status: PaymentStatus.VERIFIED },
        select: { amount: true },
      },
    },
  });
  let live = vouchers.filter((v) => LIVE.includes(v.status));
  const recordRemaining = recordRemainingPaisa(record);

  for (const v of vouchers) {
    const installment = v.installmentId
      ? record.installments.find((i) => i.id === v.installmentId)
      : null;
    if (installment === undefined) continue;
    const target = installment ?? record;
    const feePaisa = amountToPaisa(installment?.amount ?? record.netAmount);
    const paidPaisa = amountToPaisa(target.paidAmount);
    const remaining = installment
      ? Math.min(installmentRemainingPaisa(installment), recordRemaining)
      : recordRemaining;

    let status = v.status;
    if (remaining <= 0) {
      if (v.status === VoucherStatus.PAID) continue;
      status = paidPaisa > 0 ? VoucherStatus.PAID : VoucherStatus.CANCELLED;
    } else if (v.status === VoucherStatus.PAID) {
      // A whole-fee challan and an installment challan never live side by side.
      const clash = live.some(
        (o) => !o.installmentId || !v.installmentId || o.installmentId === v.installmentId,
      );
      if (clash) continue;
      status = VoucherStatus.ISSUED; // the expiry sweep marks it if it is late
    }

    // Money this challan itself brought in stays on its face, so the paper the
    // student holds still explains the payment.
    const received = v.payments.reduce((s, p) => s + amountToPaisa(p.amount), 0);
    const paidElsewhere = Math.max(0, paidPaisa - received);
    const amountDue = Math.max(0, feePaisa - paidElsewhere);
    const fine = Math.max(
      0,
      amountToPaisa(target.fineAmount) - Math.max(0, paidElsewhere - feePaisa),
    );
    const settled = status === VoucherStatus.PAID || status === VoucherStatus.CANCELLED;
    const changed =
      !settled &&
      (amountDue !== amountToPaisa(v.amountDue) ||
        fine !== amountToPaisa(v.fineAmount));
    if (status === v.status && !changed) continue;

    const snapshot = changed
      ? {
          ...buildChallanSnapshot(record, installment, {
            voucherNo: v.voucherNo,
            amountDue: paisaToAmount(amountDue),
            fine: paisaToAmount(fine),
            total: paisaToAmount(amountDue + fine),
            dueDate: v.dueDate,
            bank: {
              name: v.bankName,
              branch: v.bankBranch,
              iban: v.iban,
              channel: v.paymentChannel,
            },
          }),
          issuedAt: v.createdAt.toISOString(),
        }
      : null;

    await tx.feeVoucher.update({
      where: { id: v.id },
      data: {
        status,
        ...(settled && {
          waiverFineAmount: null,
          waiverRequestedById: null,
          waiverRequestedAt: null,
          waiverReason: null,
        }),
        ...(snapshot && {
          amountDue: paisaToAmount(amountDue),
          fineAmount: paisaToAmount(fine),
          totalAmount: paisaToAmount(amountDue + fine),
          snapshotJson: snapshot,
        }),
      },
    });
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'FeeVoucher',
        entityId: v.id,
        action: status === v.status ? 'refresh' : `auto_${status.toLowerCase()}`,
        actorId,
        amount: paisaToAmount(amountDue + fine),
        beforeJson: { status: v.status, totalAmount: v.totalAmount.toString() },
        afterJson: { status, totalAmount: paisaToAmount(amountDue + fine) },
      }),
    });
    if (settled) live = live.filter((o) => o.id !== v.id);
    else if (v.status === VoucherStatus.PAID) live.push(v);
  }
}
