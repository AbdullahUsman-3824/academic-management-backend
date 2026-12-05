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
} from '../../../generated/prisma/enums';
import { QueryFeeRecordsDto } from './dto/query-fee-records.dto';
import { AssignFeeDto } from './dto/assign-fee.dto';
import {
  amountToPaisa,
  paisaToAmount,
  splitInstallments,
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
    ]);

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
}
