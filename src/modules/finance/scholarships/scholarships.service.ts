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
  ScholarshipType,
  ScholarshipScope,
  ScholarshipStatus,
  FeePlanStatus,
  FeeRecordStatus,
} from '../../../generated/prisma/enums';
import { GrantScholarshipDto } from './dto/grant-scholarship.dto';
import { UpdateScholarshipDto } from './dto/update-scholarship.dto';
import { QueryScholarshipsDto } from './dto/query-scholarships.dto';
import { isAdmin } from '../common/actor.util';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord } from '../common/fee-record-lock.util';
import { amountToPaisa, paisaToAmount } from '../common/money.util';
import { changeNet, paidFeePaisa } from '../common/balance.util';
import { syncChallans } from '../common/challan-sync.util';
import {
  computeDiscount,
  type FeeComponentInput,
} from '../common/scholarship.util';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class ScholarshipsService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /finance/scholarships
  async create(dto: GrantScholarshipDto, actorId?: string) {
    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, batchId: true },
    });
    if (!student) throw new NotFoundException('Student not found');

    this.validateValue(dto.type, dto.value);
    const scope = dto.scope ?? ScholarshipScope.ALL_COMPONENTS;
    this.validateScope(scope, dto.componentCode);
    await this.assertFixedWithinFee(this.prisma, student.batchId, {
      type: dto.type,
      value: dto.value,
      scope,
      componentCode: dto.componentCode,
    });
    await this.assertSemesters(this.prisma, [
      dto.effectiveFromSemesterId,
      dto.effectiveUntilSemesterId,
    ]);

    return this.prisma.$transaction(
      async (tx) => {
        const scholarship = await tx.scholarship.create({
          data: {
            studentId: dto.studentId,
            title: dto.title?.trim() || this.deriveTitle(dto.type, dto.value),
            type: dto.type,
            value: dto.value,
            scope,
            componentCode:
              scope === ScholarshipScope.COMPONENT
                ? dto.componentCode?.trim()
                : null,
            recurring: dto.recurring ?? true,
            effectiveFromSemesterId: dto.effectiveFromSemesterId ?? null,
            effectiveUntilSemesterId: dto.effectiveUntilSemesterId ?? null,
            // A finance officer's grant waits for a second person's approval.
            status: ScholarshipStatus.PENDING,
            reason: dto.reason?.trim(),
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
              ...this.terms(scholarship),
              studentId: scholarship.studentId,
            },
          }),
        });

        if (await isAdmin(tx, actorId)) {
          await tx.scholarship.update({
            where: { id: scholarship.id },
            data: {
              status: ScholarshipStatus.ACTIVE,
              approvedById: actorId,
              approvedAt: new Date(),
            },
          });
          return this.putInForce(tx, scholarship.id, actorId);
        }
        return scholarship;
      },
      { timeout: 30_000 },
    );
  }

  // GET /finance/scholarships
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
    ], { timeout: 20_000 });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  // GET /finance/scholarships/:id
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

  // PATCH /finance/scholarships/:id
  async update(id: string, dto: UpdateScholarshipDto, actorId?: string) {
    const existing = await this.prisma.scholarship.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        type: true,
        value: true,
        scope: true,
        componentCode: true,
        recurring: true,
        effectiveFromSemesterId: true,
        effectiveUntilSemesterId: true,
        reason: true,
        student: { select: { batchId: true } },
      },
    });
    if (!existing) throw new NotFoundException('Scholarship not found');

    const componentCode =
      dto.componentCode === undefined
        ? existing.componentCode
        : dto.componentCode;
    if (dto.scope !== undefined || dto.componentCode !== undefined) {
      this.validateScope(
        dto.scope ?? existing.scope,
        componentCode,
      );
    }
    const type = dto.type ?? existing.type;
    const value = dto.value ?? Number(existing.value);
    this.validateValue(type, value);
    await this.assertFixedWithinFee(this.prisma, existing.student.batchId, {
      type,
      value,
      scope: dto.scope ?? existing.scope,
      componentCode,
    });
    await this.assertSemesters(this.prisma, [
      dto.effectiveFromSemesterId ?? undefined,
      dto.effectiveUntilSemesterId ?? undefined,
    ]);

    return this.prisma.$transaction(async (tx) => {
      // An approved concession is fixed: change it by revoking and granting
      // again, otherwise an edit would skip the approval.
      const claimed = await tx.scholarship.updateMany({
        where: { id, status: ScholarshipStatus.PENDING },
        data: {
          ...(dto.title !== undefined && { title: dto.title.trim() }),
          ...(dto.type !== undefined && { type: dto.type }),
          ...(dto.value !== undefined && { value: dto.value }),
          ...(dto.scope !== undefined && { scope: dto.scope }),
          ...(dto.componentCode !== undefined && {
            componentCode: dto.componentCode?.trim() ?? null,
          }),
          ...(dto.recurring !== undefined && { recurring: dto.recurring }),
          ...(dto.effectiveFromSemesterId !== undefined && {
            effectiveFromSemesterId: dto.effectiveFromSemesterId ?? null,
          }),
          ...(dto.effectiveUntilSemesterId !== undefined && {
            effectiveUntilSemesterId: dto.effectiveUntilSemesterId ?? null,
          }),
          ...(dto.reason !== undefined && { reason: dto.reason?.trim() ?? null }),
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(
          'Only a scholarship waiting for approval can be edited; revoke it and grant a new one',
        );
      }
      const scholarship = await tx.scholarship.findUniqueOrThrow({
        where: { id },
      });

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: scholarship.id,
          action: 'update',
          actorId,
          amount: scholarship.value?.toString(),
          beforeJson: this.terms(existing),
          afterJson: this.terms(scholarship),
        }),
      });

      return scholarship;
    });
  }

  // GET /finance/scholarships/current-fee
  /**
   * The fee the student is currently carrying — shown in the grant dialog so
   * finance can see the "previous fee" before setting the new payable amount.
   */
  async currentFee(studentId: string) {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');

    const record = await this.prisma.studentFeeRecord.findFirst({
      where: {
        studentId,
        status: {
          in: [
            FeeRecordStatus.PENDING,
            FeeRecordStatus.PARTIAL,
            FeeRecordStatus.OVERDUE,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        totalAmount: true,
        discountAmount: true,
        paidAmount: true,
        netAmount: true,
        installmentCount: true,
        status: true,
        batchFeePlan: { select: { name: true } },
        studentAcademicRecord: {
          select: { semester: { select: { number: true } } },
        },
      },
    });

    if (!record) return null;

    return {
      recordId: record.id,
      planName: record.batchFeePlan?.name ?? null,
      semesterNumber: record.studentAcademicRecord?.semester?.number ?? null,
      totalAmount: record.totalAmount.toString(),
      discountAmount: record.discountAmount.toString(),
      paidAmount: record.paidAmount.toString(),
      currentPayable: record.netAmount.toString(),
      installmentCount: record.installmentCount,
      status: record.status,
    };
  }

  // POST /finance/scholarships/:id/approve
  /**
   * Activate a pending scholarship and re-price the student's open fee. The
   * audit log knows everyone who granted or edited it; none of them may
   * approve it, unless they are an admin. `expectedUpdatedAt` is the version the approver was looking at:
   * terms edited in the meantime are never approved unseen.
   */
  async approve(id: string, expectedUpdatedAt: string, actorId?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.decide(
          tx,
          id,
          {
            status: ScholarshipStatus.ACTIVE,
            approvedById: actorId ?? null,
            approvedAt: new Date(),
          },
          new Date(expectedUpdatedAt),
        );

        const ownWork = actorId
          ? await tx.auditLog.findFirst({
              where: {
                entity: 'Scholarship',
                entityId: id,
                action: { in: ['grant', 'update'] },
                actorId,
              },
              select: { id: true },
            })
          : null;
        if ((!actorId || ownWork) && !(await isAdmin(tx, actorId))) {
          throw new ForbiddenException(
            'You granted or edited this scholarship, so another person must approve it',
          );
        }

        return this.putInForce(tx, id, actorId);
      },
      { timeout: 30_000 },
    );
  }

  // POST /finance/scholarships/:id/reject
  async reject(id: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.decide(tx, id, { status: ScholarshipStatus.REJECTED });
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: id,
          action: 'reject',
          actorId,
        }),
      });
      return tx.scholarship.findUniqueOrThrow({ where: { id } });
    });
  }

  // POST /finance/scholarships/:id/revoke
  /**
   * Take a scholarship back. One that nobody approved yet is withdrawn at once.
   * Ending an active one raises the student's fee, so a finance officer only
   * asks for it and a second person's revoke carries it out; an admin's takes
   * effect at once. The open fee is then priced again without the discount.
   */
  async revoke(id: string, actorId?: string, reason?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "scholarships" WHERE "id" = ${id}::uuid FOR UPDATE`;
        const existing = await tx.scholarship.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('Scholarship not found');
        if (
          existing.status !== ScholarshipStatus.ACTIVE &&
          existing.status !== ScholarshipStatus.PENDING
        ) {
          throw new ConflictException(
            `This scholarship is already ${existing.status.toLowerCase()}`,
          );
        }

        const active = existing.status === ScholarshipStatus.ACTIVE;
        const admin = active && (await isAdmin(tx, actorId));
        const confirmed =
          active &&
          existing.revokeRequestedById !== null &&
          Boolean(actorId) &&
          (admin || existing.revokeRequestedById !== actorId);

        if (active && !confirmed) {
          if (existing.revokeRequestedById) {
            throw new ForbiddenException(
              'You asked to revoke this scholarship, so another person must confirm it',
            );
          }
          if (!actorId || !reason || reason.trim().length < 5) {
            throw new BadRequestException(
              'Give the reason for revoking this scholarship',
            );
          }
        }
        if (active && !confirmed && !admin) {
          const requested = await tx.scholarship.update({
            where: { id },
            data: {
              revokeRequestedById: actorId,
              revokeRequestedAt: new Date(),
              revokeReason: reason?.trim(),
            },
          });
          await tx.auditLog.create({
            data: auditEntry({
              entity: 'Scholarship',
              entityId: id,
              action: 'request_revoke',
              actorId,
              amount: existing.value.toString(),
              beforeJson: this.terms(existing),
              remarks: reason?.trim(),
            }),
          });
          return { ...requested, awaitingConfirmation: true, appliedTo: null };
        }

        const revoked = await tx.scholarship.update({
          where: { id },
          data: {
            status: ScholarshipStatus.REVOKED,
            ...(reason?.trim() &&
              !existing.revokeReason && { revokeReason: reason.trim() }),
          },
        });
        await tx.auditLog.create({
          data: auditEntry({
            entity: 'Scholarship',
            entityId: id,
            action: 'revoke',
            actorId,
            amount: existing.value.toString(),
            beforeJson: { ...this.terms(existing), status: existing.status },
            afterJson: { status: ScholarshipStatus.REVOKED },
            remarks: existing.revokeReason ?? reason?.trim() ?? null,
          }),
        });
        const appliedTo = active
          ? await this.applyToCurrentRecord(tx, existing.studentId, actorId)
          : null;
        return { ...revoked, awaitingConfirmation: false, appliedTo };
      },
      { timeout: 30_000 },
    );
  }

  // POST /finance/scholarships/:id/keep
  /** Turn down a request to revoke; the scholarship stays as it was. */
  async keep(id: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.scholarship.updateMany({
        where: {
          id,
          status: ScholarshipStatus.ACTIVE,
          revokeRequestedById: { not: null },
        },
        data: {
          revokeRequestedById: null,
          revokeRequestedAt: null,
          revokeReason: null,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('No revocation is waiting for this scholarship');
      }
      await tx.auditLog.create({
        data: auditEntry({
          entity: 'Scholarship',
          entityId: id,
          action: 'reject_revoke',
          actorId,
        }),
      });
      return tx.scholarship.findUniqueOrThrow({ where: { id } });
    });
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /** Check, log and apply a scholarship that has just become active. */
  private async putInForce(
    tx: Prisma.TransactionClient,
    id: string,
    actorId?: string,
  ) {
    const scholarship = await tx.scholarship.findUniqueOrThrow({
      where: { id },
      include: { student: { select: { batchId: true } } },
    });
    this.validateValue(scholarship.type, Number(scholarship.value));
    await this.assertFixedWithinFee(tx, scholarship.student.batchId, {
      type: scholarship.type,
      value: Number(scholarship.value),
      scope: scholarship.scope,
      componentCode: scholarship.componentCode,
    });

    await tx.auditLog.create({
      data: auditEntry({
        entity: 'Scholarship',
        entityId: id,
        action: 'approve',
        actorId,
        amount: scholarship.value.toString(),
        afterJson: this.terms(scholarship),
      }),
    });
    const appliedTo = await this.applyToCurrentRecord(
      tx,
      scholarship.studentId,
      actorId,
      scholarship.recurring ? undefined : scholarship.id,
    );
    return { ...scholarship, appliedTo };
  }

  /** The terms of a scholarship as they are kept in the audit log. */
  private terms(s: {
    title: string;
    type: ScholarshipType;
    value: { toString(): string };
    scope: ScholarshipScope;
    componentCode: string | null;
    recurring: boolean;
    effectiveFromSemesterId: string | null;
    effectiveUntilSemesterId: string | null;
  }) {
    return {
      title: s.title,
      type: s.type,
      value: s.value.toString(),
      scope: s.scope,
      componentCode: s.componentCode,
      recurring: s.recurring,
      fromSemesterId: s.effectiveFromSemesterId,
      untilSemesterId: s.effectiveUntilSemesterId,
    };
  }

  /** Move a scholarship out of PENDING exactly once, in the version seen. */
  private async decide(
    tx: TxClient,
    id: string,
    data: Prisma.ScholarshipUncheckedUpdateManyInput,
    expectedUpdatedAt?: Date,
  ) {
    const claimed = await tx.scholarship.updateMany({
      where: {
        id,
        status: ScholarshipStatus.PENDING,
        ...(expectedUpdatedAt && { updatedAt: expectedUpdatedAt }),
      },
      data,
    });
    if (claimed.count === 1) return;
    const existing = await tx.scholarship.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!existing) throw new NotFoundException('Scholarship not found');
    throw new ConflictException(
      existing.status === ScholarshipStatus.PENDING
        ? 'This scholarship was changed after you opened it; check the new terms before approving'
        : `This scholarship is already ${existing.status.toLowerCase()}`,
    );
  }

  /**
   * A fixed concession may not exceed what it discounts: the batch's largest
   * semester fee, or the one component it is scoped to. A batch without an
   * active plan has nothing to compare with yet; approval checks again.
   */
  private async assertFixedWithinFee(
    client: TxClient,
    batchId: string,
    grant: {
      type: ScholarshipType;
      value: number;
      scope: ScholarshipScope;
      componentCode?: string | null;
    },
  ) {
    if (grant.type !== ScholarshipType.FIXED) return;
    const plan = await client.batchFeePlan.findFirst({
      where: { batchId, status: FeePlanStatus.ACTIVE },
      orderBy: { createdAt: 'desc' },
      select: { components: { select: { code: true, name: true, amount: true } } },
    });
    if (!plan) return;

    const key = grant.componentCode?.trim().toLowerCase();
    const limitPaisa = plan.components
      .filter(
        (c) =>
          grant.scope !== ScholarshipScope.COMPONENT ||
          c.code.trim().toLowerCase() === key ||
          c.name.trim().toLowerCase() === key,
      )
      .reduce((sum, c) => sum + amountToPaisa(c.amount), 0);
    if (amountToPaisa(grant.value) > limitPaisa) {
      throw new BadRequestException(
        `A fixed scholarship cannot exceed the fee it applies to (${paisaToAmount(limitPaisa)} PKR)`,
      );
    }
  }

  private validateValue(type: ScholarshipType, value: number) {
    if (type === ScholarshipType.PERCENTAGE && (value < 0 || value > 100)) {
      throw new BadRequestException('A percentage scholarship must be 0–100');
    }
  }

  private validateScope(scope: ScholarshipScope, componentCode?: string | null) {
    if (scope === ScholarshipScope.COMPONENT && !componentCode?.trim()) {
      throw new BadRequestException(
        'A component-scoped scholarship needs a componentCode',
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

  /**
   * Human-readable title for grants created without one (the UI no longer asks
   * for a title — it only sets type + amount).
   */
  private deriveTitle(type: ScholarshipType, value: number): string {
    return type === ScholarshipType.PERCENTAGE
      ? `Scholarship ${value}%`
      : `Scholarship PKR ${Number(value).toLocaleString('en-US')}`;
  }

  /**
   * Re-compute the discount on the student's open fee record (if any) so the
   * scholarship is visible right away instead of only on the next assignment.
   * Already-paid money is never discounted away: the net amount is floored at
   * what has been paid. The rest is spread over everything still open, part-paid
   * installments included, so the plan always adds up to the new fee.
   *
   * `oneTimeId` is a non-recurring grant being approved right now: it is spent
   * on this fee record. Without an open fee it waits for the next assignment.
   */
  private async applyToCurrentRecord(
    tx: TxClient,
    studentId: string,
    actorId?: string,
    oneTimeId?: string,
  ) {
    const open = await tx.studentFeeRecord.findFirst({
      where: {
        studentId,
        OR: [
          {
            status: {
              in: [
                FeeRecordStatus.PENDING,
                FeeRecordStatus.PARTIAL,
                FeeRecordStatus.OVERDUE,
              ],
            },
          },
          // Settled by a discount alone: revoking it brings the debt back.
          { status: FeeRecordStatus.PAID, paidAmount: 0 },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!open) return null;

    // Read the balance only after the lock, so a payment settling at the same
    // time is not overwritten.
    await lockFeeRecord(tx, open.id);
    const record = await tx.studentFeeRecord.findUniqueOrThrow({
      where: { id: open.id },
      include: {
        installments: { orderBy: { sequence: 'asc' } },
        studentAcademicRecord: {
          select: { semester: { select: { number: true } } },
        },
      },
    });

    const semesterNumber = record.studentAcademicRecord?.semester?.number;
    const scholarships = await tx.scholarship.findMany({
      where: {
        studentId,
        status: ScholarshipStatus.ACTIVE,
        OR: [
          { recurring: true },
          { appliedRecordId: open.id },
          ...(oneTimeId ? [{ id: oneTimeId }] : []),
        ],
      },
      select: {
        id: true,
        title: true,
        type: true,
        value: true,
        scope: true,
        componentCode: true,
        effectiveFromSemester: { select: { number: true } },
        effectiveUntilSemester: { select: { number: true } },
      },
    });

    const applicable = scholarships.filter((s) => {
      const from = s.effectiveFromSemester?.number ?? -Infinity;
      const until = s.effectiveUntilSemester?.number ?? Infinity;
      if (semesterNumber === undefined) return true;
      return semesterNumber >= from && semesterNumber <= until;
    });

    const totalPaisa = amountToPaisa(record.totalAmount);
    const components = (record.componentsSnapshot ??
      null) as FeeComponentInput[] | null;

    const { netPaisa, applied } = computeDiscount(
      totalPaisa,
      components,
      applicable.map((s) => ({
        id: s.id,
        title: s.title,
        type: s.type,
        value: s.value,
        scope: s.scope,
        componentCode: s.componentCode,
      })),
    );

    const newNetPaisa = Math.max(netPaisa, paidFeePaisa(record));
    const newDiscountPaisa = Math.max(0, totalPaisa - newNetPaisa);

    if (oneTimeId && applied.some((a) => a.scholarshipId === oneTimeId)) {
      await tx.scholarship.update({
        where: { id: oneTimeId },
        data: { appliedRecordId: record.id },
      });
    }

    const saved = await changeNet(tx, record.id, newNetPaisa, {
      discountAmount: paisaToAmount(newDiscountPaisa),
      scholarshipSnapshot: applied as unknown as Prisma.InputJsonValue,
    });
    await syncChallans(tx, record.id, actorId);
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'StudentFeeRecord',
        entityId: record.id,
        action: 'reprice',
        actorId,
        amount: paisaToAmount(newNetPaisa),
        beforeJson: {
          netAmount: record.netAmount.toString(),
          discountAmount: record.discountAmount.toString(),
          status: record.status,
        },
        afterJson: {
          netAmount: paisaToAmount(newNetPaisa),
          discountAmount: paisaToAmount(newDiscountPaisa),
          status: saved.status,
        },
      }),
    });

    return {
      recordId: record.id,
      semesterNumber: semesterNumber ?? null,
      previousNet: record.netAmount.toString(),
      netAmount: paisaToAmount(newNetPaisa),
      discountAmount: paisaToAmount(newDiscountPaisa),
      status: saved.status,
    };
  }
}
