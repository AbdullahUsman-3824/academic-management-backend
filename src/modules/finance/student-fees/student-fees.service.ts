import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { VoucherStatus } from '../../../generated/prisma/enums';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { VoucherExpiryService } from '../common/voucher-expiry.service';
import {
  renderChallanHtml,
  type ChallanSnapshot,
  type ChallanInstitutionSettings,
} from '../vouchers/challan.html';
import { loadInstitutionConfig } from '../../system-settings/institution-config.util';

/**
 * Student self-service for fees. Mounted under `/finance/me` and guarded by
 * `student:read_own`, so a student can ONLY ever see their own financial
 * records. Every lookup derives the student from the authenticated user.
 */
@Injectable()
export class StudentFeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly expiry: VoucherExpiryService = new VoucherExpiryService(
      prisma,
    ),
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/me/fee-status
  /**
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
        batchFeePlan: { select: { name: true } },
        studentAcademicRecord: {
          select: {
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
        semesterNumber: r.studentAcademicRecord?.semester?.number ?? null,
        sessionName: r.studentAcademicRecord?.academicSession?.name ?? null,
        totalAmount: r.totalAmount.toString(),
        discountAmount: r.discountAmount.toString(),
        fineAmount: r.fineAmount.toString(),
        paidAmount: r.paidAmount.toString(),
        netAmount: r.netAmount.toString(),
        outstanding: paisaToAmount(Math.max(0, duePaisa)),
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

  // GET /finance/me/active-voucher
  /**
   * The student's latest challan. Expired challans are still returned (marked
   * EXPIRED) so the student sees one existed, but only ACTIVE ones can be
   * downloaded.
   */
  async getActiveVoucher(userId: string) {
    const studentId = await this.studentId(userId);
    await this.expiry.expireOverdueVouchers();
    const now = new Date();
    const today = await this.expiry.startOfToday();

    const voucher = await this.prisma.feeVoucher.findFirst({
      where: {
        status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
        // A class whose challans the finance desk stopped stays invisible
        // until it is reopened.
        blocked: false,
        studentFeeRecord: { studentId },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        installment: { select: { sequence: true } },
        studentFeeRecord: {
          select: {
            studentAcademicRecord: {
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

    const status = this.expiry.effectiveStatus(voucher, today);
    const expired = status === VoucherStatus.EXPIRED;
    const daysLeft = Math.max(
      0,
      Math.ceil((voucher.dueDate.getTime() - now.getTime()) / 86_400_000),
    );

    return {
      id: voucher.id,
      voucherNo: voucher.voucherNo,
      amountDue: voucher.amountDue.toString(),
      fineAmount: voucher.fineAmount.toString(),
      totalAmount: voucher.totalAmount.toString(),
      dueDate: voucher.dueDate,
      state: expired ? 'EXPIRED' : 'ACTIVE',
      daysLeft,
      message: expired
        ? 'This challan has expired and can no longer be downloaded. Please contact the Finance office to get a new challan with the late fine.'
        : null,
      installmentSequence: voucher.installment?.sequence ?? null,
      semesterNumber:
        voucher.studentFeeRecord.studentAcademicRecord?.semester?.number ??
        null,
      sessionName:
        voucher.studentFeeRecord.studentAcademicRecord?.academicSession
          ?.name ?? null,
      snapshot: voucher.snapshotJson as unknown as ChallanSnapshot,
    };
  }

  // GET /finance/me/vouchers
  /**
   * Every challan this student ever received, including expired, paid,
   * reissued and cancelled ones, so the portal can show full history.
   */
  async listMyVouchers(userId: string) {
    const studentId = await this.studentId(userId);
    await this.expiry.expireOverdueVouchers();
    const today = await this.expiry.startOfToday();

    const vouchers = await this.prisma.feeVoucher.findMany({
      where: { studentFeeRecord: { studentId } },
      orderBy: { createdAt: 'desc' },
      include: {
        installment: { select: { sequence: true } },
        studentFeeRecord: {
          select: {
            studentAcademicRecord: {
              select: {
                semester: { select: { number: true } },
                academicSession: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    return vouchers.map((v) => {
      const status = this.expiry.effectiveStatus(v, today);
      return {
        id: v.id,
        voucherNo: v.voucherNo,
        type: v.type,
        amountDue: v.amountDue.toString(),
        fineAmount: v.fineAmount.toString(),
        totalAmount: v.totalAmount.toString(),
        dueDate: v.dueDate,
        status,
        payable: status === VoucherStatus.ISSUED && !v.blocked,
        generatedAt: v.createdAt,
        installmentSequence: v.installment?.sequence ?? null,
        semesterNumber:
          v.studentFeeRecord.studentAcademicRecord?.semester?.number ?? null,
        sessionName:
          v.studentFeeRecord.studentAcademicRecord?.academicSession?.name ??
          null,
        reissuedFromId: v.reissuedFromId,
      };
    });
  }

  // GET /finance/me/vouchers/:id
  /**
   * One of the student's own challans with its printable snapshot and its
   * reissue chain. Another student's id resolves to 404 (no existence leak).
   */
  async getMyVoucher(userId: string, voucherId: string) {
    const studentId = await this.studentId(userId);
    await this.expiry.expireOverdueVouchers();
    const today = await this.expiry.startOfToday();

    const voucher = await this.prisma.feeVoucher.findFirst({
      where: { id: voucherId, studentFeeRecord: { studentId } },
      include: {
        installment: { select: { sequence: true } },
        reissuedFrom: { select: { id: true, voucherNo: true } },
        reissuedTo: {
          select: { id: true, voucherNo: true, status: true },
          orderBy: { createdAt: 'asc' },
        },
        studentFeeRecord: {
          select: {
            studentAcademicRecord: {
              select: {
                semester: { select: { number: true } },
                academicSession: { select: { name: true } },
              },
            },
          },
        },
      },
    });
    if (!voucher) throw new NotFoundException('Voucher not found');

    const status = this.expiry.effectiveStatus(voucher, today);
    return {
      id: voucher.id,
      voucherNo: voucher.voucherNo,
      type: voucher.type,
      amountDue: voucher.amountDue.toString(),
      fineAmount: voucher.fineAmount.toString(),
      totalAmount: voucher.totalAmount.toString(),
      dueDate: voucher.dueDate,
      status,
      payable: status === VoucherStatus.ISSUED && !voucher.blocked,
      generatedAt: voucher.createdAt,
      installmentSequence: voucher.installment?.sequence ?? null,
      semesterNumber:
        voucher.studentFeeRecord.studentAcademicRecord?.semester?.number ??
        null,
      sessionName:
        voucher.studentFeeRecord.studentAcademicRecord?.academicSession?.name ??
        null,
      reissuedFrom: voucher.reissuedFrom,
      reissuedTo: voucher.reissuedTo,
      snapshot: voucher.snapshotJson as unknown as ChallanSnapshot,
    };
  }

  // GET /finance/me/fee-history
  /** The student's payments (newest first). */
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

  // GET /finance/me/vouchers/:id/print
  /**
   * Only a live challan (ISSUED, within its due date, not blocked) can be
   * downloaded. Paid, expired, cancelled and reissued challans show their
   * status in the list but are withheld here.
   */
  async printMyVoucher(
    userId: string,
    voucherId: string,
  ): Promise<{ html: string } | { error: string; status: number }> {
    const studentId = await this.studentId(userId);
    await this.expiry.expireOverdueVouchers();
    const today = await this.expiry.startOfToday();
    const voucher = await this.prisma.feeVoucher.findUnique({
      where: { id: voucherId },
      select: {
        id: true,
        status: true,
        dueDate: true,
        blocked: true,
        snapshotJson: true,
        studentFeeRecord: { select: { studentId: true } },
      },
    });

    if (!voucher || voucher.studentFeeRecord.studentId !== studentId) {
      return { error: 'Voucher not found', status: 404 };
    }

    const status = this.expiry.effectiveStatus(voucher, today);
    if (status === VoucherStatus.EXPIRED) {
      return {
        error:
          'This challan has expired and can no longer be downloaded. Please contact the Finance office for a reissued challan.',
        status: 403,
      };
    }
    if (status !== VoucherStatus.ISSUED) {
      return {
        error:
          status === VoucherStatus.PAID
            ? 'This challan has already been paid and cannot be downloaded.'
            : 'This challan is no longer active and cannot be downloaded.',
        status: 403,
      };
    }
    if (voucher.blocked) {
      return {
        error:
          'This challan is temporarily stopped by the Finance department. Please check again later.',
        status: 403,
      };
    }

    return {
      html: renderChallanHtml(
        voucher.snapshotJson as unknown as ChallanSnapshot,
        await this.institutionSettings(),
      ),
    };
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /** Resolve the current user's student row id (throws 404 if none). */
  private async studentId(userId: string): Promise<string> {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student profile not found');
    return student.id;
  }

  private async institutionSettings(): Promise<ChallanInstitutionSettings> {
    return await loadInstitutionConfig(this.prisma) as ChallanInstitutionSettings;
  }
}
