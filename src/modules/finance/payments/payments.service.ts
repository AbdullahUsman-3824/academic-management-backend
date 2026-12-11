import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma, PaymentRecord } from '../../../generated/prisma/client';
import {
  PaymentMethod,
  PaymentStatus,
  VoucherStatus,
  InstallmentStatus,
  FeeRecordStatus,
} from '../../../generated/prisma/enums';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { QueryPaymentsDto } from './dto/query-payments.dto';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { auditEntry } from '../common/audit.util';
import { startOfInstitutionDay } from '../../system-settings/institution-config.util';

type Tx = Prisma.TransactionClient;

function deriveStatus(
  paidPaisa: number,
  payablePaisa: number,
): FeeRecordStatus {
  if (paidPaisa <= 0) return FeeRecordStatus.PENDING;
  if (paidPaisa >= payablePaisa) return FeeRecordStatus.PAID;
  return FeeRecordStatus.PARTIAL;
}

/**
 * Row-lock the fee record for the rest of the transaction. Every balance
 * change (record, verify, reverse) reads paidAmount and writes it back, so
 * concurrent payments on one fee record must run one at a time or an update
 * is lost. Always take this lock before touching a payment row.
 */
async function lockFeeRecord(tx: Tx, studentFeeRecordId: string) {
  await tx.$executeRaw`SELECT 1 FROM "student_fee_records" WHERE "id" = ${studentFeeRecordId}::uuid FOR UPDATE`;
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

      // Finance may add a late fine while taking this payment. Fold it into the
      // fee record's fine first, so the remaining-balance guard below (and the
      // CASH settlement, which re-reads the row) already account for it.
      let recordFinePaisa = amountToPaisa(record.fineAmount);
      if (dto.fineAmount && dto.fineAmount > 0) {
        recordFinePaisa += amountToPaisa(dto.fineAmount);
        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: { fineAmount: paisaToAmount(recordFinePaisa) },
        });
      }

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

      if (effectiveInstallmentId) {
        const inst = record.installments.find((i) => i.id === effectiveInstallmentId);
        if (!inst) {
          throw new BadRequestException('Installment does not belong to this fee record');
        }
        if (inst.status === InstallmentStatus.PAID) {
          throw new BadRequestException('That installment is already paid');
        }
      }

      // Over-payment guard against the effective target's remaining balance.
      const amountPaisa = amountToPaisa(dto.amount);
      let remainingPaisa: number;
      if (effectiveInstallmentId) {
        const inst = record.installments.find((i) => i.id === effectiveInstallmentId)!;
        remainingPaisa =
          amountToPaisa(inst.amount) +
          amountToPaisa(inst.fineAmount) -
          amountToPaisa(inst.paidAmount);
      } else {
        remainingPaisa =
          amountToPaisa(record.netAmount) +
          recordFinePaisa -
          amountToPaisa(record.paidAmount);
      }
      if (amountPaisa > remainingPaisa) {
        throw new BadRequestException(
          `Payment exceeds the remaining due (${paisaToAmount(Math.max(0, remainingPaisa))} PKR)`,
        );
      }

      const initialStatus =
        dto.method === PaymentMethod.CASH
          ? PaymentStatus.VERIFIED
          : PaymentStatus.PENDING;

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
          paidAt: new Date(dto.paidAt),
          receivedById: actorId ?? null,
          receivedByName,
          status: initialStatus,
          ...(initialStatus === PaymentStatus.VERIFIED && {
            verifiedById: actorId ?? null,
            verifiedAt: new Date(),
          }),
          remarks: dto.remarks,
        },
      });

      if (initialStatus === PaymentStatus.VERIFIED) {
        await this.settle(tx, payment, 1);
      }

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'PaymentRecord',
          entityId: payment.id,
          action: initialStatus === PaymentStatus.VERIFIED ? 'record_verified' : 'record',
          actorId,
          amount: dto.amount,
          afterJson: { method: dto.method, status: initialStatus },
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
