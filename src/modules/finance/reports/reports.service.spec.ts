import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { ReportsService } from './reports.service';

const DAY = 86_400_000;
// Due dates are calendar days, stored as midnight UTC. "Today" is the college's
// day, which starts five hours before the UTC one.
const now = Date.parse(
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }),
);

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'r',
    netAmount: '0.00',
    fineAmount: '0.00',
    paidAmount: '0.00',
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

function prismaWithRecords(records: unknown[], vouchers: unknown[] = []) {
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
    feeVoucher: {
      count: jest.fn(() => 0),
      findMany: jest.fn(() => vouchers),
    },
  } as unknown as PrismaService;
}

function voucher(over: Record<string, unknown> = {}) {
  return {
    id: 'v',
    studentFeeRecordId: 'r',
    voucherNo: 'LAW-1',
    dueDate: new Date(now - DAY),
    status: 'ISSUED',
    ...over,
  };
}

describe('ReportsService.duesAging', () => {
  it('buckets outstanding by days overdue and skips settled rows', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [
          row({ id: 'a', netAmount: '10000.00' }),
          row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00' }),
          row({ id: 'c', netAmount: '3000.00' }),
          row({ id: 'd', netAmount: '2000.00' }),
        ],
        [
          voucher({ id: 'v-a', studentFeeRecordId: 'a', dueDate: new Date(now - 10 * DAY) }),
          voucher({ id: 'v-c', studentFeeRecordId: 'c', dueDate: new Date(now - 45 * DAY) }),
          voucher({ id: 'v-d', studentFeeRecordId: 'd', dueDate: new Date(now + 5 * DAY) }),
        ],
      ),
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
  it('returns only unsettled records whose challan has expired, most overdue first', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [
          row({ id: 'a', netAmount: '10000.00', dueDate: new Date(now - 10 * DAY) }),
          row({ id: 'c', netAmount: '3000.00', dueDate: new Date(now - 45 * DAY) }),
          row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00', status: 'PAID' }),
          row({ id: 'd', netAmount: '2000.00', dueDate: new Date(now + 5 * DAY) }),
        ],
        [
          voucher({ id: 'v-a', studentFeeRecordId: 'a', voucherNo: 'LAW-A', dueDate: new Date(now - 5 * DAY) }),
          voucher({ id: 'v-c', studentFeeRecordId: 'c', voucherNo: 'LAW-C', dueDate: new Date(now - 40 * DAY) }),
          voucher({ id: 'v-d', studentFeeRecordId: 'd', voucherNo: 'LAW-D', dueDate: new Date(now + 5 * DAY) }),
        ],
      ),
    );
    const res = await svc.defaulters();

    expect(res.map((r) => r.recordId)).toEqual(['c', 'a']);
    expect(res[0].voucherNo).toBe('LAW-C');
    expect(res[0].daysExpired).toBe(40);
    expect(res[0].outstanding).toBe('3000.00');
  });

  it('does not treat a record without an issued challan as a defaulter', async () => {
    const svc = new ReportsService(
      prismaWithRecords([row({ id: 'a', netAmount: '10000.00' })]),
    );
    const res = await svc.defaulters();
    expect(res).toEqual([]);
  });

  it('counts a persisted EXPIRED challan as a defaulter', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [row({ id: 'a', netAmount: '10000.00' })],
        [
          voucher({
            id: 'v-a',
            studentFeeRecordId: 'a',
            status: 'EXPIRED',
            dueDate: new Date(now - 6 * DAY),
          }),
        ],
      ),
    );
    const res = await svc.defaulters();
    expect(res.map((r) => r.recordId)).toEqual(['a']);
    expect(res[0].daysExpired).toBe(6);
  });

  it('keeps an EXPIRED status defaulter even when its due date is still ahead', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [row({ id: 'a', netAmount: '10000.00' })],
        [
          voucher({
            id: 'v-a',
            studentFeeRecordId: 'a',
            status: 'EXPIRED',
            dueDate: new Date(now + 100 * DAY),
          }),
        ],
      ),
    );
    const res = await svc.defaulters();
    expect(res.map((r) => r.recordId)).toEqual(['a']);
    expect(res[0].daysExpired).toBe(0);
  });

  it('clears default once the expired challan is replaced by a valid one', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [
          row({ id: 'a', netAmount: '10000.00' }),
          row({ id: 'c', netAmount: '3000.00' }),
        ],
        [
          // Newest first, as the createdAt-desc query returns them.
          voucher({
            id: 'v-a-new',
            studentFeeRecordId: 'a',
            dueDate: new Date(now + 10 * DAY),
          }),
          voucher({
            id: 'v-a-old',
            studentFeeRecordId: 'a',
            status: 'REISSUED',
            dueDate: new Date(now - 20 * DAY),
          }),
          voucher({
            id: 'v-c',
            studentFeeRecordId: 'c',
            status: 'EXPIRED',
            dueDate: new Date(now - 3 * DAY),
          }),
        ],
      ),
    );
    const res = await svc.defaulters();
    expect(res.map((r) => r.recordId)).toEqual(['c']);
  });
});

