import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma, PaymentRecord } from '../../../generated/prisma/client';
import {
  PaymentStatus,
  VoucherStatus,
  InstallmentStatus,
  FeeRecordStatus,
} from '../../../generated/prisma/enums';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { QueryPaymentsDto } from './dto/query-payments.dto';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord } from '../common/fee-record-lock.util';
import { assertFineWithinCap } from '../common/voucher.util';
import {
  institutionDayFormatter,
  startOfInstitutionDay,
} from '../../system-settings/institution-config.util';

type Tx = Prisma.TransactionClient;

const MAX_BACKDATE_MS = 365 * 24 * 60 * 60 * 1000;

function deriveStatus(
  paidPaisa: number,
  payablePaisa: number,
): FeeRecordStatus {
  if (paidPaisa <= 0) return FeeRecordStatus.PENDING;
  if (paidPaisa >= payablePaisa) return FeeRecordStatus.PAID;
  return FeeRecordStatus.PARTIAL;
}

@Injectable()
export class PaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /finance/payments
  async record(dto: RecordPaymentDto, actorId?: string): Promise<PaymentRecord> {
    const receivedByName = await this.actorName(actorId);

    return this.prisma.$transaction(async (tx) => {
      await lockFeeRecord(tx, dto.studentFeeRecordId);
      const record = await tx.studentFeeRecord.findUnique({
        where: { id: dto.studentFeeRecordId },
        include: { installments: true },
      });
      if (!record) throw new NotFoundException('Fee record not found');
      if (record.status === FeeRecordStatus.CANCELLED) {
        throw new BadRequestException('Fee record is cancelled');
      }

      const paidAt = new Date(dto.paidAt);
      await this.assertPaidAt(tx, paidAt);

      let effectiveInstallmentId: string | null = dto.installmentId ?? null;

      if (dto.voucherId) {
        const voucher = await tx.feeVoucher.findUnique({
          where: { id: dto.voucherId },
        });
        if (!voucher || voucher.studentFeeRecordId !== record.id) {
          throw new BadRequestException('Voucher does not belong to this fee record');
        }
        const today = await startOfInstitutionDay(tx);
        if (
          voucher.status !== VoucherStatus.ISSUED ||
          voucher.dueDate.getTime() < today.getTime()
        ) {
          throw new BadRequestException('This challan is not payable');
        }
        effectiveInstallmentId = effectiveInstallmentId ?? voucher.installmentId;
      }

      const installment = effectiveInstallmentId
        ? record.installments.find((i) => i.id === effectiveInstallmentId)
        : null;
      if (installment === undefined) {
        throw new BadRequestException('Installment does not belong to this fee record');
      }
      if (installment?.status === InstallmentStatus.PAID) {
        throw new BadRequestException('That installment is already paid');
      }

      // Finance may add a late fine while taking this payment. Save it on the
      // payment's target first, so the remaining-balance guard below and the
      // later settlement both account for it.
      const target = installment ?? record;
      let targetFinePaisa = amountToPaisa(target.fineAmount);
      if (dto.fineAmount && dto.fineAmount > 0) {
        const addedPaisa = amountToPaisa(dto.fineAmount);
        assertFineWithinCap(
          record.fineCap,
          targetFinePaisa + addedPaisa,
          targetFinePaisa,
        );
        targetFinePaisa += addedPaisa;
        if (installment) {
          await tx.feeInstallment.update({
            where: { id: installment.id },
            data: { fineAmount: paisaToAmount(targetFinePaisa) },
          });
        }
        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: {
            fineAmount: paisaToAmount(
              amountToPaisa(record.fineAmount) + addedPaisa,
            ),
          },
        });
      }

      // Over-payment guard against the target's remaining balance. Payments
      // still waiting for approval count too, so the same money recorded twice
      // is refused here instead of surprising the approver.
      const waiting = await tx.paymentRecord.findMany({
        where: {
          studentFeeRecordId: record.id,
          status: PaymentStatus.PENDING,
          ...(installment && { installmentId: installment.id }),
        },
        select: { amount: true },
      });
      const waitingPaisa = waiting.reduce(
        (sum, p) => sum + amountToPaisa(p.amount),
        0,
      );
      const remainingPaisa =
        amountToPaisa(installment?.amount ?? record.netAmount) +
        targetFinePaisa -
        amountToPaisa(target.paidAmount) -
        waitingPaisa;
      if (amountToPaisa(dto.amount) > remainingPaisa) {
        throw new BadRequestException(
          `Payment exceeds the remaining due (${paisaToAmount(Math.max(0, remainingPaisa))} PKR${
            waitingPaisa > 0
              ? `, after ${paisaToAmount(waitingPaisa)} PKR waiting for approval`
              : ''
          })`,
        );
      }

      const payment = await tx.paymentRecord.create({
        data: {
          studentFeeRecordId: record.id,
          voucherId: dto.voucherId ?? null,
          installmentId: effectiveInstallmentId,
          amount: dto.amount,
          method: dto.method,
          transactionRef: dto.transactionRef,
          bankName: dto.bankName,
          attachmentUrl: dto.attachmentUrl,
          paidAt,
          receivedById: actorId ?? null,
          receivedByName,
          // Every method, cash included, waits for a second person to verify.
          status: PaymentStatus.PENDING,
          remarks: dto.remarks,
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'PaymentRecord',
          entityId: payment.id,
          action: 'record',
          actorId,
          amount: dto.amount,
          afterJson: { method: dto.method, status: PaymentStatus.PENDING },
        }),
      });

      return payment;
    }, { timeout: 60_000 });
  }

  // GET /finance/payments
  async findAll(query: QueryPaymentsDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.PaymentRecordWhereInput = {
      ...(query.studentFeeRecordId && { studentFeeRecordId: query.studentFeeRecordId }),
      ...(query.voucherId && { voucherId: query.voucherId }),
      ...(query.installmentId && { installmentId: query.installmentId }),
      ...(query.status && { status: query.status }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.paymentRecord.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          studentFeeRecord: {
            select: { id: true, student: { select: { id: true, stdRegNumber: true, firstName: true, lastName: true } } },
          },
          voucher: { select: { id: true, voucherNo: true } },
          installment: { select: { id: true, sequence: true } },
          receivedBy: { select: { username: true } },
        },
      }),
      this.prisma.paymentRecord.count({ where }),
    ], { timeout: 20_000 });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  // GET /finance/payments/:id
  async findOne(id: string) {
    const payment = await this.prisma.paymentRecord.findUnique({
      where: { id },
      include: {
        studentFeeRecord: {
          select: { id: true, student: { select: { id: true, stdRegNumber: true, firstName: true, lastName: true } } },
        },
        voucher: { select: { id: true, voucherNo: true } },
        installment: { select: { id: true, sequence: true } },
        receivedBy: { select: { username: true } },
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  // POST /finance/payments/:id/verify
  async verify(id: string, actorId?: string): Promise<PaymentRecord> {
    return this.transition(id, PaymentStatus.PENDING, PaymentStatus.VERIFIED, actorId, 'verify', 1);
  }

  // POST /finance/payments/:id/reject
  async reject(id: string, actorId?: string, reason?: string): Promise<PaymentRecord> {
    return this.transition(id, PaymentStatus.PENDING, PaymentStatus.REJECTED, actorId, 'reject', null, reason);
  }

  // POST /finance/payments/:id/reverse
  async reverse(id: string, actorId?: string, reason?: string): Promise<PaymentRecord> {
    return this.transition(id, PaymentStatus.VERIFIED, PaymentStatus.REVERSED, actorId, 'reverse', -1, reason);
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /**
   * Cashier username kept as text on the payment, so the receipt still says who
   * took the money after that finance account is deleted.
   */
  private async actorName(actorId?: string): Promise<string | null> {
    if (!actorId) return null;
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { username: true },
    });
    return actor?.username ?? null;
  }

  // Collections are reported by paidAt, so it must be a plausible day.
  private async assertPaidAt(tx: Tx, paidAt: Date) {
    const now = new Date();
    const dayOf = await institutionDayFormatter(tx);
    if (dayOf(paidAt) > dayOf(now)) {
      throw new BadRequestException('The payment date cannot be in the future');
    }
    if (now.getTime() - paidAt.getTime() > MAX_BACKDATE_MS) {
      throw new BadRequestException(
        'The payment date cannot be more than a year ago',
      );
    }
  }

  // The balance may have shrunk since the payment was recorded.
  private async assertStillOwed(
    tx: Tx,
    payment: {
      studentFeeRecordId: string;
      installmentId: string | null;
      amount: Prisma.Decimal | string | number;
    },
  ) {
    const record = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: payment.studentFeeRecordId },
      select: { netAmount: true, fineAmount: true, paidAmount: true },
    });
    const installment = payment.installmentId
      ? await tx.feeInstallment.findUniqueOrThrow({
          where: { id: payment.installmentId },
          select: { amount: true, fineAmount: true, paidAmount: true },
        })
      : null;
    const target = installment ?? record;
    const remainingPaisa =
      amountToPaisa(installment?.amount ?? record.netAmount) +
      amountToPaisa(target.fineAmount) -
      amountToPaisa(target.paidAmount);
    if (amountToPaisa(payment.amount) > remainingPaisa) {
      throw new BadRequestException(
        `Only ${paisaToAmount(Math.max(0, remainingPaisa))} PKR is still due; reject this payment and record the correct amount`,
      );
    }
  }

  /**
   * Apply (sign = +1) or roll back (sign = -1) a VERIFIED payment's amount to
   * the installment, the fee record, and — if fully settled — the voucher.
   */
  private async settle(
    tx: Tx,
    payment: {
      id: string;
      studentFeeRecordId: string;
      installmentId: string | null;
      voucherId: string | null;
      amount: Prisma.Decimal | string | number;
    },
    sign: 1 | -1,
  ) {
    const delta = amountToPaisa(payment.amount) * sign;

    let installmentFullyPaid = false;
    if (payment.installmentId) {
      const inst = await tx.feeInstallment.findUnique({
        where: { id: payment.installmentId },
      });
      if (inst) {
        const newPaid = Math.max(0, amountToPaisa(inst.paidAmount) + delta);
        const payable =
          amountToPaisa(inst.amount) + amountToPaisa(inst.fineAmount);
        const status: InstallmentStatus =
          newPaid <= 0
            ? InstallmentStatus.PENDING
            : newPaid >= payable
              ? InstallmentStatus.PAID
              : InstallmentStatus.PARTIAL;
        installmentFullyPaid = status === InstallmentStatus.PAID;
        await tx.feeInstallment.update({
          where: { id: inst.id },
          data: { paidAmount: paisaToAmount(newPaid), status },
        });
      }
    } else {
      // Money handed over for the fee as a whole is applied to the
      // installments oldest-first (newest-first when reversing), otherwise the
      // schedule would keep saying "pending" after the student has paid.
      const rows = await tx.feeInstallment.findMany({
        where: { studentFeeRecordId: payment.studentFeeRecordId },
        orderBy: { sequence: sign === 1 ? 'asc' : 'desc' },
      });

      let left = Math.abs(delta);
      for (const inst of rows) {
        if (left <= 0) break;
        const payable =
          amountToPaisa(inst.amount) + amountToPaisa(inst.fineAmount);
        const paidPaisa = amountToPaisa(inst.paidAmount);
        const take =
          sign === 1
            ? Math.min(Math.max(0, payable - paidPaisa), left)
            : Math.min(paidPaisa, left);
        if (take <= 0) continue;

        const newPaid = paidPaisa + take * sign;
        await tx.feeInstallment.update({
          where: { id: inst.id },
          data: {
            paidAmount: paisaToAmount(Math.max(0, newPaid)),
            status:
              newPaid <= 0
                ? InstallmentStatus.PENDING
                : newPaid >= payable
                  ? InstallmentStatus.PAID
                  : InstallmentStatus.PARTIAL,
          },
        });
        left -= take;
      }

      installmentFullyPaid =
        rows.length > 0 &&
        (await tx.feeInstallment.count({
          where: {
            studentFeeRecordId: payment.studentFeeRecordId,
            status: { not: InstallmentStatus.PAID },
          },
        })) === 0;
    }

    const rec = await tx.studentFeeRecord.findUnique({
      where: { id: payment.studentFeeRecordId },
    });
    let recordFullyPaid = false;
    if (rec) {
      const newPaid = Math.max(0, amountToPaisa(rec.paidAmount) + delta);
      const payable =
        amountToPaisa(rec.netAmount) + amountToPaisa(rec.fineAmount);
      const status = deriveStatus(newPaid, payable);
      recordFullyPaid = status === FeeRecordStatus.PAID;
      await tx.studentFeeRecord.update({
        where: { id: rec.id },
        data: { paidAmount: paisaToAmount(newPaid), status },
      });
    }

    if (payment.voucherId) {
      const voucher = await tx.feeVoucher.findUnique({
        where: { id: payment.voucherId },
      });
      if (
        voucher &&
        (voucher.status === VoucherStatus.ISSUED ||
          // A payment recorded while the challan was live can be verified
          // after the expiry sweep flipped it; settlement still wins.
          voucher.status === VoucherStatus.EXPIRED)
      ) {
        const settled = payment.installmentId
          ? installmentFullyPaid
          : recordFullyPaid;
        if (sign === 1 && settled) {
          await tx.feeVoucher.update({
            where: { id: voucher.id },
            data: { status: VoucherStatus.PAID },
          });
        }
      }
    }
  }

  private async transition(
    id: string,
    from: PaymentStatus,
    to: PaymentStatus,
    actorId: string | undefined,
    action: string,
    sign: 1 | -1 | null,
    reason?: string,
  ): Promise<PaymentRecord> {
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.paymentRecord.findUnique({ where: { id } });
      if (!payment) throw new NotFoundException('Payment not found');
      if (payment.status !== from) {
        throw new BadRequestException(
          `Cannot ${action} a ${payment.status.toLowerCase()} payment`,
        );
      }

      // Maker-checker: whoever took the money never confirms it.
      if (
        to === PaymentStatus.VERIFIED &&
        (!actorId || payment.receivedById === actorId)
      ) {
        throw new ForbiddenException(
          'You recorded this payment, so another person must verify it',
        );
      }

      await lockFeeRecord(tx, payment.studentFeeRecordId);

      const now = new Date();
      const auditFields: Prisma.PaymentRecordUncheckedUpdateManyInput =
        to === PaymentStatus.VERIFIED
          ? { verifiedById: actorId ?? null, verifiedAt: now }
          : to === PaymentStatus.REJECTED
            ? {
                rejectedById: actorId ?? null,
                rejectedAt: now,
                rejectionReason: reason?.trim() || null,
              }
            : {
                reversedById: actorId ?? null,
                reversedAt: now,
                reversalReason: reason?.trim() || null,
              };

      // Claim the transition only if the payment is still in `from`, so two
      // concurrent verify/reverse calls cannot both settle the same payment.
      const claimed = await tx.paymentRecord.updateMany({
        where: { id, status: from },
        data: { status: to, ...auditFields },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(
          `Cannot ${action} this payment: it was changed by another request`,
        );
      }
      const updated = await tx.paymentRecord.findUniqueOrThrow({
        where: { id },
      });

      if (to === PaymentStatus.VERIFIED) {
        await this.assertStillOwed(tx, updated);
      }
      if (sign) await this.settle(tx, updated, sign);

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'PaymentRecord',
          entityId: payment.id,
          action,
          actorId,
          amount: payment.amount.toString(),
          afterJson: { status: to, ...(reason ? { reason } : {}) },
        }),
      });

      return updated;
    }, { timeout: 60_000 });
  }
}
