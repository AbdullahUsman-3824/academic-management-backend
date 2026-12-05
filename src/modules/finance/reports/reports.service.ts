import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  FeeRecordStatus,
  PaymentStatus,
  VoucherStatus,
} from '../../../generated/prisma/enums';
import { amountToPaisa, paisaToAmount } from '../common/money.util';

const DAY_MS = 86_400_000;

type RecordRow = {
  id: string;
  netAmount: { toString(): string };
  fineAmount: { toString(): string };
  paidAmount: { toString(): string };
  dueDate: Date;
  graceDays: number;
  status: FeeRecordStatus;
  student: {
    stdRegNumber: string;
    firstName: string;
    lastName: string;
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

  private daysOverdue(r: { dueDate: Date; graceDays: number }, now: Date): number {
    const due = new Date(r.dueDate.getTime() + r.graceDays * DAY_MS);
    return Math.floor((now.getTime() - due.getTime()) / DAY_MS);
  }

  private async duesRecords(): Promise<RecordRow[]> {
    return this.prisma.studentFeeRecord.findMany({
      where: { status: { not: FeeRecordStatus.CANCELLED } },
      select: {
        id: true,
        netAmount: true,
        fineAmount: true,
        paidAmount: true,
        dueDate: true,
        graceDays: true,
        status: true,
        student: {
          select: {
            stdRegNumber: true,
            firstName: true,
            lastName: true,
            batch: { select: { id: true, name: true } },
          },
        },
      },
    }) as unknown as Promise<RecordRow[]>;
  }

  /** GET /finance/reports/dashboard */
  async dashboard() {
    const now = new Date();
    const todayStart = this.startOfDay(now);
    const todayEnd = this.endOfDay(now);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [records, collectedToday, collectedMonth, byMethod, pending, reissued, paidCount] =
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
          where: { status: PaymentStatus.VERIFIED, paidAt: { gte: monthStart } },
        }),
        this.prisma.paymentRecord.groupBy({
          by: ['method'],
          _sum: { amount: true },
          _count: { _all: true },
          where: { status: PaymentStatus.VERIFIED, paidAt: { gte: monthStart } },
        }),
        this.prisma.paymentRecord.aggregate({
          _sum: { amount: true },
          _count: { _all: true },
          where: { status: PaymentStatus.PENDING },
        }),
        this.prisma.feeVoucher.count({
          where: { status: VoucherStatus.REISSUED },
        }),
        this.prisma.studentFeeRecord.count({
          where: { status: FeeRecordStatus.PAID },
        }),
      ]);

    let outstandingPaisa = 0;
    let defaulters = 0;
    for (const r of records) {
      const out = this.outstandingPaisa(r);
      outstandingPaisa += out;
      if (out > 0 && this.daysOverdue(r, now) > 0) defaulters++;
    }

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
      paidRecords: paidCount,
      byMethod: byMethod.map((m) => ({
        method: m.method,
        count: m._count._all,
        amount: paisaToAmount(amountToPaisa(m._sum.amount ?? 0)),
      })),
    };
  }

  /** GET /finance/reports/collection-summary?from&to — VERIFIED payments by day. */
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

  /** GET /finance/reports/dues-aging — outstanding bucketed by days overdue. */
  async duesAging() {
    const now = new Date();
    const records = await this.duesRecords();
    const buckets = [
      { label: 'Not yet due', min: Number.NEGATIVE_INFINITY, max: 0, count: 0, paisa: 0 },
      { label: '1–30 days', min: 1, max: 30, count: 0, paisa: 0 },
      { label: '31–60 days', min: 31, max: 60, count: 0, paisa: 0 },
      { label: '61–90 days', min: 61, max: 90, count: 0, paisa: 0 },
      { label: '90+ days', min: 91, max: Number.POSITIVE_INFINITY, count: 0, paisa: 0 },
    ];

    let totalPaisa = 0;
    for (const r of records) {
      const out = this.outstandingPaisa(r);
      if (out <= 0) continue;
      totalPaisa += out;
      const overdue = this.daysOverdue(r, now);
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

  /** GET /finance/reports/defaulters — records past due with an outstanding balance. */
  async defaulters() {
    const now = new Date();
    const records = await this.duesRecords();

    return records
      .map((r) => {
        const out = this.outstandingPaisa(r);
        const overdue = this.daysOverdue(r, now);
        return {
          recordId: r.id,
          stdRegNumber: r.student?.stdRegNumber ?? '—',
          name: r.student
            ? `${r.student.firstName} ${r.student.lastName}`.trim()
            : '—',
          batch: r.student?.batch?.name ?? '—',
          outstanding: paisaToAmount(out),
          dueDate: r.dueDate,
          daysOverdue: overdue,
        };
      })
      .filter((r) => r.daysOverdue > 0 && r.outstanding !== '0.00')
      .sort((a, b) => b.daysOverdue - a.daysOverdue);
  }

  /** GET /finance/reports/by-batch — collected vs outstanding per batch. */
  async byBatch() {
    const records = await this.duesRecords();
    const map = new Map<
      string,
      { name: string; students: number; collectedPaisa: number; outstandingPaisa: number }
    >();

    for (const r of records) {
      const key = r.student?.batch?.id ?? '—';
      const cur =
        map.get(key) ??
        { name: r.student?.batch?.name ?? 'Unassigned', students: 0, collectedPaisa: 0, outstandingPaisa: 0 };
      cur.students += 1;
      cur.collectedPaisa += amountToPaisa(r.paidAmount);
      cur.outstandingPaisa += this.outstandingPaisa(r);
      map.set(key, cur);
    }

    return [...map.values()]
      .map((v) => ({
        batch: v.name,
        students: v.students,
        collected: paisaToAmount(v.collectedPaisa),
        outstanding: paisaToAmount(v.outstandingPaisa),
      }))
      .sort((a, b) => b.outstanding.localeCompare(a.outstanding) || a.batch.localeCompare(b.batch));
  }
}
