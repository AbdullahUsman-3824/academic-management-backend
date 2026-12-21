import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { StudentFeesService } from './student-fees.service';

const DAY = 86_400_000;

function buildPrisma(overrides: {
  student?: { id: string } | null;
  records?: unknown[];
  activeVoucher?: unknown;
  detailVoucher?: unknown;
  vouchers?: unknown[];
  printVoucher?: unknown;
  payments?: unknown[];
} = {}) {
  const prisma = {
    student: {
      findUnique: jest.fn(() =>
        overrides.student === undefined ? { id: 'stu-1' } : overrides.student,
      ),
    },
    studentFeeRecord: {
      findMany: jest.fn(() => overrides.records ?? []),
    },
    feeVoucher: {
      findFirst: jest.fn((_arg: { where: unknown }) =>
        overrides.activeVoucher !== undefined || overrides.detailVoucher !== undefined
          ? (overrides.activeVoucher ?? overrides.detailVoucher ?? null)
          : null,
      ),
      findUnique: jest.fn((_arg: { where: unknown }) => overrides.printVoucher ?? null),
      findMany: jest.fn((_arg: { where: unknown }) => overrides.vouchers ?? []),
      updateMany: jest.fn(() => ({ count: 0 })),
    },
    paymentRecord: {
      findMany: jest.fn(() => overrides.payments ?? []),
    },
  };
  return prisma as unknown as PrismaService & typeof prisma;
}

const record = (over: Record<string, unknown> = {}) => ({
  id: 'rec-1',
  netAmount: '50000.00',
  fineAmount: '0.00',
  paidAmount: '0.00',
  totalAmount: '50000.00',
  discountAmount: '0.00',
  status: 'PENDING',
  componentsSnapshot: [{ name: 'Tuition', amount: 50000 }],
  batchFeePlan: { name: 'Fall 2026 Sem 1' },
  studentAcademicRecord: {
    semester: { number: 1 },
    academicSession: { name: 'Fall 2026' },
  },
  installments: [],
  ...over,
});

const voucherRow = (over: Record<string, unknown> = {}) => ({
  id: 'v-1',
  voucherNo: 'LAW-2027-1',
  type: 'FULL',
  status: 'ISSUED',
  amountDue: '25000.00',
  fineAmount: '0.00',
  totalAmount: '25000.00',
  dueDate: new Date(Date.now() + DAY),
  blocked: false,
  createdAt: new Date(),
  reissuedFromId: null,
  installment: { sequence: 1 },
  studentFeeRecord: {
    studentAcademicRecord: {
      semester: { number: 1 },
      academicSession: { name: 'Fall 2026' },
    },
  },
  snapshotJson: { voucherNo: 'LAW-2027-1' },
  ...over,
});