describe('ReportsService.defaulters hidden by other challans (M-07)', () => {
  const defaults = async (...vouchers: Record<string, unknown>[]) => {
    const svc = new ReportsService(
      prismaWithRecords([row({ netAmount: '10000.00' })], vouchers),
    );
    return (await svc.defaulters()).length === 1;
  };
  const overdue = { dueDate: new Date(now - 5 * DAY) };
  const valid = { dueDate: new Date(now + 5 * DAY) };

  it('still lists a student whose overdue challan was cancelled', async () => {
    expect(await defaults(voucher({ ...overdue, status: 'CANCELLED' }))).toBe(true);
  });

  it('still lists one with a newer challan for another installment', async () => {
    expect(await defaults(voucher(valid), voucher(overdue))).toBe(true);
  });

  it('does not list one whose challans are valid or paid', async () => {
    expect(await defaults(voucher(valid))).toBe(false);
    expect(await defaults(voucher({ ...overdue, status: 'PAID' }))).toBe(false);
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

  it('counts unique students across fee records and sorts amounts numerically', async () => {
    const svc = new ReportsService(
      prismaWithRecords([
        row({ id: 'a', netAmount: '10000.00', student: { id: 's1', stdRegNumber: 'x', firstName: 'A', lastName: 'B', batch: { id: 'b1', name: 'Fall 2024' } } }),
        row({ id: 'b', netAmount: '10000.00', student: { id: 's1', stdRegNumber: 'x', firstName: 'A', lastName: 'B', batch: { id: 'b1', name: 'Fall 2024' } } }),
        row({ id: 'c', netAmount: '9000.00', student: { id: 's2', stdRegNumber: 'y', firstName: 'C', lastName: 'D', batch: { id: 'b2', name: 'Spring 2025' } } }),
      ]),
    );
    const res = await svc.dashboard();
    expect(res.byBatch[0]).toMatchObject({ batch: 'Fall 2024', students: 1, outstanding: '20000.00' });
    expect(res.byBatch[1]).toMatchObject({ batch: 'Spring 2025', outstanding: '9000.00' });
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

describe('ReportsService.collections', () => {
  const payment = (id: string, paidAt: string) => ({
    id,
    amount: '1000',
    method: 'BANK',
    transactionRef: null,
    paidAt: new Date(paidAt),
    receivedByName: 'finance1',
    voucher: { voucherNo: 'LAW-1' },
    studentFeeRecord: {
      student: {
        stdRegNumber: '2024-LAW-001',
        firstName: 'Ali',
        lastName: null,
        batch: { name: 'Fall 2024' },
      },
    },
  });

  it('keeps payments whose institution calendar day is inside the range', async () => {
    const findMany = jest.fn(() => [
      payment('before', '2027-01-04T18:59:00Z'), // 23:59 on the 4th in Karachi
      payment('first', '2027-01-04T19:00:00Z'), // 00:00 on the 5th
      payment('last', '2027-01-06T18:59:00Z'), // 23:59 on the 6th
      payment('after', '2027-01-06T19:00:00Z'), // 00:00 on the 7th
    ]);
    const svc = new ReportsService({
      paymentRecord: { findMany },
    } as unknown as PrismaService);
    const rows = await svc.collections('2027-01-05', '2027-01-06');

    expect(rows.map((r) => [r.paymentId, r.date])).toEqual([
      ['first', '2027-01-05'],
      ['last', '2027-01-06'],
    ]);
    expect(rows[0]).toMatchObject({ name: 'Ali', amount: '1000.00' });
  });

  it('keeps a reversed payment and books the reversal on its own day (H-08)', async () => {
    const reversed = {
      ...payment('p', '2027-01-05T09:00:00Z'),
      status: 'REVERSED',
      reversedAt: new Date('2027-01-20T09:00:00Z'),
    };
    const svc = new ReportsService({
      paymentRecord: { findMany: jest.fn(() => [reversed]) },
    } as unknown as PrismaService);
    const lines = async (from: string, to: string) =>
      (await svc.collections(from, to)).map((l) => [l.type, l.date, l.amount]);

    const received = ['RECEIVED', '2027-01-05', '1000.00'];
    const takenBack = ['REVERSED', '2027-01-20', '-1000.00'];
    expect(await lines('2027-01-01', '2027-01-10')).toEqual([received]);
    expect(await lines('2027-01-01', '2027-01-31')).toEqual([received, takenBack]);
    const month = await svc.collectionSummary('2027-01-01', '2027-01-31');
    expect(month.total).toBe('0.00');
  });

  it('rejects a range that ends before it starts', async () => {
    const svc = new ReportsService({} as PrismaService);
    await expect(
      svc.collections('2027-01-06', '2027-01-05'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ReportsService.feeStatus', () => {
  it('reports status, balance and defaulter per student and semester', async () => {
    const record = (id: string, over: Record<string, unknown>) => ({
      ...row({ id, netAmount: '10000.00', ...over }),
      studentAcademicRecord: {
        semester: { number: 1 },
        academicSession: { name: 'Fall 2026' },
      },
    });
    const svc = new ReportsService(
      prismaWithRecords(
        [
          record('a', { status: 'PAID', paidAmount: '10000.00' }),
          record('b', {
            status: 'PARTIAL',
            paidAmount: '4000.00',
            fineAmount: '500.00',
          }),
          record('c', { status: 'OVERDUE' }),
          record('d', { status: 'PENDING' }),
        ],
        [
          voucher({ id: 'v-a', studentFeeRecordId: 'a', status: 'EXPIRED' }),
          voucher({
            id: 'v-b',
            studentFeeRecordId: 'b',
            dueDate: new Date(now + 5 * DAY),
          }),
          voucher({ id: 'v-c', studentFeeRecordId: 'c', status: 'EXPIRED' }),
        ],
      ),
    );
    const rows = await svc.feeStatus();
    const summary = Object.fromEntries(
      rows.map((r) => [r.recordId, [r.status, r.outstanding, r.defaulter]]),
    );

    expect(summary).toEqual({
      a: ['PAID', '0.00', false],
      b: ['PARTIAL', '6500.00', false],
      c: ['UNPAID', '10000.00', true],
      d: ['UNPAID', '10000.00', false],
    });
  });
});

describe('ReportsService.dashboard', () => {
  it('sums outstanding and counts defaulters from expired challans', async () => {
    const svc = new ReportsService(
      prismaWithRecords(
        [
          row({ id: 'a', netAmount: '10000.00', dueDate: new Date(now - 10 * DAY) }),
          row({ id: 'b', netAmount: '5000.00', paidAmount: '5000.00', status: 'PAID' }),
          row({ id: 'd', netAmount: '2000.00', dueDate: new Date(now + 5 * DAY) }),
        ],
        [
          voucher({ id: 'v-a', studentFeeRecordId: 'a', dueDate: new Date(now - 3 * DAY) }),
          voucher({ id: 'v-d', studentFeeRecordId: 'd', dueDate: new Date(now + 5 * DAY) }),
        ],
      ),
    );
    const res = await svc.dashboard();

    expect(res.outstanding).toBe('12000.00');
    expect(res.defaultersCount).toBe(1);
    expect(res.totalRecords).toBe(3);
    expect(res.feeStatus).toEqual({ paid: 1, partial: 0, unpaid: 2 });
    expect(res.duesAging.total).toBe('12000.00');
    expect(res.defaulters).toHaveLength(1);
  });
});
