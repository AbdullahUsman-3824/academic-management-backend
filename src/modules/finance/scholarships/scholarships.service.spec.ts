import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { ScholarshipsService } from './scholarships.service';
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
  } = {},
) {
  const batchFeePlan = {
    findFirst: jest.fn(() =>
      opts.planComponents ? { components: opts.planComponents } : null,
    ),
  };
  const tx = {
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
            }
          : null,
      ),
    },
    studentFeeRecord: {
      findFirst: jest.fn(() => null),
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

  it('revokes a scholarship', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new ScholarshipsService(prisma);

    await service.revoke('sch-1', 'admin-1');

    expect(tx.scholarship.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: ScholarshipStatus.REVOKED },
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalled();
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
    await new ScholarshipsService(prisma).approve('sch-1', 'admin-2');

    expect(tx.scholarship.updateMany).toHaveBeenCalledWith({
      where: { id: 'sch-1', status: ScholarshipStatus.PENDING },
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
      new ScholarshipsService(prisma).approve('sch-1', 'admin-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.studentFeeRecord.findFirst).not.toHaveBeenCalled();
  });

  it('decides a scholarship only once', async () => {
    const { prisma } = buildPrisma({ claimCount: 0 });
    const service = new ScholarshipsService(prisma);
    await expect(service.approve('sch-1', 'admin-2')).rejects.toBeInstanceOf(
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
