import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  FeePlanStatus,
  FeeRecordStatus,
  InstallmentStatus,
} from '../../../generated/prisma/enums';
import { QueryFeeRecordsDto } from './dto/query-fee-records.dto';
import { AssignFeeDto } from './dto/assign-fee.dto';
import { SplitInstallmentsDto } from './dto/split-installments.dto';
import {
  amountToPaisa,
  paisaToAmount,
  splitInstallments,
  splitInstallmentsWhole,
  addMonths,
} from '../common/money.util';
import { computeDiscount } from '../common/scholarship.util';
import { auditEntry } from '../common/audit.util';

interface PlanComponent {
  name: string;
  amount: number;
}

@Injectable()
export class FeeRecordsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Assign a batch fee plan to students. For each student we snapshot the plan's
   * terms onto an immutable StudentFeeRecord, auto-apply the student's active
   * recurring scholarships, and split the net amount into installments.
   */
  async assignBulk(dto: AssignFeeDto, actorId?: string) {
    const plan = await this.prisma.batchFeePlan.findUnique({
      where: { id: dto.feePlanId },
      include: { semester: { select: { number: true } } },
    });
    if (!plan) throw new NotFoundException('Fee plan not found');
    if (plan.status !== FeePlanStatus.ACTIVE) {
      throw new BadRequestException(
        'Only an ACTIVE fee plan can be assigned to students',
      );
    }

    // Payment due dates live per semester (set by the finance portal), not on
    // the degree-wide plan. Fall back to a legacy plan-level due date; if
    // neither exists the records are created without one and pick it up when
    // finance sets the semester due date.
    const semesterDue = await this.prisma.semesterDueDate.findUnique({
      where: { semesterId: plan.semesterId },
      select: { dueDate: true },
    });
    const baseDue = semesterDue
      ? new Date(semesterDue.dueDate)
      : plan.dueDate
        ? new Date(plan.dueDate)
        : null;

    // Resolve the target academic records for this plan's batch + session + semester.
    const scopeWhere: Prisma.StudentAcademicRecordWhereInput = {
      academicSessionId: plan.academicSessionId,
      semesterId: plan.semesterId,
      section: { batchId: plan.batchId },
      ...(dto.studentAcademicRecordIds?.length
        ? { id: { in: dto.studentAcademicRecordIds } }
        : {}),
    };

    if (!dto.assignAllInBatch && !dto.studentAcademicRecordIds?.length) {
      throw new BadRequestException(
        'Provide studentAcademicRecordIds or set assignAllInBatch',
      );
    }

    const targets = await this.prisma.studentAcademicRecord.findMany({
      where: scopeWhere,
      select: { id: true, studentId: true },
    });
    if (targets.length === 0) {
      throw new BadRequestException(
        'No matching students found for this plan (batch/session/semester)',
      );
    }

    const recordIds = targets.map((t) => t.id);
    const studentIds = [...new Set(targets.map((t) => t.studentId))];

    // Idempotency: skip students who already have a record for this plan.
    const existing = await this.prisma.studentFeeRecord.findMany({
      where: {
        batchFeePlanId: plan.id,
        studentAcademicRecordId: { in: recordIds },
      },
      select: { studentAcademicRecordId: true },
    });
    const alreadyAssigned = new Set(
      existing.map((e) => e.studentAcademicRecordId),
    );

    // Active recurring scholarships for these students, with semester bounds.
    const scholarships = await this.prisma.scholarship.findMany({
      where: {
        studentId: { in: studentIds },
        status: 'ACTIVE',
        recurring: true,
      },
      select: {
        id: true,
        studentId: true,
        title: true,
        type: true,
        value: true,
        scope: true,
        componentLabel: true,
        effectiveFromSemester: { select: { number: true } },
        effectiveUntilSemester: { select: { number: true } },
      },
    });

    const planSemesterNumber = plan.semester.number;
    const scholarshipsByStudent = new Map<string, typeof scholarships>();
    for (const s of scholarships) {
      const from = s.effectiveFromSemester?.number ?? -Infinity;
      const until = s.effectiveUntilSemester?.number ?? Infinity;
      if (planSemesterNumber < from || planSemesterNumber > until) continue;
      const list = scholarshipsByStudent.get(s.studentId) ?? [];
      list.push(s);
      scholarshipsByStudent.set(s.studentId, list);
    }

    const components = (plan.components ?? null) as PlanComponent[] | null;
    const installmentCount = dto.installmentCount ?? plan.installmentCount;
    const totalPaisa = amountToPaisa(plan.totalAmount);

    const created: Array<{
      id: string;
      studentId: string;
      netAmount: string;
      discountAmount: string;
      installments: number;
    }> = [];
    const skipped: Array<{ studentAcademicRecordId: string; reason: string }> =
      [];

    await this.prisma.$transaction(
      async (tx) => {
        for (const target of targets) {
          if (alreadyAssigned.has(target.id)) {
            skipped.push({
              studentAcademicRecordId: target.id,
              reason: 'already_assigned',
            });
            continue;
          }

          const studentScholarships = (
            scholarshipsByStudent.get(target.studentId) ?? []
          ).map((s) => ({
            id: s.id,
            title: s.title,
            type: s.type,
            value: s.value,
            scope: s.scope,
            componentLabel: s.componentLabel,
          }));

          const { discountPaisa, netPaisa, applied } = computeDiscount(
            totalPaisa,
            components,
            studentScholarships,
          );

          const parts = splitInstallments(netPaisa, installmentCount);

          const record = await tx.studentFeeRecord.create({
            data: {
              studentId: target.studentId,
              studentAcademicRecordId: target.id,
              batchFeePlanId: plan.id,
              totalAmount: paisaToAmount(totalPaisa),
              discountAmount: paisaToAmount(discountPaisa),
              fineAmount: '0',
              paidAmount: '0',
              netAmount: paisaToAmount(netPaisa),
              dueDate: baseDue,
              graceDays: plan.graceDays,
              dailyFineAmount: plan.dailyFineAmount,
              fineCap: plan.fineCap,
              installmentCount,
              componentsSnapshot: (components ??
                undefined) as unknown as Prisma.InputJsonValue,
              scholarshipSnapshot: applied as unknown as Prisma.InputJsonValue,
              status: FeeRecordStatus.PENDING,
              installments: {
                create: parts.map((p, i) => ({
                  sequence: i + 1,
                  amount: paisaToAmount(p),
                  dueDate: baseDue ? addMonths(baseDue, i) : null,
                })),
              },
            },
            select: {
              id: true,
              studentId: true,
              netAmount: true,
              discountAmount: true,
              installments: { select: { id: true } },
            },
          });

          await tx.auditLog.create({
            data: auditEntry({
              entity: 'StudentFeeRecord',
              entityId: record.id,
              action: 'assign',
              actorId,
              amount: record.netAmount.toString(),
              afterJson: {
                planId: plan.id,
                discount: record.discountAmount.toString(),
                installments: record.installments.length,
              },
            }),
          });

          created.push({
            id: record.id,
            studentId: record.studentId,
            netAmount: record.netAmount.toString(),
            discountAmount: record.discountAmount.toString(),
            installments: record.installments.length,
          });
        }
      },
      { timeout: 60_000 },
    );

    return {
      planId: plan.id,
      targeted: targets.length,
      created: created.length,
      skipped: skipped.length,
      createdRecords: created,
      skippedRecords: skipped,
    };
  }

  async findAll(query: QueryFeeRecordsDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.StudentFeeRecordWhereInput = {
      ...(query.studentId && { studentId: query.studentId }),
      ...(query.status && { status: query.status }),
      ...(query.semesterId && {
        studentAcademicRecord: { semesterId: query.semesterId },
      }),
      ...(query.batchId && { student: { batchId: query.batchId } }),
    };

    // Inclusive due-date window. Records with no due date are outside any
    // window, so they drop out as soon as one is set.
    const dueFrom = query.dueFrom
      ? new Date(`${query.dueFrom.slice(0, 10)}T00:00:00.000Z`)
      : null;
    const dueTo = query.dueTo
      ? new Date(`${query.dueTo.slice(0, 10)}T23:59:59.999Z`)
      : null;
    if (dueFrom || dueTo) {
      where.dueDate = {
        ...(dueFrom ? { gte: dueFrom } : {}),
        ...(dueTo ? { lte: dueTo } : {}),
      };
    }

    // Student search: name / registration number (matches the student
    // management list semantics).
    const search = query.search?.trim();

    if (search && search.length >= 2) {
      const studentSearch: Prisma.StudentScalarRelationFilter = {
        is: {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { middleName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            { stdRegNumber: { contains: search, mode: 'insensitive' } },
          ],
        },
      };

      where.student = studentSearch;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.studentFeeRecord.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          student: {
            select: {
              id: true,
              stdRegNumber: true,
              firstName: true,
              lastName: true,
            },
          },
          batchFeePlan: {
            select: { id: true, name: true, semesterId: true },
          },
          installments: { orderBy: { sequence: 'asc' } },
        },
      }),
      this.prisma.studentFeeRecord.count({ where }),
    ], { timeout: 20_000 });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async findOne(id: string) {
    const record = await this.prisma.studentFeeRecord.findUnique({
      where: { id },
      include: {
        student: {
          select: {
            id: true,
            stdRegNumber: true,
            firstName: true,
            lastName: true,
          },
        },
        batchFeePlan: {
          select: { id: true, name: true, batchId: true },
        },
        installments: { orderBy: { sequence: 'asc' } },
        vouchers: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!record) throw new NotFoundException('Fee record not found');
    return record;
  }

  async getInstallments(recordId: string) {
    const record = await this.prisma.studentFeeRecord.findUnique({
      where: { id: recordId },
      select: { id: true },
    });
    if (!record) throw new NotFoundException('Fee record not found');

    const installments = await this.prisma.feeInstallment.findMany({
      where: { studentFeeRecordId: recordId },
      orderBy: { sequence: 'asc' },
    });
    return installments;
  }

  /**
   * Split the outstanding fee into 2 or 3 installments.
   *
   * Money already collected is never rewritten: installments that carry a
   * payment keep their amount and only the unpaid tail is re-planned. When
   * nothing is paid yet the finance desk may set the parts by hand, and they
   * must add up to the outstanding amount exactly; otherwise the fee is divided
   * evenly and the last installment absorbs the remainder (100,000 over 3 →
   * 33,000 + 33,000 + 34,000), so the whole fee is always covered.
   */
  async split(
    recordId: string,
    dto: SplitInstallmentsDto,
    actorId?: string,
  ) {
    const record = await this.prisma.studentFeeRecord.findUnique({
      where: { id: recordId },
      include: { installments: { orderBy: { sequence: 'asc' } } },
    });
    if (!record) throw new NotFoundException('Fee record not found');
    if (record.status === FeeRecordStatus.CANCELLED) {
      throw new BadRequestException('This fee record is cancelled');
    }

    const payablePaisa =
      amountToPaisa(record.netAmount) + amountToPaisa(record.fineAmount);
    const paidPaisa = amountToPaisa(record.paidAmount);
    const outstandingPaisa = Math.max(0, payablePaisa - paidPaisa);
    if (outstandingPaisa <= 0) {
      throw new BadRequestException(
        'Nothing is left to split — this fee is already paid.',
      );
    }

    const frozen = record.installments.filter(
      (i) =>
        amountToPaisa(i.paidAmount) > 0 ||
        i.status === InstallmentStatus.PAID,
    );
    const freeSlots = dto.count - frozen.length;
    if (freeSlots <= 0) {
      throw new BadRequestException(
        `${frozen.length} installment(s) of this fee already have payments, so the plan cannot be reduced to ${dto.count} parts.`,
      );
    }

    const frozenRemainingPaisa = frozen.reduce(
      (sum, i) =>
        sum +
        Math.max(
          0,
          amountToPaisa(i.amount) +
            amountToPaisa(i.fineAmount) -
            amountToPaisa(i.paidAmount),
        ),
      0,
    );
    const toAllocatePaisa = Math.max(
      0,
      outstandingPaisa - frozenRemainingPaisa,
    );

    let parts: number[];
    if (dto.amounts?.length) {
      if (frozen.length > 0) {
        throw new BadRequestException(
          'Custom amounts are only possible while no installment has been paid.',
        );
      }
      if (dto.amounts.length !== dto.count) {
        throw new BadRequestException(
          `Provide exactly ${dto.count} amounts, or none to split the fee evenly.`,
        );
      }
      parts = dto.amounts.map((a) => amountToPaisa(a));
      const sum = parts.reduce((a, b) => a + b, 0);
      if (sum !== outstandingPaisa) {
        throw new BadRequestException(
          `The installments must add up to the outstanding fee (PKR ${paisaToAmount(
            outstandingPaisa,
          )}), not PKR ${paisaToAmount(sum)}.`,
        );
      }
    } else {
      parts = [
        ...frozen.map((i) => amountToPaisa(i.amount)),
        ...splitInstallmentsWhole(toAllocatePaisa, freeSlots),
      ];
    }

    return this.prisma.$transaction(
      async (tx) => {
        const kept = record.installments.slice(0, dto.count);
        const dropped = record.installments.slice(dto.count);

        if (dropped.length > 0) {
          const droppedIds = dropped.map((d) => d.id);
          await tx.paymentRecord.updateMany({
            where: { installmentId: { in: droppedIds } },
            data: { installmentId: null },
          });
          await tx.feeVoucher.updateMany({
            where: { installmentId: { in: droppedIds } },
            data: { installmentId: null },
          });
          await tx.feeInstallment.deleteMany({ where: { id: { in: droppedIds } } });
        }

        for (let index = 0; index < dto.count; index++) {
          const amountPaisa = parts[index];
          const amount = paisaToAmount(amountPaisa);
          const dueDate = record.dueDate
            ? addMonths(record.dueDate, index)
            : null;
          const row = kept[index];

          if (row) {
            const rowPaidPaisa = amountToPaisa(row.paidAmount);
            await tx.feeInstallment.update({
              where: { id: row.id },
              data: {
                amount,
                dueDate,
                status:
                  rowPaidPaisa >= amountPaisa
                    ? InstallmentStatus.PAID
                    : rowPaidPaisa > 0
                      ? InstallmentStatus.PARTIAL
                      : InstallmentStatus.PENDING,
              },
            });
          } else {
            await tx.feeInstallment.create({
              data: {
                studentFeeRecordId: record.id,
                sequence: index + 1,
                amount,
                dueDate,
                status: InstallmentStatus.PENDING,
              },
            });
          }
        }

        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: { installmentCount: dto.count },
        });

        await tx.auditLog.create({
          data: auditEntry({
            entity: 'FeeInstallment',
            entityId: record.id,
            action: 'split',
            actorId,
            amount: paisaToAmount(outstandingPaisa),
            afterJson: {
              count: dto.count,
              amounts: parts.map((p) => paisaToAmount(p)),
            },
          }),
        });

        return tx.feeInstallment.findMany({
          where: { studentFeeRecordId: record.id },
          orderBy: { sequence: 'asc' },
        });
      },
      { timeout: 60_000 },
    );
  }
}
