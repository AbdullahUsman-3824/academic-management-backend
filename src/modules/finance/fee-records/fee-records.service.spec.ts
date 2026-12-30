import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { VouchersService } from '../vouchers/vouchers.service';
import { fakeFee, installment } from '../../../../test/support/fake-fee';
import { FeeRecordsService } from './fee-records.service';

// How challans follow the balance has its own tests in challan-sync.util.spec.ts.
jest.mock('../common/challan-sync.util', () => ({ syncChallans: jest.fn() }));

interface AcademicRecord {
  id: string;
  studentId: string;
  semesterId: string;
  semester: { number: number } | null;
  section: { batchId: string } | null;
  student: { batchId: string };
}

interface StructureRow {
  id: string;
  batchId: string;
  name: string;
  status: string;
  graceDays: number;
  dailyFineAmount: number;
  fineCap: number | null;
  installmentCount: number;
  components: Array<{
    code: string;
    name: string;
    type: 'RECURRING' | 'ONE_TIME';
    amount: number;
    displayOrder: number;
  }>;
}

interface RecordCreateData {
  studentId: string;
  studentAcademicRecordId: string;
  batchFeePlanId: string;
  totalAmount: string;
  discountAmount: string;
  netAmount: string;
  scholarshipSnapshot: unknown;
  componentsSnapshot: unknown;
  installmentCount: number;
  installments: {
    create: Array<{ sequence: number; amount: string }>;
  };
}

const makeRecord = (over: Partial<AcademicRecord> = {}): AcademicRecord => ({
  id: 'ar-1',
  studentId: 'stu-1',
  semesterId: 'sem-1',
  semester: { number: 1 },
  section: { batchId: 'batch-1' },
  student: { batchId: 'batch-1' },
  ...over,
});

const makeStructure = (over: Partial<StructureRow> = {}): StructureRow => ({
  id: 'plan-1',
  batchId: 'batch-1',
  name: 'LLB 2026 fee structure',
  status: 'ACTIVE',
  graceDays: 0,
  dailyFineAmount: 0,
  fineCap: null,
  installmentCount: 3,
  components: [
    { code: 'tuition', name: 'Tuition', type: 'RECURRING', amount: 1000, displayOrder: 1 },
    { code: 'admission', name: 'Admission', type: 'ONE_TIME', amount: 200, displayOrder: 2 },
  ],
  ...over,
});

interface BuildOpts {
  session?: { id: string; name: string } | null;
  records?: AcademicRecord[];
  structures?: StructureRow[];
  batchNames?: Array<{ id: string; name: string }>;
  scholarships?: Array<Record<string, unknown>>;
  existing?: ExistingRecord[];
  liveVouchers?: Array<{
    studentFeeRecordId: string;
    installmentId: string | null;
  }>;
  voucherIssues?: number;
}

interface ExistingRecord {
  id: string;
  studentAcademicRecordId: string;
  batchFeePlanId: string;
  installmentCount: number;
  netAmount: string;
  fineAmount: string;
  paidAmount: string;
  installments: Array<{
    id: string;
    status: string;
    amount: string;
    fineAmount: string;
    paidAmount: string;
  }>;
}

const makeExistingRecord = (
  over: Partial<ExistingRecord> = {},
): ExistingRecord => ({
  id: 'rec-ar-2',
  studentAcademicRecordId: 'ar-2',
  batchFeePlanId: 'plan-1',
  installmentCount: 3,
  netAmount: '1200.00',
  fineAmount: '0.00',
  paidAmount: '0.00',
  installments: [
    { id: 'inst-1', status: 'PENDING', amount: '400.00', fineAmount: '0.00', paidAmount: '0.00' },
    { id: 'inst-2', status: 'PENDING', amount: '400.00', fineAmount: '0.00', paidAmount: '0.00' },
    { id: 'inst-3', status: 'PENDING', amount: '400.00', fineAmount: '0.00', paidAmount: '0.00' },
  ],
  ...over,
});

