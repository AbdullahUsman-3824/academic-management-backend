import {
  BadRequestException,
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

function buildPrisma(opts: { student?: unknown; semesters?: unknown[] } = {}) {
  const tx = {
    scholarship: {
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
            }
          : null,
      ),
    },
    studentFeeRecord: {
      findFirst: jest.fn(() => null),
    },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    student: {
      findUnique: jest.fn(() =>
        'student' in opts ? opts.student : { id: 'stu-1' },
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
  it('grants an active recurring scholarship and audits it', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new ScholarshipsService(prisma);

    await service.create(baseGrant, 'admin-1');

    const data = tx.scholarship.create.mock.calls[0][0].data;
    expect(data.status).toBe(ScholarshipStatus.ACTIVE);
    expect(data.recurring).toBe(true);
    expect(data.approvedById).toBe('admin-1');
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
});
