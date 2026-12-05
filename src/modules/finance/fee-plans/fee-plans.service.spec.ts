import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { FeePlansService } from './fee-plans.service';
import { CreateFeePlanDto } from './dto/create-fee-plan.dto';
import { CopyFeePlanDto } from './dto/copy-fee-plan.dto';

interface CreateData {
  totalAmount: number;
  installmentCount: number;
  graceDays?: number;
  status?: string;
  [k: string]: unknown;
}

interface BuildOpts {
  batch?: unknown;
  session?: unknown;
  semester?: unknown;
  clash?: unknown;
  source?: unknown;
}

function buildPrisma(opts: BuildOpts = {}) {
  const tx = {
    batchFeePlan: {
      create: jest.fn(({ data }: { data: CreateData }) => ({
        id: 'plan-new',
        totalAmount: data.totalAmount,
        installmentCount: data.installmentCount,
        status: data.status,
      })),
      update: jest.fn(({ data }: { data: CreateData }) => ({
        id: 'plan-1',
        totalAmount: data.totalAmount,
        installmentCount: data.installmentCount,
        status: data.status,
      })),
    },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    batch: {
      findUnique: jest.fn(() => ('batch' in opts ? opts.batch : { id: 'b1' })),
    },
    academicSession: {
      findUnique: jest.fn(() =>
        'session' in opts ? opts.session : { id: 's1' },
      ),
    },
    semester: {
      findUnique: jest.fn(() =>
        'semester' in opts
          ? opts.semester
          : { id: 'sem1', number: 3, isActive: true },
      ),
    },
    batchFeePlan: {
      findUnique: jest.fn(
        (a: { where: Record<string, unknown> }) =>
          a.where?.id !== undefined ? opts.source ?? null : opts.clash ?? null,
      ),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  return { prisma: prisma as unknown as PrismaService, tx };
}

const baseCreate: CreateFeePlanDto = {
  batchId: 'b1',
  academicSessionId: 's1',
  semesterId: 'sem1',
  totalAmount: 50000,
  installmentCount: 2,
  dueDate: '2027-01-15',
};

describe('FeePlansService', () => {
  it('creates a DRAFT plan and writes an audit entry', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new FeePlansService(prisma);

    const plan = await service.create(baseCreate, 'admin-1');

    expect(tx.batchFeePlan.create).toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalled();
    expect(tx.batchFeePlan.create.mock.calls[0][0].data.status).toBe('DRAFT');
    expect(plan.installmentCount).toBe(2);
  });

  it('rejects a duplicate plan for the same batch/session/semester', async () => {
    const { prisma } = buildPrisma({ clash: { id: 'existing' } });
    const service = new FeePlansService(prisma);

    await expect(service.create(baseCreate)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects when the batch does not exist', async () => {
    const { prisma } = buildPrisma({ batch: null });
    const service = new FeePlansService(prisma);

    await expect(service.create(baseCreate)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects an inactive semester', async () => {
    const { prisma } = buildPrisma({
      semester: { id: 'sem1', number: 3, isActive: false },
    });
    const service = new FeePlansService(prisma);

    await expect(service.create(baseCreate)).rejects.toThrow(/not active/);
  });

  it('copies a source plan, preserving terms and defaulting to DRAFT', async () => {
    const source = {
      id: 'plan-src',
      name: 'Spring S3',
      totalAmount: 45000,
      currency: 'PKR',
      installmentCount: 3,
      dueDate: new Date('2026-05-01'),
      graceDays: 7,
      dailyFineAmount: 100,
      fineCap: 1000,
      components: [{ name: 'Tuition', amount: 45000 }],
    };
    const { prisma, tx } = buildPrisma({ source });
    const service = new FeePlansService(prisma);

    const dto: CopyFeePlanDto = {
      sourcePlanId: 'plan-src',
      batchId: 'b2',
      academicSessionId: 's2',
      semesterId: 'sem2',
    };
    await service.copy(dto, 'admin-1');

    const data = tx.batchFeePlan.create.mock.calls[0][0].data;
    expect(data.totalAmount).toBe(45000);
    expect(data.installmentCount).toBe(3);
    expect(data.graceDays).toBe(7);
    expect(data.status).toBe('DRAFT');
    expect(tx.auditLog.create).toHaveBeenCalled();
  });
});
