import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  FeeComponentType,
  FeePlanStatus,
} from '../../../generated/prisma/enums';
import { UpsertFeeStructureDto } from './dto/create-fee-plan.dto';
import { isAdmin } from '../common/actor.util';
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
  /**
   * One row per batch: its newest structure. While a draft waits for approval,
   * `current` is the structure still in force.
   */
  async listStructures() {
    const plans = await this.prisma.batchFeePlan.findMany({
      include: STRUCTURE_INCLUDE,
      orderBy: [{ batch: { name: 'asc' } }, { version: 'desc' }],
    });
    const active = new Map(
      plans
        .filter((p) => p.status === FeePlanStatus.ACTIVE)
        .map((p) => [p.batchId, p]),
    );
    const seen = new Set<string>();
    return plans
      .filter((p) => {
        if (seen.has(p.batchId)) return false;
        seen.add(p.batchId);
        return true;
      })
      .map((p) => {
        const current = active.get(p.batchId);
        return {
          ...this.shape(p),
          current: current && current.id !== p.id ? this.shape(current) : null,
        };
      });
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
  /**
   * Save a proposal for the batch's fees. The structure in force stays untouched
   * until another person activates the draft; an admin's own goes in at once.
   */
  async upsert(batchId: string, dto: UpsertFeeStructureDto, actorId?: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const rows = this.prepareComponents(dto);
    const fields = {
      name: dto.name?.trim() || `${batch.name} fee structure`,
      graceDays: dto.graceDays ?? 0,
      dailyFineAmount: dto.dailyFineAmount ?? 0,
      fineCap: dto.fineCap ?? null,
      installmentCount: dto.installmentCount ?? 1,
      status: FeePlanStatus.DRAFT,
      proposedById: actorId ?? null,
    };

    return this.prisma.$transaction(
      async (tx) => {
        await this.lockBatch(tx, batchId);
        const latest = await tx.batchFeePlan.findFirst({
          where: { batchId },
          orderBy: { version: 'desc' },
          include: STRUCTURE_INCLUDE,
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
        } else if (latest.status === FeePlanStatus.DRAFT) {
          plan = await tx.batchFeePlan.update({
            where: { id: latest.id },
            data: {
              ...fields,
              components: {
                deleteMany: {},
                create: rows,
              },
            },
            include: STRUCTURE_INCLUDE,
          });
          action = 'update_structure';
        } else {
          // Never edit a structure that is or was in force: fee records keep
          // pointing at exactly what they were assigned.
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
            beforeJson: latest ? this.terms(latest) : undefined,
            afterJson: this.terms(plan),
            remarks: `Batch ${batch.name}`,
          }),
        });

        if (await isAdmin(tx, actorId)) {
          return this.putInForce(tx, plan, actorId);
        }
        return this.shape(plan);
      },
      { timeout: 30_000 },
    );
  }

  // POST /finance/fee-plans/:id/activate
  /**
   * Put a draft into force, only in the version the approver was looking at.
   * Finance staff cannot approve their own draft; an admin can.
   */
  async activate(id: string, expectedUpdatedAt: string, actorId?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const found = await tx.batchFeePlan.findUnique({
          where: { id },
          select: { batchId: true },
        });
        if (!found) throw new NotFoundException('Fee structure not found');
        await this.lockBatch(tx, found.batchId);

        const draft = await tx.batchFeePlan.findUniqueOrThrow({
          where: { id },
          include: STRUCTURE_INCLUDE,
        });
        if (draft.status !== FeePlanStatus.DRAFT) {
          throw new ConflictException(
            `This fee structure is already ${draft.status.toLowerCase()}`,
          );
        }
        if (draft.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
          throw new ConflictException(
            'This fee structure was changed after you opened it; check the new amounts before approving',
          );
        }
        const admin = await isAdmin(tx, actorId);
        if (!admin && !draft.proposedById) {
          throw new BadRequestException(
            'Save this draft again before it can be approved: it is not known who proposed it',
          );
        }
        if (!admin && (!actorId || draft.proposedById === actorId)) {
          throw new ForbiddenException(
            'You saved this fee structure, so another person must activate it',
          );
        }

        return this.putInForce(tx, draft, actorId);
      },
      { timeout: 30_000 },
    );
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /** Make a draft the batch's active structure and retire the previous one. */
  private async putInForce(
    tx: Prisma.TransactionClient,
    draft: PlanRow,
    actorId?: string,
  ) {
    const previous = await tx.batchFeePlan.findFirst({
      where: { batchId: draft.batchId, status: FeePlanStatus.ACTIVE },
      include: STRUCTURE_INCLUDE,
    });
    await tx.batchFeePlan.updateMany({
      where: { batchId: draft.batchId, status: FeePlanStatus.ACTIVE },
      data: { status: FeePlanStatus.ARCHIVED },
    });
    const plan = await tx.batchFeePlan.update({
      where: { id: draft.id },
      data: {
        status: FeePlanStatus.ACTIVE,
        activatedById: actorId ?? null,
        activatedAt: new Date(),
      },
      include: STRUCTURE_INCLUDE,
    });
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'BatchFeePlan',
        entityId: draft.id,
        action: 'activate_structure',
        actorId,
        beforeJson: previous ? this.terms(previous) : undefined,
        afterJson: this.terms(plan),
        remarks: `Batch ${plan.batch.name}`,
      }),
    });
    return this.shape(plan);
  }

  /** Changes to one batch's structures run one after the other. */
  private async lockBatch(tx: Prisma.TransactionClient, batchId: string) {
    await tx.$executeRaw`SELECT 1 FROM "batches" WHERE "id" = ${batchId}::uuid FOR UPDATE`;
  }

  /** A structure as it is kept in the audit log. */
  private terms(plan: PlanRow) {
    return {
      version: plan.version,
      status: plan.status,
      graceDays: plan.graceDays,
      dailyFineAmount: plan.dailyFineAmount.toString(),
      fineCap: plan.fineCap?.toString() ?? null,
      installmentCount: plan.installmentCount,
      components: plan.components.map((c) => ({
        code: c.code,
        type: c.type,
        amount: c.amount.toString(),
      })),
    };
  }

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
      proposedById: plan.proposedById,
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
