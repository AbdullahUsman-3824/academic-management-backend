import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  FeeComponentType,
  FeePlanStatus,
} from '../../../generated/prisma/enums';
import { UpsertFeeStructureDto } from './dto/create-fee-plan.dto';
import { auditEntry } from '../common/audit.util';
import { paisaToAmount } from '../common/money.util';
import {
  normalizeComponents,
  recurringPaisa,
  componentsTotalPaisa,
  challanRows,
  type FeeComponent,
} from '../common/structure.util';

const STRUCTURE_INCLUDE = {
  batch: { select: { id: true, name: true } },
  components: { orderBy: { displayOrder: 'asc' as const } },
  _count: { select: { feeRecords: true } },
} satisfies Prisma.BatchFeePlanInclude;

type PlanRow = Prisma.BatchFeePlanGetPayload<{
  include: typeof STRUCTURE_INCLUDE;
}>;

const CODE_MAX = 50;

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, CODE_MAX);
}

@Injectable()
export class FeePlansService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/fee-plans
  async listStructures() {
    const plans = await this.prisma.batchFeePlan.findMany({
      include: STRUCTURE_INCLUDE,
      orderBy: [{ batch: { name: 'asc' } }, { version: 'desc' }],
    });
    const seen = new Set<string>();
    return plans
      .filter((p) => {
        if (seen.has(p.batchId)) return false;
        seen.add(p.batchId);
        return true;
      })
      .map((p) => this.shape(p));
  }

  // GET /finance/fee-plans/batch/:batchId
  /** The batch's structure (or null when nothing is configured yet). */
  async getByBatch(batchId: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true, programDuration: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const plan = await this.loadStructure(batchId);
    return { batch, structure: plan ? this.shape(plan) : null };
  }

  // PUT /finance/fee-plans/batch/:batchId
  async upsert(batchId: string, dto: UpsertFeeStructureDto, actorId?: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const rows = this.prepareComponents(dto);
    const status = dto.status ?? FeePlanStatus.ACTIVE;

    const fields = {
      name: dto.name?.trim() || `${batch.name} fee structure`,
      graceDays: dto.graceDays ?? 0,
      dailyFineAmount: dto.dailyFineAmount ?? 0,
      fineCap: dto.fineCap ?? null,
      installmentCount: dto.installmentCount ?? 1,
      status,
    };

    return this.prisma.$transaction(
      async (tx) => {
        const latest = await tx.batchFeePlan.findFirst({
          where: { batchId },
          orderBy: { version: 'desc' },
          include: { _count: { select: { feeRecords: true } } },
        });

        let plan: PlanRow;
        let action: string;

        if (!latest) {
          plan = await tx.batchFeePlan.create({
            data: {
              batchId,
              version: 1,
              ...fields,
              components: { create: rows },
            },
            include: STRUCTURE_INCLUDE,
          });
          action = 'create_structure';
        } else if (latest._count.feeRecords === 0) {
          // Nothing has been assigned from this plan yet — edit in place.
          plan = await tx.batchFeePlan.update({
            where: { id: latest.id },
            data: {
              ...fields,
              status,
              components: {
                deleteMany: {},
                create: rows,
              },
            },
            include: STRUCTURE_INCLUDE,
          });
          action = 'update_structure';
        } else {
          // The plan is already in use: archive it and publish a new version so
          // historical fee records keep pointing at what they were assigned.
          await tx.batchFeePlan.update({
            where: { id: latest.id },
            data: { status: FeePlanStatus.ARCHIVED },
          });
          plan = await tx.batchFeePlan.create({
            data: {
              batchId,
              version: latest.version + 1,
              ...fields,
              components: { create: rows },
            },
            include: STRUCTURE_INCLUDE,
          });
          action = 'new_structure_version';
        }

        await tx.auditLog.create({
          data: auditEntry({
            entity: 'BatchFeePlan',
            entityId: plan.id,
            action,
            actorId,
            afterJson: {
              version: plan.version,
              components: rows.map((r) => ({
                code: r.code,
                type: r.type,
                amount: r.amount,
              })),
            },
            remarks: `Batch ${batch.name}`,
          }),
        });

        return this.shape(plan);
      },
      { timeout: 30_000 },
    );
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /**
   * The batch's current structure: the one active/draft plan, else the newest
   * version (archived plans are historical and never edited).
   */
  private async loadStructure(batchId: string): Promise<PlanRow | null> {
    const current = await this.prisma.batchFeePlan.findFirst({
      where: {
        batchId,
        status: { in: [FeePlanStatus.ACTIVE, FeePlanStatus.DRAFT] },
      },
      orderBy: { version: 'desc' },
      include: STRUCTURE_INCLUDE,
    });
    if (current) return current;

    return this.prisma.batchFeePlan.findFirst({
      where: { batchId },
      orderBy: { version: 'desc' },
      include: STRUCTURE_INCLUDE,
    });
  }

  private shape(plan: PlanRow) {
    const components = plan.components.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      type: c.type,
      amount: c.amount.toString(),
      displayOrder: c.displayOrder,
    }));
    const plain: FeeComponent[] = components.map((c) => ({
      code: c.code,
      name: c.name,
      type: c.type,
      amount: Number(c.amount),
    }));

    return {
      id: plan.id,
      batchId: plan.batchId,
      name: plan.name,
      version: plan.version,
      currency: plan.currency,
      status: plan.status,
      graceDays: plan.graceDays,
      dailyFineAmount: plan.dailyFineAmount.toString(),
      fineCap: plan.fineCap?.toString() ?? null,
      installmentCount: plan.installmentCount,
      components,
      recurringTotal: paisaToAmount(recurringPaisa(plain)),
      firstSemesterTotal: paisaToAmount(componentsTotalPaisa(plain)),
      challanRows: challanRows(plain),
      batch: plan.batch,
      feeRecords: plan._count.feeRecords,
      updatedAt: plan.updatedAt,
    };
  }

  /**
   * Financial + structural validation of the payload: every component needs a
   * name and a positive amount, and codes must be unique inside the plan.
   */
  private prepareComponents(dto: UpsertFeeStructureDto) {
    const components = normalizeComponents(dto.components);
    if (components.length === 0) {
      throw new BadRequestException(
        'Add at least one fee component to the structure.',
      );
    }

    const used = new Set<string>();
    const rows = components.map((c, index) => {
      if (normalizeAmount(c.amount) <= 0) {
        throw new BadRequestException(
          `Component "${c.name}" needs an amount greater than 0.`,
        );
      }
      const base = slugify(c.code || c.name) || `component_${index + 1}`;
      let code = base;
      let suffix = 2;
      while (used.has(code)) {
        code = `${base.slice(0, CODE_MAX - 4)}_${suffix++}`;
      }
      used.add(code);
      return {
        code,
        name: c.name,
        type:
          c.type === FeeComponentType.ONE_TIME
            ? FeeComponentType.ONE_TIME
            : FeeComponentType.RECURRING,
        amount: normalizeAmount(c.amount),
        displayOrder: index + 1,
      };
    });

    return rows;
  }
}

function normalizeAmount(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}