describe('StudentFeesService.getFeeStatus', () => {
  it('computes per-record outstanding and totals', async () => {
    const prisma = buildPrisma({
      records: [
        record({ netAmount: '50000.00', paidAmount: '20000.00', fineAmount: '1000.00' }),
        record({ id: 'rec-2', netAmount: '10000.00', paidAmount: '10000.00' }),
      ],
    });
    const svc = new StudentFeesService(prisma);

    const res = await svc.getFeeStatus('user-1');

    expect(res.records[0].outstanding).toBe('31000.00'); // 50000+1000-20000
    expect(res.records[1].outstanding).toBe('0.00');
    expect(res.totals.outstanding).toBe('31000.00');
    expect(res.totals.paid).toBe('30000.00');
    expect(res.totals.fine).toBe('1000.00');
  });

  it('throws when the user has no student profile', async () => {
    const prisma = buildPrisma({ student: null });
    const svc = new StudentFeesService(prisma);
    await expect(svc.getFeeStatus('user-x')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('StudentFeesService.getActiveVoucher', () => {
  it('persists overdue challans before reading (lazy expiry, no scheduler)', async () => {
    const prisma = buildPrisma({ activeVoucher: voucherRow() });
    const svc = new StudentFeesService(prisma);

    await svc.getActiveVoucher('user-1');

    const { updateMany } = prisma.feeVoucher as unknown as {
      updateMany: jest.Mock;
    };
    expect(updateMany).toHaveBeenCalledWith({
      where: { status: 'ISSUED', dueDate: { lt: expect.any(Date) as Date } },
      data: { status: 'EXPIRED' },
    });
  });

  it('returns the latest challan as ACTIVE while its due date is ahead', async () => {
    const prisma = buildPrisma({ activeVoucher: voucherRow() });
    const svc = new StudentFeesService(prisma);
    const res = await svc.getActiveVoucher('user-1');

    expect(res?.voucherNo).toBe('LAW-2027-1');
    expect(res?.state).toBe('ACTIVE');
    expect(res?.message).toBeNull();
    expect(res?.daysLeft).toBeGreaterThan(0);
    expect(res?.semesterNumber).toBe(1);
    expect(res?.dueDate).toEqual(expect.any(Date));

    const where = prisma.feeVoucher.findFirst.mock.calls[0][0].where as {
      status: { in: string[] };
      blocked: boolean;
      studentFeeRecord: { studentId: string };
    };
    expect(where.status.in).toEqual(['ISSUED', 'EXPIRED']);
    expect(where.blocked).toBe(false);
    expect(where.studentFeeRecord).toEqual({ studentId: 'stu-1' });
  });

  it('marks an ISSUED challan past its due date as EXPIRED with a message', async () => {
    const prisma = buildPrisma({
      activeVoucher: voucherRow({ dueDate: new Date(Date.now() - DAY) }),
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.getActiveVoucher('user-1');

    expect(res?.state).toBe('EXPIRED');
    expect(res?.daysLeft).toBe(0);
    expect(res?.message).toMatch(/expired/i);
  });

  it('returns a persisted EXPIRED challan so the student can be told to reissue', async () => {
    const prisma = buildPrisma({
      activeVoucher: voucherRow({
        status: 'EXPIRED',
        dueDate: new Date(Date.now() - 2 * DAY),
      }),
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.getActiveVoucher('user-1');

    expect(res?.state).toBe('EXPIRED');
    expect(res?.message).toMatch(/expired/i);
  });

  it('returns null when no challan has been issued', async () => {
    const prisma = buildPrisma({ activeVoucher: null });
    const svc = new StudentFeesService(prisma);
    await expect(svc.getActiveVoucher('user-1')).resolves.toBeNull();
  });
});

describe('StudentFeesService.listMyVouchers', () => {
  it('lists every voucher with an effective status and payable flag', async () => {
    const prisma = buildPrisma({
      vouchers: [
        voucherRow({ id: 'v-new' }),
        voucherRow({
          id: 'v-old',
          status: 'ISSUED',
          dueDate: new Date(Date.now() - 3 * DAY),
        }),
        voucherRow({ id: 'v-paid', status: 'PAID' }),
        voucherRow({ id: 'v-re', status: 'REISSUED' }),
      ],
    });
    const svc = new StudentFeesService(prisma);

    const rows = await svc.listMyVouchers('user-1');

    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.id === 'v-new')?.status).toBe('ISSUED');
    expect(rows.find((r) => r.id === 'v-new')?.payable).toBe(true);
    const expired = rows.find((r) => r.id === 'v-old');
    expect(expired?.status).toBe('EXPIRED');
    expect(expired?.payable).toBe(false);
    expect(rows.find((r) => r.id === 'v-paid')?.payable).toBe(false);
    expect(rows.find((r) => r.id === 'v-re')?.payable).toBe(false);

    const where = prisma.feeVoucher.findMany.mock.calls[0][0].where as {
      studentFeeRecord: { studentId: string };
    };
    expect(where.studentFeeRecord).toEqual({ studentId: 'stu-1' });
  });
});

describe('StudentFeesService.getMyVoucher', () => {
  it('returns the student own voucher with its reissue links', async () => {
    const prisma = buildPrisma({
      detailVoucher: {
        ...voucherRow(),
        reissuedFrom: null,
        reissuedTo: [{ id: 'v-2', voucherNo: 'LAW-2027-2', status: 'ISSUED' }],
      },
    });
    const svc = new StudentFeesService(prisma);

    const res = await svc.getMyVoucher('user-1', 'v-1');

    expect(res.voucherNo).toBe('LAW-2027-1');
    expect(res.reissuedTo).toHaveLength(1);
  });

  it('throws 404 for another student voucher (no existence leak)', async () => {
    const prisma = buildPrisma({ detailVoucher: null });
    const svc = new StudentFeesService(prisma);
    await expect(svc.getMyVoucher('user-1', 'v-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('StudentFeesService.printMyVoucher', () => {
  const snapshot = {
    voucherNo: 'LAW-2027-1',
    issuedAt: new Date().toISOString(),
    student: { name: 'Ali Ahmed', regNo: '2024-LAW-001' },
    batch: 'Fall 2024',
    session: 'Fall 2026',
    semesterNumber: 1,
    installment: { sequence: 1 },
    components: [{ name: 'Tuition', amount: '25000.00' }],
    amountDue: '25000.00',
    fineAmount: '0.00',
    totalAmount: '25000.00',
    dueDate: new Date(Date.now() + DAY).toISOString(),
    bank: { name: 'HBL', branch: 'Main', iban: null, channel: null },
  };

  const base = {
    id: 'v-1',
    status: 'ISSUED',
    dueDate: new Date(Date.now() + DAY),
    blocked: false,
    snapshotJson: snapshot,
    studentFeeRecord: { studentId: 'stu-1' },
  };

  it('returns printable HTML for the student own active challan', async () => {
    const prisma = buildPrisma({ printVoucher: base });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('html' in res).toBe(true);
  });

  it('refuses an expired challan (status shown only, no download)', async () => {
    const prisma = buildPrisma({
      printVoucher: {
        ...base,
        status: 'EXPIRED',
        dueDate: new Date(Date.now() - 10 * DAY),
      },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(403);
    expect('error' in res && res.error).toMatch(/expired/i);
  });

  it('refuses a challan past its due date even if still ISSUED', async () => {
    const prisma = buildPrisma({
      printVoucher: { ...base, dueDate: new Date(Date.now() - DAY) },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(403);
  });

  it('refuses a paid challan', async () => {
    const prisma = buildPrisma({
      printVoucher: { ...base, status: 'PAID' },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(403);
    expect('error' in res && res.error).toMatch(/paid/i);
  });

  it('blocks printing another student challan (no IDOR)', async () => {
    const prisma = buildPrisma({
      printVoucher: { ...base, studentFeeRecord: { studentId: 'other' } },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(404);
  });

  it('blocks a challan the finance desk stopped', async () => {
    const prisma = buildPrisma({ printVoucher: { ...base, blocked: true } });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(403);
  });
});
