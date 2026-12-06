import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { VoucherStatus } from '../../../generated/prisma/enums';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { renderChallanHtml, type ChallanSnapshot } from '../vouchers/challan.html';

/**
 * Student self-service for fees. Mounted under `/finance/me` and guarded by
 * `student:read_own`, so a student can ONLY ever see their own financial
 * records. The active-challan lookup enforces the validity window on the
 * server (business rule: an expired challan disappears and the student must
 * get a reissue from Finance).
 */
@Injectable()
export class StudentFeesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Resolve the current user's student row id (throws 404 if none). */
  private async studentId(userId: string): Promise<string> {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student profile not found');
    return student.id;
  }

  /**
   * GET /finance/me/fee-status
   * The student's fee records (newest first) with installments + a summary of
   * totals. `outstandingPaisa` reflects net + fine − paid.
   */
  async getFeeStatus(userId: string) {
    const studentId = await this.studentId(userId);

    const records = await this.prisma.studentFeeRecord.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
      include: {
        installments: { orderBy: { sequence: 'asc' } },
        batchFeePlan: {
          select: {
            name: true,
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
        },
      },
    });

    let totalDuePaisa = 0;
    let totalPaidPaisa = 0;
    let totalFinePaisa = 0;

    const shaped = records.map((r) => {
      const duePaisa =
        amountToPaisa(r.netAmount) +
        amountToPaisa(r.fineAmount) -
        amountToPaisa(r.paidAmount);
      totalDuePaisa += Math.max(0, duePaisa);
      totalPaidPaisa += amountToPaisa(r.paidAmount);
      totalFinePaisa += amountToPaisa(r.fineAmount);

      return {
        id: r.id,
        planName: r.batchFeePlan?.name ?? null,
        semesterNumber: r.batchFeePlan?.semester?.number ?? null,
        sessionName: r.batchFeePlan?.academicSession?.name ?? null,
        totalAmount: r.totalAmount.toString(),
        discountAmount: r.discountAmount.toString(),
        fineAmount: r.fineAmount.toString(),
        paidAmount: r.paidAmount.toString(),
        netAmount: r.netAmount.toString(),
        outstanding: paisaToAmount(Math.max(0, duePaisa)),
        dueDate: r.dueDate,
        status: r.status,
        components: Array.isArray(r.componentsSnapshot)
          ? r.componentsSnapshot
          : [],
        installments: r.installments.map((i) => ({
          id: i.id,
          sequence: i.sequence,
          amount: i.amount.toString(),
          fineAmount: i.fineAmount.toString(),
          paidAmount: i.paidAmount.toString(),
          dueDate: i.dueDate,
          status: i.status,
        })),
      };
    });

    return {
      records: shaped,
      totals: {
        outstanding: paisaToAmount(totalDuePaisa),
        paid: paisaToAmount(totalPaidPaisa),
        fine: paisaToAmount(totalFinePaisa),
      },
    };
  }

  /**
   * GET /finance/me/active-voucher
   * The single ISSUED challan whose validity window contains "now". Returns
   * null when there is none (nothing due, or the challan expired and must be
   * reissued by Finance).
   */
  async getActiveVoucher(userId: string) {
    const studentId = await this.studentId(userId);
    const now = new Date();

    const voucher = await this.prisma.feeVoucher.findFirst({
      where: {
        status: VoucherStatus.ISSUED,
        // A class whose challans the finance desk stopped stays invisible
        // until it is reopened.
        blocked: false,
        studentFeeRecord: { studentId },
        validFrom: { lte: now },
        validUntil: { gte: now },
      },
      orderBy: { validUntil: 'desc' },
      include: {
        installment: { select: { sequence: true } },
        studentFeeRecord: {
          select: {
            batchFeePlan: {
              select: {
                semester: { select: { number: true } },
                academicSession: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    if (!voucher) return null;

    return {
      id: voucher.id,
      voucherNo: voucher.voucherNo,
      amountDue: voucher.amountDue.toString(),
      fineAmount: voucher.fineAmount.toString(),
      totalAmount: voucher.totalAmount.toString(),
      validFrom: voucher.validFrom,
      validUntil: voucher.validUntil,
      installmentSequence: voucher.installment?.sequence ?? null,
      semesterNumber:
        voucher.studentFeeRecord.batchFeePlan?.semester?.number ?? null,
      sessionName:
        voucher.studentFeeRecord.batchFeePlan?.academicSession?.name ?? null,
      snapshot: voucher.snapshotJson as unknown as ChallanSnapshot,
    };
  }

  /** GET /finance/me/fee-history — the student's payments (newest first). */
  async getFeeHistory(userId: string) {
    const studentId = await this.studentId(userId);

    const payments = await this.prisma.paymentRecord.findMany({
      where: { studentFeeRecord: { studentId } },
      orderBy: { paidAt: 'desc' },
      select: {
        id: true,
        amount: true,
        method: true,
        status: true,
        paidAt: true,
        transactionRef: true,
        bankName: true,
        remarks: true,
        installment: { select: { sequence: true } },
        voucher: { select: { voucherNo: true } },
      },
    });

    return payments.map((p) => ({
      id: p.id,
      amount: p.amount.toString(),
      method: p.method,
      status: p.status,
      paidAt: p.paidAt,
      transactionRef: p.transactionRef,
      bankName: p.bankName,
      remarks: p.remarks,
      installmentSequence: p.installment?.sequence ?? null,
      voucherNo: p.voucher?.voucherNo ?? null,
    }));
  }

  /**
   * GET /finance/me/vouchers/:id/print
   * Prints the student's own challan. Ownership is enforced; printing is only
   * allowed inside the validity window (an expired challan must be reissued).
   */
  async printMyVoucher(
    userId: string,
    voucherId: string,
  ): Promise<{ html: string } | { error: string; status: number }> {
    const studentId = await this.studentId(userId);
    const voucher = await this.prisma.feeVoucher.findUnique({
      where: { id: voucherId },
      select: {
        id: true,
        status: true,
        blocked: true,
        validFrom: true,
        validUntil: true,
        snapshotJson: true,
        studentFeeRecord: { select: { studentId: true } },
      },
    });

    if (!voucher || voucher.studentFeeRecord.studentId !== studentId) {
      return { error: 'Voucher not found', status: 404 };
    }
    if (voucher.status === VoucherStatus.PAID) {
      return { error: 'This challan is already paid', status: 409 };
    }
    const now = new Date();
    if (voucher.blocked) {
      return {
        error:
          'This challan is temporarily stopped by the Finance department. Please check again later.',
        status: 403,
      };
    }
    if (
      voucher.status !== VoucherStatus.ISSUED ||
      now < voucher.validFrom ||
      now > voucher.validUntil
    ) {
      return {
        error:
          'This challan is not currently valid. Please collect a new challan from the Finance department.',
        status: 403,
      };
    }

    return { html: renderChallanHtml(voucher.snapshotJson as unknown as ChallanSnapshot) };
  }
}
