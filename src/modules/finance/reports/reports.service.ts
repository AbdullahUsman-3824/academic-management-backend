import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  FeeRecordStatus,
  PaymentStatus,
  VoucherStatus,
} from '../../../generated/prisma/enums';
import {
  institutionDayFormatter,
  startOfInstitutionDay,
} from '../../system-settings/institution-config.util';
import { amountToPaisa, paisaToAmount } from '../common/money.util';

const DAY_MS = 86_400_000;

type RecordRow = {
  id: string;
  netAmount: { toString(): string };
  fineAmount: { toString(): string };
  paidAmount: { toString(): string };
  graceDays: number;
  status: FeeRecordStatus;
  student: {
    id: string;
    stdRegNumber: string;
    firstName: string;
    lastName: string | null;
    batch: { id: string; name: string } | null;
  } | null;
};

/**
 * Read-only finance analytics for the Finance + Admin dashboards/reports.
 * All money is computed in integer paisa (see money.util) and returned as
 * fixed 2-decimal PKR strings. Cancelled records are excluded from dues.
 */
type VoucherRow = {
  id: string;
  voucherNo: string;
  dueDate: Date;
  status: VoucherStatus;
};

const OPEN_VOUCHERS: VoucherStatus[] = [
  VoucherStatus.ISSUED,
  VoucherStatus.EXPIRED,
];

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/reports/dashboard
  async dashboard() {
    const now = new Date();
    const todayStart = await startOfInstitutionDay(this.prisma, now);
    const today = todayStart.toISOString().slice(0, 10);

    const [records, pending, reissued, monthLines] =
      await Promise.all([
        this.duesRecords(),
        this.prisma.paymentRecord.aggregate({
          _sum: { amount: true },
          _count: { _all: true },
          where: { status: PaymentStatus.PENDING },
        }),
        this.prisma.feeVoucher.count({
          where: { status: VoucherStatus.REISSUED },
        }),
        this.collectionLines(`${today.slice(0, 7)}-01`, today),
      ]);
    const byDay = this.sumBy(monthLines, (line) => line.date);
    const byMethod = this.sumBy(monthLines, (line) => line.payment.method);

    let outstandingPaisa = 0;
    const feeStatus = { paid: 0, partial: 0, unpaid: 0 };
    const owingIds: string[] = [];
    for (const r of records) {
      if (r.status === FeeRecordStatus.PAID) feeStatus.paid++;
      else if (r.status === FeeRecordStatus.PARTIAL) feeStatus.partial++;
      else feeStatus.unpaid++;
      const out = this.outstandingPaisa(r);
      outstandingPaisa += out;
      if (out > 0) owingIds.push(r.id);
    }
    const vouchers = await this.latestVoucherByRecord(owingIds);
    let defaulters = 0;
    const defaulterRows: Array<{
      recordId: string;
      studentId: string | null;
      voucherId: string;
      voucherNo: string;
      stdRegNumber: string;
      name: string;
      batch: string;
      outstanding: string;
      expiredOn: Date;
      daysExpired: number;
    }> = [];
    const aging = [
      { label: 'Not yet due', min: Number.NEGATIVE_INFINITY, max: 0, count: 0, paisa: 0 },
      { label: '1–30 days', min: 1, max: 30, count: 0, paisa: 0 },
      { label: '31–60 days', min: 31, max: 60, count: 0, paisa: 0 },
      { label: '61–90 days', min: 61, max: 90, count: 0, paisa: 0 },
      { label: '90+ days', min: 91, max: Number.POSITIVE_INFINITY, count: 0, paisa: 0 },
    ];
    const batchMap = new Map<string, { batchId: string; batch: string; studentIds: Set<string>; collectedPaisa: number; outstandingPaisa: number }>();
    for (const id of owingIds) {
      const voucher = vouchers.get(id);
      if (voucher && this.isExpiredVoucher(voucher, todayStart)) defaulters++;
    }
    for (const record of records) {
      const outstanding = this.outstandingPaisa(record);
      const voucher = vouchers.get(record.id);
      const overdue = this.daysOverdue(record, voucher, todayStart);
      const bucket = aging.find((item) => overdue >= item.min && overdue <= item.max);
      if (outstanding > 0 && bucket) {
        bucket.count += 1;
        bucket.paisa += outstanding;
      }
      const batchId = record.student?.batch?.id ?? '—';
      const batch = batchMap.get(batchId) ?? {
        batchId, batch: record.student?.batch?.name ?? 'Unassigned', studentIds: new Set<string>(), collectedPaisa: 0, outstandingPaisa: 0,
      };
      batch.studentIds.add(record.student?.id ?? record.id);
      batch.collectedPaisa += amountToPaisa(record.paidAmount);
      batch.outstandingPaisa += outstanding;
      batchMap.set(batchId, batch);

      if (outstanding <= 0) continue;
      const latest = vouchers.get(record.id);
      if (!latest || !this.isExpiredVoucher(latest, todayStart)) continue;
      defaulterRows.push({
        recordId: record.id,
        studentId: record.student?.id ?? null,
        voucherId: latest.id,
        voucherNo: latest.voucherNo,
        stdRegNumber: record.student?.stdRegNumber ?? '—',
        name: this.studentName(record.student),
        batch: record.student?.batch?.name ?? '—',
        outstanding: paisaToAmount(outstanding),
        expiredOn: latest.dueDate,
        daysExpired: Math.max(0, Math.floor((todayStart.getTime() - latest.dueDate.getTime()) / DAY_MS)),
      });
    }

    const batches = [...batchMap.values()]
      .map((row) => ({ batchId: row.batchId, batch: row.batch, students: row.studentIds.size, collected: paisaToAmount(row.collectedPaisa), outstanding: paisaToAmount(row.outstandingPaisa) }))
      .sort((a, b) => Number(b.outstanding) - Number(a.outstanding) || a.batch.localeCompare(b.batch));
    defaulterRows.sort((a, b) => b.daysExpired - a.daysExpired || a.stdRegNumber.localeCompare(b.stdRegNumber));

    return {
      collectedToday: paisaToAmount(byDay.get(today)?.paisa ?? 0),
      collectedThisMonth: paisaToAmount(this.totalPaisa(monthLines)),
      outstanding: paisaToAmount(outstandingPaisa),
      defaultersCount: defaulters,
      pendingPayments: {
        count: pending._count._all,
        amount: paisaToAmount(amountToPaisa(pending._sum.amount ?? 0)),
      },
      reissuedChallans: reissued,
      totalRecords: records.length,
      paidRecords: feeStatus.paid,
      feeStatus,
      byMethod: [...byMethod.entries()].map(([method, value]) => ({
        method,
        count: value.count,
        amount: paisaToAmount(value.paisa),
      })),
      collectionTrend: [...byDay.entries()].map(([date, value]) => ({
        date, count: value.count, amount: paisaToAmount(value.paisa),
      })),
      duesAging: {
        total: paisaToAmount(aging.reduce((sum, item) => sum + item.paisa, 0)),
        buckets: aging.map(({ label, count, paisa }) => ({ label, count, amount: paisaToAmount(paisa) })),
      },
      byBatch: batches,
      defaulters: defaulterRows.slice(0, 10),
      defaultersTotal: defaulters,
    };
  }

  // GET /finance/reports/collection-summary
  /** Money received by day, less what was reversed on that day. */
  async collectionSummary(from?: string, to?: string) {
    const start = from?.slice(0, 10) ?? '1970-01-01';
    const end =
      to?.slice(0, 10) ??
      (await startOfInstitutionDay(this.prisma)).toISOString().slice(0, 10);
    const lines = await this.collectionLines(start, end);

    return {
      range: { from: start, to: end },
      total: paisaToAmount(this.totalPaisa(lines)),
      transactionCount: lines.length,
      byDay: [...this.sumBy(lines, (line) => line.date).entries()].map(
        ([date, v]) => ({ date, count: v.count, amount: paisaToAmount(v.paisa) }),
      ),
    };
  }

  // GET /finance/reports/collections
  /**
   * Every payment received between two calendar days, oldest first. A payment
   * reversed later keeps its line on the day it was received and gets a negative
   * line on the day it was reversed, so a past report never changes.
   */
  async collections(from: string, to: string) {
    if (from > to) {
      throw new BadRequestException('The start date must not be after the end date');
    }
    return (await this.collectionLines(from, to)).map(({ payment, ...line }) => {
      const student = payment.studentFeeRecord.student;
      return {
        paymentId: payment.id,
        type: line.type,
        date: line.date,
        stdRegNumber: student.stdRegNumber,
        name: this.studentName(student),
        batch: student.batch.name,
        voucherNo: payment.voucher?.voucherNo ?? null,
        method: payment.method,
        transactionRef: payment.transactionRef,
        receivedBy: payment.receivedByName,
        amount: paisaToAmount(line.paisa),
      };
    });
  }

  // GET /finance/reports/fee-status
  /**
   * One row per student and semester with what is paid and what is still owed.
   * Uses the same paid/partial/unpaid and defaulter rules as the dashboard, so
   * the totals agree.
   */
  async feeStatus() {
    const todayStart = await startOfInstitutionDay(this.prisma);
    const records = await this.prisma.studentFeeRecord.findMany({
      where: { status: { not: FeeRecordStatus.CANCELLED } },
      select: {
        id: true,
        netAmount: true,
        fineAmount: true,
        paidAmount: true,
        status: true,
        student: {
          select: {
            id: true,
            stdRegNumber: true,
            firstName: true,
            lastName: true,
            batch: { select: { name: true } },
          },
        },
        studentAcademicRecord: {
          select: {
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
        },
      },
    });
    const vouchers = await this.latestVoucherByRecord(records.map((r) => r.id));

    return records
      .map((r) => {
        const outstanding = this.outstandingPaisa(r);
        const voucher = vouchers.get(r.id);
        return {
          recordId: r.id,
          studentId: r.student.id,
          stdRegNumber: r.student.stdRegNumber,
          name: this.studentName(r.student),
          batch: r.student.batch.name,
          session: r.studentAcademicRecord.academicSession.name,
          semester: r.studentAcademicRecord.semester.number,
          status:
            r.status === FeeRecordStatus.PAID
              ? 'PAID'
              : r.status === FeeRecordStatus.PARTIAL
                ? 'PARTIAL'
                : 'UNPAID',
          defaulter:
            outstanding > 0 &&
            voucher !== undefined &&
            this.isExpiredVoucher(voucher, todayStart),
          payable: paisaToAmount(amountToPaisa(r.netAmount)),
          fine: paisaToAmount(amountToPaisa(r.fineAmount)),
          paid: paisaToAmount(amountToPaisa(r.paidAmount)),
          outstanding: paisaToAmount(outstanding),
          voucherNo: voucher?.voucherNo ?? null,
          dueDate: voucher?.dueDate ?? null,
        };
      })
      .sort(
        (a, b) =>
          a.batch.localeCompare(b.batch) ||
          a.stdRegNumber.localeCompare(b.stdRegNumber) ||
          a.semester - b.semester,
      );
  }

  // GET /finance/reports/dues-aging
  /** Outstanding bucketed by days overdue. */
  async duesAging() {
    const now = await startOfInstitutionDay(this.prisma);
    const records = await this.duesRecords();
    const owing = records.filter((r) => this.outstandingPaisa(r) > 0);
    const vouchers = await this.latestVoucherByRecord(owing.map((r) => r.id));
    const buckets = [
      { label: 'Not yet due', min: Number.NEGATIVE_INFINITY, max: 0, count: 0, paisa: 0 },
      { label: '1–30 days', min: 1, max: 30, count: 0, paisa: 0 },
      { label: '31–60 days', min: 31, max: 60, count: 0, paisa: 0 },
      { label: '61–90 days', min: 61, max: 90, count: 0, paisa: 0 },
      { label: '90+ days', min: 91, max: Number.POSITIVE_INFINITY, count: 0, paisa: 0 },
    ];

    let totalPaisa = 0;
    for (const r of owing) {
      const out = this.outstandingPaisa(r);
      totalPaisa += out;
      // No challan yet means nothing is payable, so it ages with "Not yet due".
      const overdue = this.daysOverdue(r, vouchers.get(r.id), now);
      const target = buckets.find((x) => overdue >= x.min && overdue <= x.max);
      if (!target) continue;
      target.count += 1;
      target.paisa += out;
    }

    return {
      total: paisaToAmount(totalPaisa),
      buckets: buckets.map((b) => ({
        label: b.label,
        count: b.count,
        amount: paisaToAmount(b.paisa),
      })),
    };
  }

  // GET /finance/reports/defaulters
  /**
   * Students who still owe money AND whose
   * current challan has expired. `daysExpired` counts from the challan's due
   * date.
   */
  async defaulters() {
    const todayStart = await startOfInstitutionDay(this.prisma);
    const records = await this.duesRecords();
    const owing = records.filter((r) => this.outstandingPaisa(r) > 0);
    const vouchers = await this.latestVoucherByRecord(owing.map((r) => r.id));

    return owing
      .map((r) => {
        const voucher = vouchers.get(r.id);
        if (!voucher || !this.isExpiredVoucher(voucher, todayStart)) return null;
        return {
          recordId: r.id,
          studentId: r.student?.id ?? null,
          voucherId: voucher.id,
          voucherNo: voucher.voucherNo,
          stdRegNumber: r.student?.stdRegNumber ?? '—',
          name: this.studentName(r.student),
          batch: r.student?.batch?.name ?? '—',
          outstanding: paisaToAmount(this.outstandingPaisa(r)),
          expiredOn: voucher.dueDate,
          // Status wins over the date: a challan persisted as EXPIRED stays a
          // defaulter even if its due date somehow reads in the future.
          daysExpired: Math.max(
            0,
            Math.floor((todayStart.getTime() - voucher.dueDate.getTime()) / DAY_MS),
          ),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => b.daysExpired - a.daysExpired);
  }

  // GET /finance/reports/by-batch
  /** Collected vs outstanding per batch. */
  async byBatch() {
    const records = await this.duesRecords();
    const map = new Map<
      string,
      { id: string; name: string; studentIds: Set<string>; collectedPaisa: number; outstandingPaisa: number }
    >();

    for (const r of records) {
      const key = r.student?.batch?.id ?? '—';
      const cur =
        map.get(key) ??
        { id: key, name: r.student?.batch?.name ?? 'Unassigned', studentIds: new Set<string>(), collectedPaisa: 0, outstandingPaisa: 0 };
      cur.studentIds.add(r.student?.id ?? r.id);
      cur.collectedPaisa += amountToPaisa(r.paidAmount);
      cur.outstandingPaisa += this.outstandingPaisa(r);
      map.set(key, cur);
    }

    return [...map.values()]
      .map((v) => ({
        batchId: v.id,
        batch: v.name,
        students: v.studentIds.size,
        collected: paisaToAmount(v.collectedPaisa),
        outstanding: paisaToAmount(v.outstandingPaisa),
      }))
      .sort((a, b) => Number(b.outstanding) - Number(a.outstanding) || a.batch.localeCompare(b.batch));
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private studentName(
    student: { firstName: string; lastName: string | null } | null,
  ): string {
    return student
      ? [student.firstName, student.lastName].filter(Boolean).join(' ')
      : '—';
  }

  /**
   * The cash book between two institution calendar days (YYYY-MM-DD, both
   * included), sorted by day: each verified payment on the day it was received
   * and each reversal, negative, on the day it was made.
   */
  private async collectionLines(from: string, to: string) {
    const dayOf = await institutionDayFormatter(this.prisma);
    // No timezone is more than 14 hours from UTC, so a one-day margin always
    // covers the range; the exact institution-day check follows below.
    const range = {
      gte: new Date(new Date(from).getTime() - DAY_MS),
      lt: new Date(new Date(to).getTime() + 2 * DAY_MS),
    };
    const payments = await this.prisma.paymentRecord.findMany({
      where: {
        OR: [
          {
            status: { in: [PaymentStatus.VERIFIED, PaymentStatus.REVERSED] },
            paidAt: range,
          },
          { status: PaymentStatus.REVERSED, reversedAt: range },
        ],
      },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        amount: true,
        method: true,
        status: true,
        transactionRef: true,
        paidAt: true,
        reversedAt: true,
        receivedByName: true,
        voucher: { select: { voucherNo: true } },
        studentFeeRecord: {
          select: {
            student: {
              select: {
                stdRegNumber: true,
                firstName: true,
                lastName: true,
                batch: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    return payments
      .flatMap((payment) => {
        const paisa = amountToPaisa(payment.amount);
        const lines = [
          { type: 'RECEIVED', date: dayOf(payment.paidAt), paisa, payment },
        ];
        if (payment.status === PaymentStatus.REVERSED && payment.reversedAt) {
          lines.push({
            type: 'REVERSED',
            date: dayOf(payment.reversedAt),
            paisa: -paisa,
            payment,
          });
        }
        return lines;
      })
      .filter((line) => line.date >= from && line.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  private totalPaisa(lines: Array<{ paisa: number }>): number {
    return lines.reduce((sum, line) => sum + line.paisa, 0);
  }

  private sumBy<T extends { paisa: number }>(
    lines: T[],
    keyOf: (line: T) => string,
  ): Map<string, { count: number; paisa: number }> {
    const map = new Map<string, { count: number; paisa: number }>();
    for (const line of lines) {
      const cur = map.get(keyOf(line)) ?? { count: 0, paisa: 0 };
      cur.count += 1;
      cur.paisa += line.paisa;
      map.set(keyOf(line), cur);
    }
    return map;
  }

  private outstandingPaisa(r: {
    netAmount: { toString(): string };
    fineAmount: { toString(): string };
    paidAmount: { toString(): string };
  }): number {
    return Math.max(
      0,
      amountToPaisa(r.netAmount) +
        amountToPaisa(r.fineAmount) -
        amountToPaisa(r.paidAmount),
    );
  }

  private daysOverdue(
    r: { graceDays: number },
    voucher: { dueDate: Date } | undefined,
    now: Date,
  ): number {
    if (!voucher) return Number.NEGATIVE_INFINITY;
    const due = new Date(voucher.dueDate.getTime() + r.graceDays * DAY_MS);
    return Math.floor((now.getTime() - due.getTime()) / DAY_MS);
  }

  /**
   * The challan that decides whether a student is in default. An open challan
   * past its deadline always counts, even next to a newer one for another
   * installment; otherwise it is the newest open one. When every challan was
   * cancelled or replaced, the last deadline given still stands: cancelling a
   * challan must not make unpaid money disappear from this list.
   */
  private async latestVoucherByRecord(recordIds: string[]) {
    const map = new Map<string, VoucherRow>();
    if (recordIds.length === 0) return map;
    const [todayStart, vouchers] = await Promise.all([
      startOfInstitutionDay(this.prisma),
      this.prisma.feeVoucher.findMany({
        where: { studentFeeRecordId: { in: recordIds } },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          studentFeeRecordId: true,
          voucherNo: true,
          dueDate: true,
          status: true,
        },
      }),
    ]);
    const rank = (v: VoucherRow) => {
      const open = OPEN_VOUCHERS.includes(v.status);
      if (open && this.isExpiredVoucher(v, todayStart)) return 3;
      if (open) return 2;
      return v.status === VoucherStatus.PAID ? 0 : 1;
    };
    for (const { studentFeeRecordId, ...voucher } of vouchers) {
      const best = map.get(studentFeeRecordId);
      if (!best || rank(voucher) > rank(best)) {
        map.set(studentFeeRecordId, voucher);
      }
    }
    return map;
  }

  /** Past its deadline, even before the sweep has marked it expired. */
  private isExpiredVoucher(v: VoucherRow, todayStart: Date): boolean {
    if (v.status === VoucherStatus.PAID) return false;
    return (
      v.status === VoucherStatus.EXPIRED ||
      v.dueDate.getTime() < todayStart.getTime()
    );
  }

  private async duesRecords(): Promise<RecordRow[]> {
    return this.prisma.studentFeeRecord.findMany({
      where: { status: { not: FeeRecordStatus.CANCELLED } },
      select: {
        id: true,
        netAmount: true,
        fineAmount: true,
        paidAmount: true,
        graceDays: true,
        status: true,
        student: {
          select: {
            id: true,
            stdRegNumber: true,
            firstName: true,
            lastName: true,
            batch: { select: { id: true, name: true } },
          },
        },
      },
    });
  }
}