function buildPrisma(opts: BuildOpts = {}) {
  let counter = 0;
  const createdRecords: RecordCreateData[] = [];

  const tx = {
    studentFeeRecord: {
      create: jest.fn(({ data }: { data: RecordCreateData }) => {
        createdRecords.push(data);
        return {
          id: `rec-${++counter}`,
          studentId: data.studentId,
          netAmount: data.netAmount,
          discountAmount: data.discountAmount,
          installments: data.installments.create.map((_, i) => ({
            id: `inst-${i}`,
          })),
        };
      }),
    },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    academicSession: {
      findUnique: jest.fn(() =>
        'session' in opts
          ? opts.session
          : { id: 'session-1', name: 'Fall 2026' },
      ),
    },
    studentAcademicRecord: {
      findMany: jest.fn(() => opts.records ?? []),
    },
    batchFeePlan: {
      findMany: jest.fn(() => opts.structures ?? []),
    },
    batch: {
      findMany: jest.fn(() => opts.batchNames ?? []),
    },
    scholarship: {
      findMany: jest.fn(() => opts.scholarships ?? []),
    },
    studentFeeRecord: {
      findMany: jest.fn(() => opts.existing ?? []),
    },
    feeVoucher: {
      findMany: jest.fn(() => opts.liveVouchers ?? []),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  const vouchers = {
    issueForRecords: jest.fn(() =>
      Promise.resolve({ issued: opts.voucherIssues ?? 0 }),
    ),
  };

  return {
    prisma: prisma as unknown as PrismaService,
    vouchers: vouchers as unknown as VouchersService,
    tx,
    createdRecords,
  };
}

describe('FeeRecordsService.previewSession', () => {
  it('groups per batch + semester and only charges one-time fees in semester 1', async () => {
    const { prisma, vouchers } = buildPrisma({
      records: [
        makeRecord({ id: 'ar-1' }),
        makeRecord({ id: 'ar-2', studentId: 'stu-2' }),
        makeRecord({
          id: 'ar-3',
          studentId: 'stu-3',
          semesterId: 'sem-3',
          semester: { number: 3 },
          section: { batchId: 'batch-2' },
          student: { batchId: 'batch-2' },
        }),
      ],
      structures: [makeStructure()],
      batchNames: [
        { id: 'batch-1', name: 'LLB 2026' },
        { id: 'batch-2', name: 'LLB 2027' },
      ],
      existing: [makeExistingRecord()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    const res = await service.previewSession('session-1');

    expect(res.totals.students).toBe(3);
    expect(res.totals.batches).toBe(2);
    expect(res.totals.assigned).toBe(1);
    expect(res.totals.studentsWithChallans).toBe(0);
    expect(res.totals.studentsMissingChallans).toBe(1);
    expect(res.totals.studentsToIssue).toBe(2);

    const sem1 = res.rows.find((r) => r.batchId === 'batch-1');
    expect(sem1?.students).toBe(2);
    expect(sem1?.assigned).toBe(1);
    expect(sem1?.studentsMissingChallans).toBe(1);
    expect(sem1?.oneTime).toBe('200.00');
    expect(sem1?.feePerStudent).toBe('1200.00');

    const noStructure = res.rows.find((r) => r.batchId === 'batch-2');
    expect(noStructure?.structureExists).toBe(false);
    expect(noStructure?.feePerStudent).toBe('0.00');
  });

  it('throws for an unknown session', async () => {
    const { prisma, vouchers } = buildPrisma({ session: null });
    const service = new FeeRecordsService(prisma, vouchers);
    await expect(service.previewSession('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('FeeRecordsService.assignSession', () => {
  it('creates a snapshot per student and splits the net amount', async () => {
    const { prisma, vouchers, createdRecords } = buildPrisma({
      records: [makeRecord()],
      structures: [makeStructure()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    const res = await service.assignSession({
      academicSessionId: 'session-1',
      installmentCount: 2,
    });

    expect(res.created).toBe(1);
    expect(res.skipped).toBe(0);
    expect(createdRecords).toHaveLength(1);

    const data = createdRecords[0];
    expect(data.totalAmount).toBe('1200.00'); // recurring + one-time (sem 1)
    expect(data.netAmount).toBe('1200.00');
    expect(data.installmentCount).toBe(2);

    const amounts = data.installments.create.map((i) =>
      Math.round(Number(i.amount) * 100),
    );
    expect(amounts).toEqual([60000, 60000]);
  });

  it('charges only recurring fees after the first semester', async () => {
    const { prisma, vouchers, createdRecords } = buildPrisma({
      records: [
        makeRecord({
          semesterId: 'sem-3',
          semester: { number: 3 },
        }),
      ],
      structures: [makeStructure()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    await service.assignSession({ academicSessionId: 'session-1' });

    expect(createdRecords[0].totalAmount).toBe('1000.00');
  });

  it('applies an active recurring scholarship', async () => {
    const { prisma, vouchers, createdRecords } = buildPrisma({
      records: [makeRecord()],
      structures: [makeStructure()],
      scholarships: [
        { recurring: true,
          id: 'sch-1',
          studentId: 'stu-1',
          title: 'Sibling',
          type: 'PERCENTAGE',
          value: 10,
          scope: 'ALL_COMPONENTS',
          componentCode: null,
          effectiveFromSemester: null,
          effectiveUntilSemester: null,
        },
      ],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    await service.assignSession({ academicSessionId: 'session-1' });

    expect(createdRecords[0].discountAmount).toBe('120.00');
    expect(createdRecords[0].netAmount).toBe('1080.00');
    expect(
      (createdRecords[0].scholarshipSnapshot as unknown[]).length,
    ).toBe(1);
  });

  it('skips a student already assigned this semester', async () => {
    const { prisma, vouchers, createdRecords } = buildPrisma({
      records: [makeRecord({ id: 'ar-1' }), makeRecord({ id: 'ar-2', studentId: 'stu-2' })],
      structures: [makeStructure()],
      existing: [makeExistingRecord()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    const res = await service.assignSession({
      academicSessionId: 'session-1',
    });

    expect(res.created).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.skippedRecords[0].reason).toBe('already_assigned');
    expect(createdRecords[0].studentAcademicRecordId).toBe('ar-1');
  });

  it('rejects when no batch has an active structure', async () => {
    const { prisma, vouchers } = buildPrisma({
      records: [makeRecord()],
      structures: [makeStructure({ status: 'DRAFT' })],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    await expect(
      service.assignSession({ academicSessionId: 'session-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when the session has no students', async () => {
    const { prisma, vouchers } = buildPrisma({
      records: [],
      structures: [makeStructure()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    await expect(
      service.assignSession({ academicSessionId: 'session-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires a due date before generating challans', async () => {
    const { prisma, vouchers } = buildPrisma({
      records: [makeRecord()],
      structures: [makeStructure()],
    });
    const service = new FeeRecordsService(prisma, vouchers);

    await expect(
      service.assignSession({
        academicSessionId: 'session-1',
        generateVouchers: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      (vouchers as unknown as { issueForRecords: jest.Mock }).issueForRecords,
    ).not.toHaveBeenCalled();
  });

  it('issues challans for the new records when asked', async () => {
    // A deadline must lie ahead, so it is counted from today.
    const dueDate = new Date(Date.now() + 30 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const { prisma, vouchers } = buildPrisma({
      records: [makeRecord()],
      structures: [makeStructure()],
      voucherIssues: 1,
    });
    const service = new FeeRecordsService(prisma, vouchers);

    const res = await service.assignSession({
      academicSessionId: 'session-1',
      generateVouchers: true,
      voucherDueDate: dueDate,
    });

    expect(
      (vouchers as unknown as { issueForRecords: jest.Mock }).issueForRecords,
    ).toHaveBeenCalledWith(
      expect.any(Array),
      new Date(dueDate),
      undefined,
    );
    expect(res.vouchersIssued).toBe(1);
    expect(res.voucherError).toBeNull();
  });
});

describe('FeeRecordsService.split', () => {
  const build = (fee: ReturnType<typeof fakeFee>) =>
    new FeeRecordsService(
      {
        $transaction: (fn: (t: typeof fee.tx) => unknown) => fn(fee.tx),
      } as unknown as PrismaService,
      {} as VouchersService,
    );
  const total = (
    fee: ReturnType<typeof fakeFee>,
    key: 'amount' | 'fineAmount' | 'paidAmount',
  ) => fee.installments.reduce((sum, i) => sum + Number(i[key]), 0);
  const paid = { paidAmount: '400.00', status: 'PAID' };

  it('locks the record before reading the balance it splits', async () => {
    const fee = fakeFee({ installments: [installment(1, '1000.00')] });
    await build(fee).split('rec-1', { count: 2 });
    expect(fee.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      fee.tx.studentFeeRecord.findUnique.mock.invocationCallOrder[0],
    );
    expect(fee.installments.map((i) => i.amount)).toEqual(['500.00', '500.00']);
  });

  it('refuses while a payment waits for approval', async () => {
    const fee = fakeFee({ installments: [installment(1, '1000.00')] });
    fee.tx.paymentRecord.findFirst.mockReturnValue({ id: 'pay-1' });
    await expect(build(fee).split('rec-1', { count: 2 })).rejects.toThrow(
      'waiting for approval',
    );
    expect(fee.installments).toHaveLength(1);
  });

  it('keeps an installment that was paid out of order (H-05, SEC-AUD-02)', async () => {
    const fee = fakeFee({
      installments: [
        installment(1, '400.00'),
        installment(2, '400.00'),
        installment(3, '400.00', paid),
      ],
    });
    await build(fee).split('rec-1', { count: 2 });
    expect(fee.installments.map((i) => [i.id, i.sequence, i.amount])).toEqual([
      ['inst-1', 1, '800.00'],
      ['inst-3', 2, '400.00'],
    ]);
    expect(total(fee, 'amount')).toBe(1200);
  });

  it('never plans fewer parts than already hold money', async () => {
    const fee = fakeFee({
      installments: [installment(1, '400.00', paid), installment(2, '400.00', { paidAmount: '1.00' }), installment(3, '400.00')],
    });
    await expect(build(fee).split('rec-1', { count: 2 })).rejects.toThrow(
      'already have payments',
    );
  });

  it('splits an owed fine without losing or doubling it', async () => {
    const fee = fakeFee({
      installments: [installment(1, '1000.00', { fineAmount: '300.00' })],
    });
    await build(fee).split('rec-1', { count: 3 });
    expect([total(fee, 'amount'), total(fee, 'fineAmount')]).toEqual([1000, 300]);
  });
});
