import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  FeeRecordStatus,
  PaymentStatus,
  VoucherStatus,
} from '../../../generated/prisma/enums';
import { institutionDayFormatter } from '../../system-settings/institution-config.util';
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
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/reports/dashboard
  async dashboard() {
    const now = new Date();
    const todayStart = this.startOfDay(now);
    const todayEnd = this.endOfDay(now);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [records, collectedToday, collectedMonth, byMethod, pending, reissued, monthPayments] =
      await Promise.all([
        this.duesRecords(),
        this.prisma.paymentRecord.aggregate({
          _sum: { amount: true },
          where: {
            status: PaymentStatus.VERIFIED,
            paidAt: { gte: todayStart, lte: todayEnd },
          },
        }),
        this.prisma.paymentRecord.aggregate({
          _sum: { amount: true },
          where: { status: PaymentStatus.VERIFIED, paidAt: { gte: monthStart, lte: todayEnd } },
        }),
        this.prisma.paymentRecord.groupBy({
          by: ['method'],
          _sum: { amount: true },
          _count: { _all: true },
          where: { status: PaymentStatus.VERIFIED, paidAt: { gte: monthStart, lte: todayEnd } },
        }),
        this.prisma.paymentRecord.aggregate({
          _sum: { amount: true },
          _count: { _all: true },
          where: { status: PaymentStatus.PENDING },
        }),
        this.prisma.feeVoucher.count({
          where: { status: VoucherStatus.REISSUED },
        }),
        this.prisma.paymentRecord.findMany({
          where: { status: PaymentStatus.VERIFIED, paidAt: { gte: monthStart, lte: todayEnd } },
          select: { amount: true, paidAt: true },
          orderBy: { paidAt: 'asc' },
        }),
      ]);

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
      const overdue = this.daysOverdue(record, voucher, now);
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
        daysExpired: Math.max(0, Math.floor((now.getTime() - latest.dueDate.getTime()) / DAY_MS)),
      });
    }

    const byDayMap = new Map<string, { count: number; paisa: number }>();
    for (const payment of monthPayments) {
      const date = this.startOfDay(payment.paidAt);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const daily = byDayMap.get(key) ?? { count: 0, paisa: 0 };
      daily.count += 1;
      daily.paisa += amountToPaisa(payment.amount);
      byDayMap.set(key, daily);
    }
    const batches = [...batchMap.values()]
      .map((row) => ({ batchId: row.batchId, batch: row.batch, students: row.studentIds.size, collected: paisaToAmount(row.collectedPaisa), outstanding: paisaToAmount(row.outstandingPaisa) }))
      .sort((a, b) => Number(b.outstanding) - Number(a.outstanding) || a.batch.localeCompare(b.batch));
    defaulterRows.sort((a, b) => b.daysExpired - a.daysExpired || a.stdRegNumber.localeCompare(b.stdRegNumber));

    return {
      collectedToday: paisaToAmount(amountToPaisa(collectedToday._sum.amount ?? 0)),
      collectedThisMonth: paisaToAmount(
        amountToPaisa(collectedMonth._sum.amount ?? 0),
      ),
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
      byMethod: byMethod.map((m) => ({
        method: m.method,
        count: m._count._all,
        amount: paisaToAmount(amountToPaisa(m._sum.amount ?? 0)),
      })),
      collectionTrend: [...byDayMap.entries()].map(([date, value]) => ({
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
  /** VERIFIED payments by day. */
  async collectionSummary(from?: string, to?: string) {
    const start = from ? this.startOfDay(new Date(from)) : new Date(0);
    const end = to ? this.endOfDay(new Date(to)) : this.endOfDay(new Date());

    const payments = await this.prisma.paymentRecord.findMany({
      where: { status: PaymentStatus.VERIFIED, paidAt: { gte: start, lte: end } },
      select: { amount: true, paidAt: true, method: true },
      orderBy: { paidAt: 'asc' },
    });

    const byDay = new Map<string, { count: number; paisa: number }>();
    for (const p of payments) {
      const d = this.startOfDay(p.paidAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const cur = byDay.get(key) ?? { count: 0, paisa: 0 };
      cur.count += 1;
      cur.paisa += amountToPaisa(p.amount);
      byDay.set(key, cur);
    }

    const totalPaisa = payments.reduce((a, p) => a + amountToPaisa(p.amount), 0);

    return {
      range: { from: start.toISOString(), to: end.toISOString() },
      total: paisaToAmount(totalPaisa),
      transactionCount: payments.length,
      byDay: [...byDay.entries()]
        .map(([date, v]) => ({ date, count: v.count, amount: paisaToAmount(v.paisa) }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  // GET /finance/reports/collections
  /** Every VERIFIED payment received between two calendar days, oldest first. */
  async collections(from: string, to: string) {
    if (from > to) {
      throw new BadRequestException('The start date must not be after the end date');
    }
    const dayOf = await institutionDayFormatter(this.prisma);
    // No timezone is more than 14 hours from UTC, so a one-day margin always
    // covers the range; the exact institution-day check follows below.
    const payments = await this.prisma.paymentRecord.findMany({
      where: {
        status: PaymentStatus.VERIFIED,
        paidAt: {
          gte: new Date(new Date(from).getTime() - DAY_MS),
          lt: new Date(new Date(to).getTime() + 2 * DAY_MS),
        },
      },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        amount: true,
        method: true,
        transactionRef: true,
        paidAt: true,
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

    return payments.flatMap((p) => {
      const date = dayOf(p.paidAt);
      if (date < from || date > to) return [];
      const student = p.studentFeeRecord.student;
      return [
        {
          paymentId: p.id,
          date,
          stdRegNumber: student.stdRegNumber,
          name: this.studentName(student),
          batch: student.batch.name,
          voucherNo: p.voucher?.voucherNo ?? null,
          method: p.method,
          transactionRef: p.transactionRef,
          receivedBy: p.receivedByName,
          amount: paisaToAmount(amountToPaisa(p.amount)),
        },
      ];
    });
  }

  // GET /finance/reports/fee-status
  /**
   * One row per student and semester with what is paid and what is still owed.
   * Uses the same paid/partial/unpaid and defaulter rules as the dashboard, so
   * the totals agree.
   */
  async feeStatus() {
    const todayStart = this.startOfDay(new Date());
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
    const now = new Date();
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
    const now = new Date();
    const todayStart = this.startOfDay(now);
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
            Math.floor((now.getTime() - voucher.dueDate.getTime()) / DAY_MS),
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

  private startOfDay(d: Date): Date {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  }

  private endOfDay(d: Date): Date {
    const x = new Date(d);
    x.setHours(23, 59, 59, 999);
    return x;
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
   * Defaulters are decided by the LATEST challan of the record: while that
   * challan is still valid the student is not a defaulter, even if an older
   * one expired. Once the newest challan expires (and no newer one is issued)
   * the student drops into default. Cancelled/superseded challans are ignored
   * by virtue of the newest row being taken.
   */
  private async latestVoucherByRecord(recordIds: string[]) {
    if (recordIds.length === 0) {
      return new Map<
        string,
        {
          voucherNo: string;
          dueDate: Date;
          id: string;
          status: VoucherStatus;
        }
      >();
    }
    const vouchers = await this.prisma.feeVoucher.findMany({
      where: { studentFeeRecordId: { in: recordIds } },
      orderBy: { createdAt: 'desc' },
      distinct: ['studentFeeRecordId'],
      select: {
        id: true,
        studentFeeRecordId: true,
        voucherNo: true,
        dueDate: true,
        status: true,
      },
    });
    const map = new Map<
      string,
      {
        voucherNo: string;
        dueDate: Date;
        id: string;
        status: VoucherStatus;
      }
    >();
    for (const v of vouchers) {
      if (!map.has(v.studentFeeRecordId)) {
        map.set(v.studentFeeRecordId, {
          id: v.id,
          voucherNo: v.voucherNo,
          dueDate: v.dueDate,
          status: v.status,
        });
      }
    }
    return map;
  }

  /** ISSUED past its deadline counts as expired even before the sweep persists it. */
  private isExpiredVoucher(
    v: { dueDate: Date; status: VoucherStatus },
    todayStart: Date,
  ): boolean {
    return (
      v.status === VoucherStatus.EXPIRED ||
      (v.status === VoucherStatus.ISSUED &&
        v.dueDate.getTime() < todayStart.getTime())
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
