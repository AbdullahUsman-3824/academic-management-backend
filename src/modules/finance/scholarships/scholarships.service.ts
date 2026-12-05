import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  ScholarshipType,
  ScholarshipScope,
  ScholarshipStatus,
} from '../../../generated/prisma/enums';
import { GrantScholarshipDto } from './dto/grant-scholarship.dto';
import { UpdateScholarshipDto } from './dto/update-scholarship.dto';
import { QueryScholarshipsDto } from './dto/query-scholarships.dto';
import { auditEntry } from '../common/audit.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class ScholarshipsService {
  constructor(private readonly prisma: PrismaService) {}

  private validateValue(type: ScholarshipType, value: number) {
    if (type === ScholarshipType.PERCENTAGE && (value < 0 || value > 100)) {
      throw new BadRequestException('A percentage scholarship must be 0–100');
    }
  }

  private validateScope(scope: ScholarshipScope, componentLabel?: string | null) {
    if (scope === ScholarshipScope.COMPONENT && !componentLabel?.trim()) {
      throw new BadRequestException(
        'A component-scoped scholarship needs a componentLabel',
      );
    }
  }

  private async assertSemesters(
    client: TxClient | PrismaService,
    ids: Array<string | undefined>,
  ) {
    const real = ids.filter((x): x is string => Boolean(x));
    if (real.length === 0) return;
    const found = await client.semester.findMany({
      where: { id: { in: real } },
      select: { id: true },
    });
    if (found.length !== new Set(real).size) {
      throw new BadRequestException('One or more semester IDs are invalid');
    }
  }

  async create(dto: GrantScholarshipDto, actorId?: string) {
    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');

    this.validateValue(dto.type, dto.value);
    const scope = dto.scope ?? ScholarshipScope.ALL_COMPONENTS;
    this.validateScope(scope, dto.componentLabel);
    await this.assertSemesters(this.prisma, [
      dto.effectiveFromSemesterId,
      dto.effectiveUntilSemesterId,
    ]);

    return this.prisma.$transaction(async (tx) => {
      const scholarship = await tx.scholarship.create({
        data: {
          studentId: dto.studentId,
          title: dto.title.trim(),
          type: dto.type,
          value: dto.value,
          scope,
          componentLabel:
            scope === ScholarshipScope.COMPONENT
              ? dto.componentLabel?.trim()
              : null,
          recurring: dto.recurring ?? true,
          effectiveFromSemesterId: dto.effectiveFromSemesterId ?? null,
          effectiveUntilSemesterId: dto.effectiveUntilSemesterId ?? null,
          status: dto.status ?? ScholarshipStatus.ACTIVE,
          reason: dto.reason?.trim(),
          approvedById: actorId ?? null,
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: scholarship.id,
          action: 'grant',
          actorId,
          amount: scholarship.value.toString(),
          afterJson: {
            type: scholarship.type,
            scope: scholarship.scope,
            recurring: scholarship.recurring,
          },
        }),
      });

      return scholarship;
    });
  }

  async findAll(query: QueryScholarshipsDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.ScholarshipWhereInput = {
      ...(query.studentId && { studentId: query.studentId }),
      ...(query.status && { status: query.status }),
      ...(query.recurring !== undefined && { recurring: query.recurring }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.scholarship.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          student: {
            select: { id: true, stdRegNumber: true, firstName: true, lastName: true },
          },
          effectiveFromSemester: { select: { number: true } },
          effectiveUntilSemester: { select: { number: true } },
          approvedBy: { select: { username: true } },
        },
      }),
      this.prisma.scholarship.count({ where }),
    ]);

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async findOne(id: string) {
    const scholarship = await this.prisma.scholarship.findUnique({
      where: { id },
      include: {
        student: {
          select: { id: true, stdRegNumber: true, firstName: true, lastName: true },
        },
        effectiveFromSemester: { select: { number: true } },
        effectiveUntilSemester: { select: { number: true } },
        approvedBy: { select: { username: true } },
      },
    });
    if (!scholarship) throw new NotFoundException('Scholarship not found');
    return scholarship;
  }

  async update(id: string, dto: UpdateScholarshipDto, actorId?: string) {
    const existing = await this.prisma.scholarship.findUnique({
      where: { id },
      select: { id: true, type: true, scope: true },
    });
    if (!existing) throw new NotFoundException('Scholarship not found');

    if (dto.value !== undefined) {
      this.validateValue(dto.type ?? existing.type, dto.value);
    }
    if (dto.scope !== undefined || dto.componentLabel !== undefined) {
      this.validateScope(
        dto.scope ?? existing.scope,
        dto.componentLabel ?? undefined,
      );
    }
    await this.assertSemesters(this.prisma, [
      dto.effectiveFromSemesterId ?? undefined,
      dto.effectiveUntilSemesterId ?? undefined,
    ]);

    return this.prisma.$transaction(async (tx) => {
      const scholarship = await tx.scholarship.update({
        where: { id },
        data: {
          ...(dto.title !== undefined && { title: dto.title.trim() }),
          ...(dto.type !== undefined && { type: dto.type }),
          ...(dto.value !== undefined && { value: dto.value }),
          ...(dto.scope !== undefined && { scope: dto.scope }),
          ...(dto.componentLabel !== undefined && {
            componentLabel: dto.componentLabel?.trim() ?? null,
          }),
          ...(dto.recurring !== undefined && { recurring: dto.recurring }),
          ...(dto.effectiveFromSemesterId !== undefined && {
            effectiveFromSemesterId: dto.effectiveFromSemesterId ?? null,
          }),
          ...(dto.effectiveUntilSemesterId !== undefined && {
            effectiveUntilSemesterId: dto.effectiveUntilSemesterId ?? null,
          }),
          ...(dto.status !== undefined && { status: dto.status }),
          ...(dto.reason !== undefined && { reason: dto.reason?.trim() ?? null }),
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: scholarship.id,
          action: 'update',
          actorId,
          amount: scholarship.value?.toString(),
        }),
      });

      return scholarship;
    });
  }

  async revoke(id: string, actorId?: string) {
    const existing = await this.prisma.scholarship.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Scholarship not found');

    return this.prisma.$transaction(async (tx) => {
      const scholarship = await tx.scholarship.update({
        where: { id },
        data: { status: ScholarshipStatus.REVOKED },
      });
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: scholarship.id,
          action: 'revoke',
          actorId,
        }),
      });
      return scholarship;
    });
  }
}
