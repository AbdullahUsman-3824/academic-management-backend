import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import { isAdmin } from '../common/actor.util';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord } from '../common/fee-record-lock.util';
import { assertFineWithinCap } from '../common/voucher.util';
import {
  changeFine,
  creditPayment,
  debitPayment,
  installmentRemainingPaisa,
  recordRemainingPaisa,
} from '../common/balance.util';
import { syncChallans } from '../common/challan-sync.util';
import {
  institutionDayFormatter,
  loadBooksClosedThrough,
  startOfInstitutionDay,
} from '../../system-settings/institution-config.util';

type Tx = Prisma.TransactionClient;

const MAX_BACKDATE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * What makes two bank references the same transfer: letters and digits only,
 * whatever the method, bank name, case or spacing typed next to them.
 */
export function referenceKey(transactionRef: string): string {
  return transactionRef
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 160);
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
    const refKey = this.requireReference(dto);

    try {
      return await this.prisma.$transaction(
        (tx) => this.recordLocked(tx, dto, refKey, receivedByName, actorId),
        { timeout: 60_000 },
      );
    } catch (e) {
      const duplicate = this.duplicateOf(e);
      if (!duplicate) throw e;
      // The same form was sent twice: answer with the payment it created.
      if (duplicate === 'request' && dto.requestId) {
        const existing = await this.prisma.paymentRecord.findUnique({
          where: { requestId: dto.requestId },
        });
        if (existing && existing.receivedById === (actorId ?? null)) {
          return existing;
        }
      }
      throw new ConflictException(
        'A payment with this transaction reference is already recorded. One transfer can be credited only once.',
      );
    }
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
    const closedThrough = await loadBooksClosedThrough(tx);
    if (closedThrough && dayOf(paidAt) <= closedThrough) {
      throw new BadRequestException(
        `The books are closed up to ${closedThrough}; use a later payment date`,
      );
    }
  }

  /**
   * Anything but cash must name the transfer it stands for, so that the same
   * transfer can never be credited twice.
   */
  private requireReference(dto: RecordPaymentDto): string | null {
    if (dto.method === PaymentMethod.CASH) return null;
    const key = referenceKey(dto.transactionRef ?? '');
    if (key.length < 4) {
      throw new BadRequestException(
        'Enter the transaction reference (at least 4 letters or digits) for a payment that is not cash',
      );
    }
    return key;
  }

  /** Which unique rule a failed insert ran into, if any. */
  private duplicateOf(e: unknown): 'request' | 'reference' | null {
    if (
      !(e instanceof Prisma.PrismaClientKnownRequestError) ||
      e.code !== 'P2002'
    ) {
      return null;
    }
    return JSON.stringify([e.meta, e.message]).includes('request_id')
      ? 'request'
      : 'reference';
  }

  private async recordLocked(
    tx: Tx,
    dto: RecordPaymentDto,
    refKey: string | null,
    receivedByName: string | null,
    actorId?: string,
  ): Promise<PaymentRecord> {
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
      if (voucher.blocked) {
        throw new BadRequestException(
          'This challan is stopped for the class; reopen it before taking a payment',
        );
      }
      // The challan decides what is being paid, never the caller.
      if (dto.installmentId && dto.installmentId !== voucher.installmentId) {
        throw new BadRequestException(
          'This challan is for a different part of the fee than the installment given',
        );
      }
      effectiveInstallmentId = voucher.installmentId;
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

    // Payments still waiting for approval count too, together with the late
    // fines they bring, so the same money recorded twice is refused here
    // instead of surprising the approver.
    const waiting = await tx.paymentRecord.findMany({
      where: { studentFeeRecordId: record.id, status: PaymentStatus.PENDING },
      select: { amount: true, fineAmount: true, installmentId: true },
    });
    const sum = (rows: typeof waiting, key: 'amount' | 'fineAmount') =>
      rows.reduce((total, p) => total + amountToPaisa(p[key]), 0);
    const waitingHere = installment
      ? waiting.filter((p) => p.installmentId === installment.id)
      : waiting;

    // A late fine typed here stays on the payment. The student owes it only
    // once the payment is verified.
    const addedFinePaisa = amountToPaisa(dto.fineAmount ?? 0);
    if (addedFinePaisa > 0) {
      const owedFinePaisa =
        amountToPaisa((installment ?? record).fineAmount) +
        sum(waitingHere, 'fineAmount');
      assertFineWithinCap(
        record.fineCap,
        owedFinePaisa + addedFinePaisa,
        owedFinePaisa,
      );
    }

    // Both balances count: the part being paid and the fee as a whole.
    const onRecord =
      recordRemainingPaisa(record) +
      sum(waiting, 'fineAmount') -
      sum(waiting, 'amount');
    const onInstallment = installment
      ? installmentRemainingPaisa(installment) +
        sum(waitingHere, 'fineAmount') -
        sum(waitingHere, 'amount')
      : onRecord;
    const remainingPaisa = Math.min(onRecord, onInstallment) + addedFinePaisa;
    if (amountToPaisa(dto.amount) > remainingPaisa) {
      const waitingPaisa = sum(waiting, 'amount');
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
        fineAmount: paisaToAmount(addedFinePaisa),
        method: dto.method,
        transactionRef: dto.transactionRef?.trim() || null,
        referenceKey: refKey,
        requestId: dto.requestId ?? null,
        bankName: dto.bankName,
        attachmentUrl: dto.attachmentUrl,
        paidAt,
        receivedById: actorId ?? null,
        receivedByName,
        // Every method, cash included, waits to be verified.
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
        afterJson: {
          method: dto.method,
          status: PaymentStatus.PENDING,
          transactionRef: dto.transactionRef ?? null,
          voucherId: dto.voucherId ?? null,
          installmentId: effectiveInstallmentId,
          fineAmount: paisaToAmount(addedFinePaisa),
        },
      }),
    });

    // Recorded by a finance officer it waits for a second person; an admin's
    // own entry counts at once.
    if (await isAdmin(tx, actorId)) {
      return this.transitionLocked(
        tx,
        payment.id,
        PaymentStatus.PENDING,
        PaymentStatus.VERIFIED,
        actorId,
        'verify',
        1,
      );
    }
    return payment;
  }

  /** Charge the late fine the payment brought along, now that it is approved. */
  private async chargeFine(tx: Tx, payment: PaymentRecord) {
    const finePaisa = amountToPaisa(payment.fineAmount ?? 0);
    if (finePaisa <= 0) return;
    const record = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: payment.studentFeeRecordId },
      include: { installments: true },
    });
    const target =
      record.installments.find((i) => i.id === payment.installmentId) ?? record;
    const owedPaisa = amountToPaisa(target.fineAmount);
    assertFineWithinCap(record.fineCap, owedPaisa + finePaisa, owedPaisa);
    await changeFine(tx, record.id, payment.installmentId, finePaisa);
    if (payment.voucherId) {
      // These late days are paid for, so a reissue must not charge them again.
      await tx.feeVoucher.update({
        where: { id: payment.voucherId },
        data: { lateFineCharged: { increment: paisaToAmount(finePaisa) } },
      });
    }
  }

  // The balance may have shrunk since the payment was recorded.
  private async assertStillOwed(tx: Tx, payment: PaymentRecord) {
    const record = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: payment.studentFeeRecordId },
      include: { installments: true },
    });
    const installment = payment.installmentId
      ? record.installments.find((i) => i.id === payment.installmentId)
      : null;
    if (installment === undefined) {
      throw new BadRequestException(
        'The installment of this payment no longer exists; reject it and record it again',
      );
    }
    const remainingPaisa = Math.min(
      recordRemainingPaisa(record),
      installment ? installmentRemainingPaisa(installment) : Infinity,
    );
    if (amountToPaisa(payment.amount) > remainingPaisa) {
      throw new BadRequestException(
        `Only ${paisaToAmount(remainingPaisa)} PKR is still due; reject this payment and record the correct amount`,
      );
    }
  }

  private async balanceOf(tx: Tx, recordId: string) {
    const r = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: recordId },
      select: { paidAmount: true, fineAmount: true, netAmount: true, status: true },
    });
    return {
      paid: r.paidAmount.toString(),
      fine: r.fineAmount.toString(),
      net: r.netAmount.toString(),
      status: r.status,
    };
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
    return this.prisma.$transaction(
      (tx) => this.transitionLocked(tx, id, from, to, actorId, action, sign, reason),
      { timeout: 60_000 },
    );
  }

  private async transitionLocked(
    tx: Tx,
    id: string,
    from: PaymentStatus,
    to: PaymentStatus,
    actorId: string | undefined,
    action: string,
    sign: 1 | -1 | null,
    reason?: string,
  ): Promise<PaymentRecord> {
    const payment = await tx.paymentRecord.findUnique({ where: { id } });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== from) {
      throw new BadRequestException(
        `Cannot ${action} a ${payment.status.toLowerCase()} payment`,
      );
    }

    // Maker-checker: a finance officer who took the money never confirms it.
    if (
      to === PaymentStatus.VERIFIED &&
      (!actorId || payment.receivedById === actorId) &&
      !(await isAdmin(tx, actorId))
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

    const before = sign
      ? await this.balanceOf(tx, payment.studentFeeRecordId)
      : null;
    if (sign === 1) {
      await this.assertPaidAt(tx, updated.paidAt);
      await this.chargeFine(tx, updated);
      await this.assertStillOwed(tx, updated);
      const allocations = await creditPayment(
        tx,
        updated.studentFeeRecordId,
        updated.installmentId,
        amountToPaisa(updated.amount),
      );
      await tx.paymentRecord.update({
        where: { id },
        data: { allocations: allocations as unknown as Prisma.InputJsonValue },
      });
    } else if (sign === -1) {
      await debitPayment(tx, updated);
    }
    if (sign) await syncChallans(tx, updated.studentFeeRecordId, actorId);
    const after = sign
      ? await this.balanceOf(tx, payment.studentFeeRecordId)
      : null;

    await tx.auditLog.create({
      data: auditEntry({
        entity: 'PaymentRecord',
        entityId: payment.id,
        action,
        actorId,
        amount: payment.amount.toString(),
        beforeJson: { status: from, ...(before ? { fee: before } : {}) },
        afterJson: {
          status: to,
          ...(after ? { fee: after } : {}),
          ...(reason ? { reason } : {}),
        },
      }),
    });

    return updated;
  }
}
