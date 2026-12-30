import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fakeUsers } from '../../../../test/support/fake-users';
import { PrismaService } from '../../../database/prisma.service';
import { FeePlansService } from './fee-plans.service';
import { UpsertFeeStructureDto } from './dto/create-fee-plan.dto';
import { FeeComponentType } from '../../../generated/prisma/enums';

function buildPrisma(
  opts: { batch?: unknown; latest?: Record<string, unknown>; withRecords?: boolean } = {},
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

  const latest = opts.latest
    ? row('plan-1', { components: { create: [] }, ...opts.latest })
    : null;
  const tx = {
    user: fakeUsers(),
    $executeRaw: jest.fn(() => 1),
    batchFeePlan: {
      findFirst: jest.fn(() => latest),
      findUnique: jest.fn(() => latest),
      findUniqueOrThrow: jest.fn(() => latest),
      updateMany: jest.fn(),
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

  it('edits a draft in place', async () => {
    const { prisma, tx } = buildPrisma({
      latest: { version: 2, status: 'DRAFT' },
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

  it('saves a change to the plan in force as a new draft (H-04)', async () => {
    const { prisma, tx, created } = buildPrisma({
      latest: { version: 2, status: 'ACTIVE' },
    });
    await new FeePlansService(prisma).upsert('b1', base, 'finance-1');

    expect(created[0]).toMatchObject({
      version: 3,
      status: 'DRAFT',
      proposedById: 'finance-1',
    });
    expect(tx.batchFeePlan.update).not.toHaveBeenCalled();
    expect(tx.batchFeePlan.updateMany).not.toHaveBeenCalled();
  });

  describe('activate (H-04)', () => {
    const seen = new Date('2027-01-05T10:00:00.000Z');
    const activate = (who: string, version = seen, status = 'DRAFT') => {
      const { prisma, tx } = buildPrisma({
        latest: { status, proposedById: 'finance-1', updatedAt: seen },
      });
      const result = new FeePlansService(prisma).activate(
        'plan-1',
        version.toISOString(),
        who,
      );
      return { result, tx };
    };

    it('refuses the person who saved the draft', async () => {
      const { result, tx } = activate('finance-1');
      await expect(result).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.batchFeePlan.update).not.toHaveBeenCalled();
    });

    it('lets an admin put their own draft into force', async () => {
      const { prisma, tx } = buildPrisma({
        latest: { status: 'DRAFT', proposedById: 'boss-1', updatedAt: seen },
      });
      await new FeePlansService(prisma).activate(
        'plan-1',
        seen.toISOString(),
        'boss-1',
      );
      expect(tx.batchFeePlan.update).toHaveBeenCalled();
    });

    it('puts what an admin saves into force at once', async () => {
      const { prisma, tx } = buildPrisma({ latest: { status: 'ACTIVE' } });
      const saved = await new FeePlansService(prisma).upsert('b1', base, 'boss-1');
      expect(saved).toMatchObject({ status: 'ACTIVE' });
      expect(tx.batchFeePlan.updateMany).toHaveBeenCalledWith({
        where: { batchId: 'b1', status: 'ACTIVE' },
        data: { status: 'ARCHIVED' },
      });
      expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
    });

    it('refuses a draft changed after it was opened', async () => {
      const { result } = activate('finance-2', new Date(seen.getTime() - 1));
      await expect(result).rejects.toThrow('changed after you opened it');
    });

    it('refuses a structure that is not a draft', async () => {
      const { result } = activate('finance-2', seen, 'ARCHIVED');
      await expect(result).rejects.toBeInstanceOf(ConflictException);
    });

    it('archives the old structure and puts the draft into force', async () => {
      const { result, tx } = activate('finance-2');
      await expect(result).resolves.toMatchObject({ status: 'ACTIVE' });
      expect(tx.batchFeePlan.updateMany).toHaveBeenCalledWith({
        where: { batchId: 'b1', status: 'ACTIVE' },
        data: { status: 'ARCHIVED' },
      });
    });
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
