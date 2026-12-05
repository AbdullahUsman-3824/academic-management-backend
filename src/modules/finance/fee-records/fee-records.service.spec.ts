import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { FeeRecordsService } from './fee-records.service';

interface InstallmentInput {
  sequence: number;
  amount: string;
  dueDate: Date;
}
interface RecordData {
  studentId: string;
  studentAcademicRecordId: string;
  totalAmount: string;
  discountAmount: string;
  netAmount: string;
  scholarshipSnapshot: unknown;
  installments: { create: InstallmentInput[] };
}

interface Plan {
  id: string;
  batchId: string;
  academicSessionId: string;
  semesterId: string;
  status: string;
  totalAmount: number;
  installmentCount: number;
  dueDate: Date;
  graceDays: number;
  dailyFineAmount: number;
  fineCap: number | null;
  components: unknown;
  semester: { number: number };
}

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'plan-1',
    batchId: 'batch-1',
    academicSessionId: 'session-1',
    semesterId: 'sem-1',
    status: 'ACTIVE',
    totalAmount: 1000,
    installmentCount: 3,
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    graceDays: 0,
    dailyFineAmount: 0,
    fineCap: null,
    components: null,
    semester: { number: 3 },
    ...overrides,
  };
}

interface BuildOpts {
  plan?: Plan | null;
  targets?: Array<{ id: string; studentId: string }>;
  existing?: Array<{ studentAcademicRecordId: string }>;
  scholarships?: Array<Record<string, unknown>>;
}

function buildPrisma(opts: BuildOpts) {
  let counter = 0;
  const createdRecords: RecordData[] = [];
  const auditRows: unknown[] = [];

  const tx = {
    studentFeeRecord: {
      create: jest.fn(
        ({ data }: { data: RecordData }): {
          id: string;
          studentId: string;
          netAmount: string;
          discountAmount: string;
          installments: Array<{ id: string }>;
        } => {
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
        },
      ),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: unknown }) => {
        auditRows.push(data);
        return data;
      }),
    },
  };

  const prisma = {
    batchFeePlan: { findUnique: jest.fn(() => opts.plan ?? null) },
    studentAcademicRecord: {
      findMany: jest.fn(() => opts.targets ?? []),
    },
    studentFeeRecord: { findMany: jest.fn(() => opts.existing ?? []) },
    scholarship: { findMany: jest.fn(() => opts.scholarships ?? []) },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  return {
    prisma: prisma as unknown as PrismaService,
    tx,
    createdRecords,
    auditRows,
  };
}

describe('FeeRecordsService.assignBulk', () => {
  it('creates snapshot records with 3 installments summing to the net amount', async () => {
    const { prisma, createdRecords } = buildPrisma({
      plan: makePlan(),
      targets: [
        { id: 'rec-a', studentId: 'stu-1' },
        { id: 'rec-b', studentId: 'stu-2' },
      ],
    });
    const service = new FeeRecordsService(prisma);

    const result = await service.assignBulk({
      feePlanId: 'plan-1',
      assignAllInBatch: true,
    });

    expect(result.created).toBe(2);
    expect(result.skipped).toBe(0);
    expect(createdRecords).toHaveLength(2);

    for (const data of createdRecords) {
      expect(data.totalAmount).toBe('1000.00');
      expect(data.netAmount).toBe('1000.00');
      const amounts = data.installments.create.map((i) =>
        Math.round(Number(i.amount) * 100),
      );
      expect(amounts).toEqual([33333, 33333, 33334]);
      expect(amounts.reduce((a, b) => a + b, 0)).toBe(100000);
    }
  });

  it('auto-applies an active recurring scholarship into the snapshot', async () => {
    const { prisma, createdRecords } = buildPrisma({
      plan: makePlan({ installmentCount: 1 }),
      targets: [{ id: 'rec-a', studentId: 'stu-1' }],
      scholarships: [
        {
          id: 'sch-1',
          studentId: 'stu-1',
          title: 'Sibling',
          type: 'PERCENTAGE',
          value: 10,
          scope: 'ALL_COMPONENTS',
          componentLabel: null,
          effectiveFromSemester: null,
          effectiveUntilSemester: null,
        },
      ],
    });
    const service = new FeeRecordsService(prisma);

    await service.assignBulk({ feePlanId: 'plan-1', assignAllInBatch: true });

    expect(createdRecords[0].discountAmount).toBe('100.00');
    expect(createdRecords[0].netAmount).toBe('900.00');
    expect(createdRecords[0].scholarshipSnapshot).toHaveLength(1);
  });

  it('skips students who already have a record for the plan (idempotent)', async () => {
    const { prisma, createdRecords } = buildPrisma({
      plan: makePlan({ installmentCount: 2 }),
      targets: [
        { id: 'rec-a', studentId: 'stu-1' },
        { id: 'rec-b', studentId: 'stu-2' },
      ],
      existing: [{ studentAcademicRecordId: 'rec-a' }],
    });
    const service = new FeeRecordsService(prisma);

    const result = await service.assignBulk({
      feePlanId: 'plan-1',
      assignAllInBatch: true,
    });

    expect(result.created).toBe(1);
    expect(result.skipped).toBe(1);
    expect(createdRecords).toHaveLength(1);
    expect(createdRecords[0].studentAcademicRecordId).toBe('rec-b');
  });

  it('rejects assigning a non-ACTIVE plan', async () => {
    const { prisma } = buildPrisma({
      plan: makePlan({ status: 'DRAFT' }),
      targets: [{ id: 'rec-a', studentId: 'stu-1' }],
    });
    const service = new FeeRecordsService(prisma);

    await expect(
      service.assignBulk({ feePlanId: 'plan-1', assignAllInBatch: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when no students match the scope', async () => {
    const { prisma } = buildPrisma({ plan: makePlan(), targets: [] });
    const service = new FeeRecordsService(prisma);

    await expect(
      service.assignBulk({ feePlanId: 'plan-1', assignAllInBatch: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
