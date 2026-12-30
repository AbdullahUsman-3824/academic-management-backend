import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fakeUsers } from '../../../../test/support/fake-users';
import { PrismaService } from '../../../database/prisma.service';
import { ScholarshipsService } from './scholarships.service';

// How challans follow the balance has its own tests in challan-sync.util.spec.ts.
jest.mock('../common/challan-sync.util', () => ({ syncChallans: jest.fn() }));
import { GrantScholarshipDto } from './dto/grant-scholarship.dto';
import {
  ScholarshipType,
  ScholarshipScope,
  ScholarshipStatus,
} from '../../../generated/prisma/enums';

interface Created {
  id: string;
  value: number;
  type: string;
  scope: string;
  recurring: boolean;
  status: string;
}

interface ScholarshipData {
  value: number;
  type: string;
  scope: string;
  recurring: boolean;
  status: string;
  [k: string]: unknown;
}

function buildPrisma(
  opts: {
    student?: unknown;
    semesters?: unknown[];
    planComponents?: unknown[];
    ownWork?: boolean;
    claimCount?: number;
    scholarship?: Record<string, unknown>;
  } = {},
) {
  const batchFeePlan = {
    findFirst: jest.fn(() =>
      opts.planComponents ? { components: opts.planComponents } : null,
    ),
  };
  const tx = {
    user: fakeUsers(),
    $executeRaw: jest.fn(() => 1),
    batchFeePlan,
    scholarship: {
      updateMany: jest.fn(() => ({ count: opts.claimCount ?? 1 })),
      findUniqueOrThrow: jest.fn(() => ({
        id: 'sch-1',
        studentId: 'stu-1',
        type: ScholarshipType.PERCENTAGE,
        value: '20.00',
        scope: ScholarshipScope.ALL_COMPONENTS,
        componentCode: null,
        student: { batchId: 'batch-1' },
      })),
      create: jest.fn(({ data }: { data: ScholarshipData }): Created => ({
        id: 'sch-1',
        value: data.value,
        type: data.type,
        scope: data.scope,
        recurring: data.recurring,
        status: data.status,
      })),
      update: jest.fn(({ data }: { data: Partial<ScholarshipData> }) => ({
        id: 'sch-1',
        value: data.value ?? 0,
        status: data.status,
      })),
      findUnique: jest.fn(({ where }: { where: { id?: string } }) =>
        where?.id
          ? {
              id: 'sch-1',
              type: ScholarshipType.PERCENTAGE,
              scope: ScholarshipScope.ALL_COMPONENTS,
              status: ScholarshipStatus.ACTIVE,
              studentId: 'stu-1',
              value: '20.00',
              revokeRequestedById: null,
              ...opts.scholarship,
            }
          : null,
      ),
    },
    studentFeeRecord: {
      findFirst: jest.fn((): unknown => null),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: unknown }) => data),
      findFirst: jest.fn(() => (opts.ownWork ? { id: 'log-1' } : null)),
    },
  };

  const prisma = {
    batchFeePlan,
    student: {
      findUnique: jest.fn(() =>
        'student' in opts ? opts.student : { id: 'stu-1', batchId: 'batch-1' },
      ),
    },
    semester: {
      findMany: jest.fn(() => opts.semesters ?? []),
    },
    scholarship: {
      findUnique: jest.fn(() => ({
        id: 'sch-1',
        type: ScholarshipType.PERCENTAGE,
        scope: ScholarshipScope.ALL_COMPONENTS,
        value: '20.00',
        componentCode: null,
        student: { batchId: 'batch-1' },
      })),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  return { prisma: prisma as unknown as PrismaService, tx };
}

const SEEN = '2027-01-05T10:00:00.000Z';

const baseGrant: GrantScholarshipDto = {
  studentId: 'stu-1',
  title: 'Merit 20%',
  type: ScholarshipType.PERCENTAGE,
  value: 20,
  scope: ScholarshipScope.ALL_COMPONENTS,
};

describe('ScholarshipsService', () => {
  it('grants a recurring scholarship that waits for approval, and audits it', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new ScholarshipsService(prisma);

    await service.create(baseGrant, 'admin-1');

    const data = tx.scholarship.create.mock.calls[0][0].data;
    expect(data.status).toBe(ScholarshipStatus.PENDING);
    expect(data.recurring).toBe(true);
    expect(data.approvedById).toBeUndefined();
    expect(tx.studentFeeRecord.findFirst).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it('rejects a percentage above 100', async () => {
    const { prisma } = buildPrisma();
    const service = new ScholarshipsService(prisma);

    await expect(
      service.create({ ...baseGrant, value: 150 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a component-scoped scholarship without a componentCode', async () => {
    const { prisma } = buildPrisma();
    const service = new ScholarshipsService(prisma);

    await expect(
      service.create({ ...baseGrant, scope: ScholarshipScope.COMPONENT }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects granting to a non-existent student', async () => {
    const { prisma } = buildPrisma({ student: null });
    const service = new ScholarshipsService(prisma);

    await expect(service.create(baseGrant)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('revoke (M-05)', () => {
    const revoke = async (
      scholarship: Record<string, unknown>,
      who: string,
      reason?: string,
    ) => {
      const { prisma, tx } = buildPrisma({ scholarship });
      await new ScholarshipsService(prisma).revoke('sch-1', who, reason);
      const [{ data }] = tx.scholarship.update.mock.calls[0];
      return { data, tx };
    };

    it('withdraws one that nobody approved yet', async () => {
      const { data, tx } = await revoke({ status: 'PENDING' }, 'admin-1');
      expect(data).toEqual({ status: 'REVOKED' });
      expect(tx.studentFeeRecord.findFirst).not.toHaveBeenCalled();
    });

    it('takes a reason first and a second person to carry it out', async () => {
      const first = await revoke({}, 'admin-1', 'left the programme');
      expect(first.data).toMatchObject({ revokeRequestedById: 'admin-1' });
      expect(first.data).not.toHaveProperty('status');

      const asked = { revokeRequestedById: 'admin-1' };
      await expect(revoke({}, 'admin-1')).rejects.toThrow('reason');
      await expect(revoke(asked, 'admin-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      const second = await revoke(asked, 'admin-2');
      expect(second.data).toEqual({ status: 'REVOKED' });
      // The open fee is priced again without the discount.
      expect(second.tx.studentFeeRecord.findFirst).toHaveBeenCalled();
    });

    it('lets an admin revoke at once, still with a reason', async () => {
      await expect(revoke({}, 'boss-1')).rejects.toThrow('reason');
      const { data, tx } = await revoke({}, 'boss-1', 'left the programme');
      expect(data).toMatchObject({ status: 'REVOKED' });
      expect(tx.studentFeeRecord.findFirst).toHaveBeenCalled();
    });

    it.each(['REVOKED', 'REJECTED', 'EXPIRED'])('refuses a %s one', async (status) => {
      await expect(revoke({ status }, 'admin-1', 'long enough')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  it('refuses a fixed scholarship above the fee it applies to', async () => {
    const { prisma } = buildPrisma({
      planComponents: [
        { code: 'TUITION', name: 'Tuition', amount: '800.00' },
        { code: 'EXAM', name: 'Exam', amount: '200.00' },
      ],
    });
    const service = new ScholarshipsService(prisma);
    const fixed = { ...baseGrant, type: ScholarshipType.FIXED };

    await expect(service.create({ ...fixed, value: 1001 })).rejects.toThrow(
      'cannot exceed',
    );
    await expect(
      service.create({
        ...fixed,
        value: 201,
        scope: ScholarshipScope.COMPONENT,
        componentCode: 'exam',
      }),
    ).rejects.toThrow('200.00');
    await expect(service.create({ ...fixed, value: 1000 })).resolves.toBeDefined();
  });

  it('activates and applies a scholarship approved by someone else', async () => {
    const { prisma, tx } = buildPrisma();
    await new ScholarshipsService(prisma)
      .approve('sch-1', SEEN, 'admin-2');

    expect(tx.scholarship.updateMany).toHaveBeenCalledWith({
      // Only the version the approver saw (H-07).
      where: {
        id: 'sch-1',
        status: ScholarshipStatus.PENDING,
        updatedAt: new Date(SEEN),
      },
      data: expect.objectContaining({
        status: ScholarshipStatus.ACTIVE,
        approvedById: 'admin-2',
      }) as unknown,
    });
    expect(tx.studentFeeRecord.findFirst).toHaveBeenCalled();
  });

  it('refuses approval by the person who granted or edited it', async () => {
    const { prisma, tx } = buildPrisma({ ownWork: true });
    await expect(
      new ScholarshipsService(prisma).approve('sch-1', SEEN, 'admin-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.studentFeeRecord.findFirst).not.toHaveBeenCalled();
  });

  it('puts what an admin grants or approves into force at once', async () => {
    const own = buildPrisma({ ownWork: true });
    await new ScholarshipsService(own.prisma).approve('sch-1', SEEN, 'boss-1');
    expect(own.tx.studentFeeRecord.findFirst).toHaveBeenCalled();

    const { prisma, tx } = buildPrisma();
    await new ScholarshipsService(prisma).create(baseGrant, 'boss-1');
    expect(tx.scholarship.update.mock.calls[0][0].data).toMatchObject({
      status: ScholarshipStatus.ACTIVE,
      approvedById: 'boss-1',
    });
    expect(tx.studentFeeRecord.findFirst).toHaveBeenCalled();
  });

  it('decides a scholarship only once', async () => {
    const { prisma } = buildPrisma({ claimCount: 0 });
    const service = new ScholarshipsService(prisma);
    await expect(service.approve('sch-1', SEEN, 'admin-2')).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.reject('sch-1', 'admin-2')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses to edit an approved scholarship', async () => {
    const { prisma } = buildPrisma({ claimCount: 0 });
    await expect(
      new ScholarshipsService(prisma).update('sch-1', { value: 90 }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
