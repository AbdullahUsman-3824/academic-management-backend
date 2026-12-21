import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { FeePlansService } from './fee-plans.service';
import { UpsertFeeStructureDto } from './dto/create-fee-plan.dto';
import { FeeComponentType } from '../../../generated/prisma/enums';

function buildPrisma(
  opts: { batch?: unknown; latest?: unknown; withRecords?: boolean } = {},
) {
  const created: Record<string, unknown>[] = [];

  const row = (id: string, data: Record<string, unknown>) => {
    const componentData =
      (data.components as { create?: Record<string, unknown>[] })?.create ?? [];
    return {
      id,
      batchId: 'b1',
      name: 'LLB 2027 fee structure',
      version: 1,
      currency: 'PKR',
      status: 'ACTIVE',
      graceDays: 0,
      dailyFineAmount: '0',
      fineCap: null,
      installmentCount: 1,
      updatedAt: null,
      ...data,
      components: componentData.map((c, index) => ({
        id: `cmp-${id}-${index + 1}`,
        displayOrder: index + 1,
        ...c,
      })),
      batch: { id: 'b1', name: 'LLB 2027' },
      _count: { feeRecords: opts.withRecords ? 3 : 0 },
    };
  };

  const tx = {
    batchFeePlan: {
      findFirst: jest.fn(() => opts.latest ?? null),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return row(`plan-${created.length}`, data);
      }),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        row('plan-1', data),
      ),
    },
    auditLog: { create: jest.fn(() => ({})) },
  };

  const prisma = {
    batch: {
      findUnique: jest.fn(() =>
        'batch' in opts
          ? opts.batch
          : { id: 'b1', name: 'LLB 2027' },
      ),
    },
    batchFeePlan: {
      findFirst: jest.fn(() => opts.latest ?? null),
      findMany: jest.fn(() => []),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };

  return { prisma: prisma as unknown as PrismaService, tx, created };
}

const base: UpsertFeeStructureDto = {
  components: [
    {
      code: 'tuition',
      name: 'Tuition Fee',
      type: FeeComponentType.RECURRING,
      amount: 60000,
    },
    {
      code: 'admission',
      name: 'Admission Fee',
      type: FeeComponentType.ONE_TIME,
      amount: 10000,
    },
  ],
  graceDays: 3,
  dailyFineAmount: 100,
};

describe('FeePlansService (degree-wide structure)', () => {
  it('creates a versioned structure with flat components', async () => {
    const { prisma, tx, created } = buildPrisma();
    const service = new FeePlansService(prisma);

    const result = await service.upsert('b1', base, 'admin-1');

    expect(tx.batchFeePlan.create).toHaveBeenCalled();
    expect(created[0].batchId).toBe('b1');
    expect(created[0].version).toBe(1);
    expect(
      (created[0].components as { create: unknown[] }).create,
    ).toHaveLength(2);
    expect(result.recurringTotal).toBe('60000.00');
    expect(result.firstSemesterTotal).toBe('70000.00');
    expect(result.version).toBe(1);
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it('edits the current plan in place while no fee records reference it', async () => {
    const { prisma, tx } = buildPrisma({
      latest: { id: 'plan-1', version: 2, _count: { feeRecords: 0 } },
    });
    const service = new FeePlansService(prisma);

    await service.upsert('b1', base);

    expect(tx.batchFeePlan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'plan-1' },
        data: expect.objectContaining({
          components: expect.objectContaining({ deleteMany: {} }) as unknown,
        }) as unknown,
      }),
    );
    expect(tx.batchFeePlan.create).not.toHaveBeenCalled();
  });

  it('archives the used plan and publishes a new version', async () => {
    const { prisma, tx, created } = buildPrisma({
      latest: { id: 'plan-1', version: 2, _count: { feeRecords: 5 } },
      withRecords: true,
    });
    const service = new FeePlansService(prisma);

    await service.upsert('b1', base);

    expect(tx.batchFeePlan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'plan-1' },
        data: { status: 'ARCHIVED' },
      }),
    );
    expect(created[0].version).toBe(3);
  });

  it('rejects a batch that does not exist', async () => {
    const { prisma } = buildPrisma({ batch: null });
    const service = new FeePlansService(prisma);
    await expect(service.upsert('missing', base)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects an empty structure', async () => {
    const { prisma } = buildPrisma();
    const service = new FeePlansService(prisma);
    await expect(
      service.upsert('b1', { components: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a non-positive component amount', async () => {
    const { prisma } = buildPrisma();
    const service = new FeePlansService(prisma);
    await expect(
      service.upsert('b1', {
        components: [
          {
            name: 'Tuition Fee',
            type: FeeComponentType.RECURRING,
            amount: 0,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uniquifies duplicate component codes', async () => {
    const { prisma, created } = buildPrisma();
    const service = new FeePlansService(prisma);

    await service.upsert('b1', {
      components: [
        { code: 'fee', name: 'Tuition', type: FeeComponentType.RECURRING, amount: 100 },
        { code: 'fee', name: 'Lab', type: FeeComponentType.RECURRING, amount: 50 },
      ],
    });

    const rows = (created[0].components as {
      create: { code: string }[];
    }).create;
    expect(rows.map((r) => r.code)).toEqual(['fee', 'fee_2']);
  });
});
