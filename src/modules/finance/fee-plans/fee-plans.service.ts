import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import { FeePlanStatus } from '../../../generated/prisma/enums';
import { CreateFeePlanDto } from './dto/create-fee-plan.dto';
import { UpdateFeePlanDto } from './dto/update-fee-plan.dto';
import { CopyFeePlanDto } from './dto/copy-fee-plan.dto';
import { QueryFeePlansDto } from './dto/query-fee-plans.dto';
import { auditEntry } from '../common/audit.util';
import { amountToPaisa, paisaToAmount } from '../common/money.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class FeePlansService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The fee components ARE the challan's DESCRIPTION rows, so they must account
   * for the whole fee — nothing left over and nothing invented at print time.
   */
  private assertComponents(
    totalAmount: number,
    components?: Array<{ name: string; amount: number }> | null,
  ) {
    if (!components?.length) return;

    if (components.some((c) => !c.name?.trim())) {
      throw new BadRequestException(
        'Every challan description row needs a name, or remove the empty row.',
      );
    }

    const rowsPaisa = components.reduce(
      (sum, c) => sum + amountToPaisa(c.amount ?? 0),
      0,
    );
    const totalPaisa = amountToPaisa(totalAmount);
    if (rowsPaisa !== totalPaisa) {
      throw new BadRequestException(
        `Challan description rows add up to PKR ${paisaToAmount(
          rowsPaisa,
        )} but the total fee is PKR ${paisaToAmount(
          totalPaisa,
        )}. Adjust the rows so they match the total.`,
      );
    }
  }

  private async assertStructure(
    client: TxClient | PrismaService,
    batchId: string,
    academicSessionId: string,
    semesterId: string,
  ) {
    const [batch, session, semester] = await Promise.all([
      client.batch.findUnique({ where: { id: batchId }, select: { id: true } }),
      client.academicSession.findUnique({
        where: { id: academicSessionId },
        select: { id: true },
      }),
      client.semester.findUnique({ where: { id: semesterId } }),
    ]);
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found`);
    if (!session)
      throw new NotFoundException(`Academic session ${academicSessionId} not found`);
    if (!semester) throw new NotFoundException(`Semester ${semesterId} not found`);
    if (!semester.isActive)
      throw new BadRequestException(`Semester ${semester.number} is not active`);
  }

  /**
   * Resolve session/semester for a batch when the caller does not specify them.
   * Session: the ACTIVE academic session (latest start wins on overlap).
   * Semester: the batch's current semester from progression.
   */
  private async resolveScope(
    client: TxClient | PrismaService,
    batchId: string,
    academicSessionId?: string,
    semesterId?: string,
  ): Promise<{ academicSessionId: string; semesterId: string }> {
    if (academicSessionId && semesterId) {
      return { academicSessionId, semesterId };
    }

    const session = academicSessionId
      ? await client.academicSession.findUnique({
          where: { id: academicSessionId },
          select: { id: true, name: true },
        })
      : await client.academicSession.findFirst({
          where: { status: 'ACTIVE' },
          orderBy: { startDate: 'desc' },
          select: { id: true, name: true },
        });
    if (!session) {
      throw new BadRequestException(
        'No active academic session found — set one in Academics first',
      );
    }

    const batch = await client.batch.findUnique({
      where: { id: batchId },
      select: {
        id: true,
        name: true,
        currentSemester: { select: { id: true, number: true, isActive: true } },
      },
    });
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found`);

    const semester = semesterId
      ? await client.semester.findUnique({ where: { id: semesterId } })
      : batch.currentSemester;
    if (!semester) {
      throw new BadRequestException(
        `Batch "${batch.name}" has no current semester — run progression for it first`,
      );
    }
    if (!semester.isActive) {
      throw new BadRequestException(
        `Semester ${semester.number} is not active`,
      );
    }

    return { academicSessionId: session.id, semesterId: semester.id };
  }

  async create(dto: CreateFeePlanDto, actorId?: string) {
    const scope = await this.resolveScope(
      this.prisma,
      dto.batchId,
      dto.academicSessionId,
      dto.semesterId,
    );
    await this.assertStructure(
      this.prisma,
      dto.batchId,
      scope.academicSessionId,
      scope.semesterId,
    );

    const clash = await this.prisma.batchFeePlan.findUnique({
      where: {
        batchId_academicSessionId_semesterId: {
          batchId: dto.batchId,
          academicSessionId: scope.academicSessionId,
          semesterId: scope.semesterId,
        },
      },
    });
    if (clash) {
      throw new ConflictException(
        'A fee plan already exists for this batch, session and semester',
      );
    }

    this.assertComponents(dto.totalAmount, dto.components);

    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.batchFeePlan.create({
        data: {
          batchId: dto.batchId,
          academicSessionId: scope.academicSessionId,
          semesterId: scope.semesterId,
          name: dto.name?.trim(),
          totalAmount: dto.totalAmount,
          currency: (dto.currency ?? 'PKR').toUpperCase(),
          installmentCount: dto.installmentCount ?? 1,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          graceDays: dto.graceDays ?? 0,
          dailyFineAmount: dto.dailyFineAmount ?? 0,
          fineCap: dto.fineCap ?? null,
          components: (dto.components ??
            undefined) as unknown as Prisma.InputJsonValue,
          status: dto.status ?? FeePlanStatus.DRAFT,
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'BatchFeePlan',
          entityId: plan.id,
          action: 'create',
          actorId,
          amount: plan.totalAmount.toString(),
          afterJson: { totalAmount: plan.totalAmount, installmentCount: plan.installmentCount },
        }),
      });

      return plan;
    });
  }

  async findAll(query: QueryFeePlansDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.BatchFeePlanWhereInput = {
      ...(query.batchId && { batchId: query.batchId }),
      ...(query.academicSessionId && { academicSessionId: query.academicSessionId }),
      ...(query.semesterId && { semesterId: query.semesterId }),
      ...(query.status && { status: query.status }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.batchFeePlan.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          batch: { select: { id: true, name: true } },
          academicSession: { select: { id: true, name: true } },
          semester: { select: { id: true, number: true } },
          _count: { select: { feeRecords: true } },
        },
      }),
      this.prisma.batchFeePlan.count({ where }),
    ], { timeout: 20_000 });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async findOne(id: string) {
    const plan = await this.prisma.batchFeePlan.findUnique({
      where: { id },
      include: {
        batch: { select: { id: true, name: true } },
        academicSession: { select: { id: true, name: true } },
        semester: { select: { id: true, number: true } },
        _count: { select: { feeRecords: true } },
      },
    });
    if (!plan) throw new NotFoundException('Fee plan not found');
    return plan;
  }

  async update(id: string, dto: UpdateFeePlanDto, actorId?: string) {
    const existing = await this.prisma.batchFeePlan.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Fee plan not found');

    this.assertComponents(
      dto.totalAmount ?? Number(existing.totalAmount),
      dto.components ??
        ((existing.components as
          | Array<{ name: string; amount: number }>
          | null) ??
          undefined),
    );

    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.batchFeePlan.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.totalAmount !== undefined && { totalAmount: dto.totalAmount }),
          ...(dto.installmentCount !== undefined && {
            installmentCount: dto.installmentCount,
          }),
          ...(dto.dueDate !== undefined && { dueDate: new Date(dto.dueDate) }),
          ...(dto.graceDays !== undefined && { graceDays: dto.graceDays }),
          ...(dto.dailyFineAmount !== undefined && {
            dailyFineAmount: dto.dailyFineAmount,
          }),
          ...(dto.fineCap !== undefined && { fineCap: dto.fineCap }),
          ...(dto.components !== undefined && {
            components: dto.components as unknown as Prisma.InputJsonValue,
          }),
          ...(dto.status !== undefined && { status: dto.status }),
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'BatchFeePlan',
          entityId: plan.id,
          action: 'update',
          actorId,
          amount: plan.totalAmount.toString(),
          afterJson: { totalAmount: plan.totalAmount, installmentCount: plan.installmentCount },
        }),
      });

      return plan;
    });
  }

  async archive(id: string, actorId?: string) {
    const existing = await this.prisma.batchFeePlan.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Fee plan not found');

    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.batchFeePlan.update({
        where: { id },
        data: { status: FeePlanStatus.ARCHIVED },
      });
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'BatchFeePlan',
          entityId: plan.id,
          action: 'archive',
          actorId,
        }),
      });
      return plan;
    });
  }

  async copy(dto: CopyFeePlanDto, actorId?: string) {
    const source = await this.prisma.batchFeePlan.findUnique({
      where: { id: dto.sourcePlanId },
    });
    if (!source) throw new NotFoundException('Source fee plan not found');

    const scope = await this.resolveScope(
      this.prisma,
      dto.batchId,
      dto.academicSessionId,
      dto.semesterId,
    );

    await this.assertStructure(
      this.prisma,
      dto.batchId,
      scope.academicSessionId,
      scope.semesterId,
    );

    const clash = await this.prisma.batchFeePlan.findUnique({
      where: {
        batchId_academicSessionId_semesterId: {
          batchId: dto.batchId,
          academicSessionId: scope.academicSessionId,
          semesterId: scope.semesterId,
        },
      },
    });
    if (clash) {
      throw new ConflictException(
        'A fee plan already exists for the target batch, session and semester',
      );
    }

    this.assertComponents(
      dto.totalAmount ?? Number(source.totalAmount),
      dto.components ??
        ((source.components as
          | Array<{ name: string; amount: number }>
          | null) ??
          undefined),
    );

    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.batchFeePlan.create({
        data: {
          batchId: dto.batchId,
          academicSessionId: scope.academicSessionId,
          semesterId: scope.semesterId,
          name: dto.name?.trim() ?? source.name,
          totalAmount: dto.totalAmount ?? source.totalAmount,
          currency: source.currency,
          installmentCount: dto.installmentCount ?? source.installmentCount,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : source.dueDate,
          graceDays: source.graceDays,
          dailyFineAmount: source.dailyFineAmount,
          fineCap: source.fineCap,
          components: ((dto.components ?? source.components ??
            undefined) as unknown) as Prisma.InputJsonValue,
          status: FeePlanStatus.DRAFT,
        },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'BatchFeePlan',
          entityId: plan.id,
          action: 'copy',
          actorId,
          amount: plan.totalAmount.toString(),
          afterJson: { copiedFrom: source.id },
          remarks: `Copied from plan ${source.id}`,
        }),
      });

      return plan;
    });
  }
}
