import { PrismaService } from '../../../database/prisma.service';
import { ReportsService } from './reports.service';

const DAY = 86_400_000;
const now = Date.now();

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'r',
    netAmount: '0.00',
    fineAmount: '0.00',
    paidAmount: '0.00',
    dueDate: new Date(now),
    graceDays: 0,
    status: 'PENDING',
    student: {
      stdRegNumber: '2024-LAW-001',
      firstName: 'Ali',
      lastName: 'Ahmed',
      batch: { id: 'b1', name: 'Fall 2024' },
    },
    ...over,
  };
}

function prismaWithRecords(records: unknown[]) {
  return {
    studentFeeRecord: {
      findMany: jest.fn(() => records),
      count: jest.fn(() => 0),
    },
    paymentRecord: {
      findMany: jest.fn(() => []),
      aggregate: jest.fn(() => ({ _sum: { amount: '0' }, _count: { _all: 0 } })),
      groupBy: jest.fn(() => []),
    },
    feeVoucher: { count: jest.fn(() => 0) },
  } as unknown as PrismaService;
}

describe('ReportsService.duesAging', () => {
  it('buckets outstanding by days overdue and skips settled rows', async () => {
    const svc = new ReportsService(
      prismaWithRecords([
        row({ id: 'a', netAmount: '10000.00', dueDate: new Date(now - 10 * DAY) }),
        row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00', dueDate: new Date(now - 10 * DAY) }),
        row({ id: 'c', netAmount: '3000.00', dueDate: new Date(now - 45 * DAY) }),
        row({ id: 'd', netAmount: '2000.00', dueDate: new Date(now + 5 * DAY) }),
      ]),
    );
    const res = await svc.duesAging();

    expect(res.total).toBe('15000.00');
    const byLabel = Object.fromEntries(res.buckets.map((b) => [b.label, b]));
    expect(byLabel['Not yet due'].amount).toBe('2000.00');
    expect(byLabel['1–30 days'].amount).toBe('10000.00');
    expect(byLabel['31–60 days'].count).toBe(1);
    expect(byLabel['90+ days'].count).toBe(0);
  });
});

describe('ReportsService.defaulters', () => {
  it('returns only overdue unsettled records, most overdue first', async () => {
    const svc = new ReportsService(
      prismaWithRecords([
        row({ id: 'a', netAmount: '10000.00', dueDate: new Date(now - 10 * DAY) }),
        row({ id: 'c', netAmount: '3000.00', dueDate: new Date(now - 45 * DAY) }),
        row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00' }),
        row({ id: 'd', netAmount: '2000.00', dueDate: new Date(now + 5 * DAY) }),
      ]),
    );
    const res = await svc.defaulters();

    expect(res.map((r) => r.recordId)).toEqual(['c', 'a']);
    expect(res[0].daysOverdue).toBe(45);
    expect(res[0].outstanding).toBe('3000.00');
  });
});

describe('ReportsService.byBatch', () => {
  it('groups collected vs outstanding per batch', async () => {
    const svc = new ReportsService(
      prismaWithRecords([
        row({ id: 'a', netAmount: '10000.00', paidAmount: '4000.00', student: { stdRegNumber: 'x', firstName: 'A', lastName: 'B', batch: { id: 'b1', name: 'Fall 2024' } } }),
        row({ id: 'c', netAmount: '6000.00', student: { stdRegNumber: 'y', firstName: 'C', lastName: 'D', batch: { id: 'b1', name: 'Fall 2024' } } }),
        row({ id: 'e', netAmount: '8000.00', student: { stdRegNumber: 'z', firstName: 'E', lastName: 'F', batch: { id: 'b2', name: 'Spring 2025' } } }),
      ]),
    );
    const res = await svc.byBatch();

    const fall = res.find((r) => r.batch === 'Fall 2024');
    expect(fall?.students).toBe(2);
    expect(fall?.collected).toBe('4000.00');
    expect(fall?.outstanding).toBe('12000.00');
  });
});

describe('ReportsService.collectionSummary', () => {
  it('groups verified payments by day', async () => {
    const prisma = {
      studentFeeRecord: { findMany: jest.fn(() => []), count: jest.fn(() => 0) },
      paymentRecord: {
        findMany: jest.fn(() => [
          { amount: '1000.00', paidAt: new Date('2027-01-05T09:00:00Z'), method: 'CASH' },
          { amount: '500.00', paidAt: new Date('2027-01-05T18:00:00Z'), method: 'BANK' },
          { amount: '2000.00', paidAt: new Date('2027-01-06T10:00:00Z'), method: 'CASH' },
        ]),
        aggregate: jest.fn(() => ({ _sum: { amount: '0' }, _count: { _all: 0 } })),
        groupBy: jest.fn(() => []),
      },
      feeVoucher: { count: jest.fn(() => 0) },
    } as unknown as PrismaService;
    const svc = new ReportsService(prisma);
    const res = await svc.collectionSummary('2027-01-01', '2027-01-31');

    expect(res.total).toBe('3500.00');
    expect(res.transactionCount).toBe(3);
    expect(res.byDay).toHaveLength(2);
    expect(res.byDay[0]).toEqual({ date: '2027-01-05', count: 2, amount: '1500.00' });
  });
});

describe('ReportsService.dashboard', () => {
  it('sums outstanding and counts defaulters from the records', async () => {
    const svc = new ReportsService(
      prismaWithRecords([
        row({ id: 'a', netAmount: '10000.00', dueDate: new Date(now - 10 * DAY) }),
        row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00' }),
        row({ id: 'd', netAmount: '2000.00', dueDate: new Date(now + 5 * DAY) }),
      ]),
    );
    const res = await svc.dashboard();

    expect(res.outstanding).toBe('12000.00');
    expect(res.defaultersCount).toBe(1);
    expect(res.totalRecords).toBe(3);
  });
});
