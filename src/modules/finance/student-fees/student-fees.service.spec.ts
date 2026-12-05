import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { StudentFeesService } from './student-fees.service';

const DAY = 86_400_000;

function buildPrisma(overrides: {
  student?: { id: string } | null;
  records?: unknown[];
  activeVoucher?: unknown;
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
      findFirst: jest.fn((_arg: { where: unknown }) => overrides.activeVoucher ?? null),
      findUnique: jest.fn((_arg: { where: unknown }) => overrides.printVoucher ?? null),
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
  dueDate: new Date('2027-01-15'),
  status: 'PENDING',
  componentsSnapshot: [{ name: 'Tuition', amount: 50000 }],
  batchFeePlan: { name: 'Fall 2026 Sem 1', semester: { number: 1 }, academicSession: { name: 'Fall 2026' } },
  installments: [],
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
  it('queries only ISSUED challans whose window contains now', async () => {
    const prisma = buildPrisma({
      activeVoucher: {
        id: 'v-1',
        voucherNo: 'LAW-2027-1',
        amountDue: '25000.00',
        fineAmount: '0.00',
        totalAmount: '25000.00',
        validFrom: new Date(Date.now() - DAY),
        validUntil: new Date(Date.now() + DAY),
        installment: { sequence: 1 },
        studentFeeRecord: { batchFeePlan: { semester: { number: 1 }, academicSession: { name: 'Fall 2026' } } },
        snapshotJson: { voucherNo: 'LAW-2027-1' },
      },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.getActiveVoucher('user-1');

    expect(res?.voucherNo).toBe('LAW-2027-1');
    const where = prisma.feeVoucher.findFirst.mock.calls[0][0].where as {
      status: string;
      validFrom: { lte: Date };
      validUntil: { gte: Date };
    };
    expect(where.status).toBe('ISSUED');
    expect(where.validFrom.lte).toBeInstanceOf(Date);
    expect(where.validUntil.gte).toBeInstanceOf(Date);
  });

  it('returns null when no challan is in-window', async () => {
    const prisma = buildPrisma({ activeVoucher: null });
    const svc = new StudentFeesService(prisma);
    await expect(svc.getActiveVoucher('user-1')).resolves.toBeNull();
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
    installment: { sequence: 1, dueDate: new Date('2027-01-15').toISOString() },
    components: [{ name: 'Tuition', amount: '25000.00' }],
    amountDue: '25000.00',
    fineAmount: '0.00',
    totalAmount: '25000.00',
    validFrom: new Date().toISOString(),
    validUntil: new Date().toISOString(),
    bank: { name: 'HBL', branch: 'Main', iban: null, channel: null },
  };

  const base = {
    id: 'v-1',
    status: 'ISSUED',
    validFrom: new Date(Date.now() - DAY),
    validUntil: new Date(Date.now() + DAY),
    snapshotJson: snapshot,
    studentFeeRecord: { studentId: 'stu-1' },
  };

  it('returns printable HTML for the student own in-window challan', async () => {
    const prisma = buildPrisma({ printVoucher: base });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('html' in res).toBe(true);
  });

  it('blocks printing an expired challan (reissue required)', async () => {
    const prisma = buildPrisma({
      printVoucher: { ...base, validUntil: new Date(Date.now() - DAY) },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(403);
  });

  it('blocks printing another student challan (no IDOR)', async () => {
    const prisma = buildPrisma({
      printVoucher: { ...base, studentFeeRecord: { studentId: 'other' } },
    });
    const svc = new StudentFeesService(prisma);
    const res = await svc.printMyVoucher('user-1', 'v-1');
    expect('error' in res && res.status).toBe(404);
  });
});
