import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  FeePlanStatus,
  FeeRecordStatus,
  InstallmentStatus,
  PaymentStatus,
  VoucherStatus,
} from '../../../generated/prisma/enums';
import { QueryFeeRecordsDto } from './dto/query-fee-records.dto';
import { AssignSessionDto } from './dto/assign-session.dto';
import { SplitInstallmentsDto } from './dto/split-installments.dto';
import {
  amountToPaisa,
  paisaToAmount,
  splitInstallments,
  splitInstallmentsWhole,
} from '../common/money.util';
import { computeDiscount } from '../common/scholarship.util';
import {
  componentsForSemester,
  componentsTotalPaisa,
  resolveComponents,
  snapshotComponents,
  recurringPaisa,
  oneTimePaisa,
  type ComponentRow,
} from '../common/structure.util';
import { auditEntry } from '../common/audit.util';
import { lockFeeRecord } from '../common/fee-record-lock.util';
import {
  deriveInstallmentStatus,
  deriveRecordStatus,
  installmentRemainingPaisa,
  recordRemainingPaisa,
} from '../common/balance.util';
import { syncChallans } from '../common/challan-sync.util';
import { parseDueDate } from '../common/voucher.util';
import { startOfInstitutionDay } from '../../system-settings/institution-config.util';
import { VouchersService } from '../vouchers/vouchers.service';

interface PlanStructure {
  id: string;
  batchId: string;
  name: string;
  status: FeePlanStatus;
  graceDays: number;
  dailyFineAmount: { toString(): string };
  fineCap: { toString(): string } | null;
  installmentCount: number;
  components: ComponentRow[];
}

@Injectable()
export class FeeRecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vouchers: VouchersService,
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /finance/fee-records
  async findAll(query: QueryFeeRecordsDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const academicFilter: Prisma.StudentAcademicRecordWhereInput = {
      ...(query.semesterId && { semesterId: query.semesterId }),
      ...(query.academicSessionId && {
        academicSessionId: query.academicSessionId,
      }),
      ...(query.sectionId && { sectionId: query.sectionId }),
      ...(query.academicYearId && {
        academicSession: { academicYearId: query.academicYearId },
      }),
    };

    const where: Prisma.StudentFeeRecordWhereInput = {
      ...(query.studentId && { studentId: query.studentId }),
      ...(query.status && { status: query.status }),
      ...(Object.keys(academicFilter).length > 0 && {
        studentAcademicRecord: academicFilter,
      }),
    };

    // Student search: name / registration number (matches the student
    // management list semantics). Batch filtering lives on the same relation,
    // so both conditions are combined instead of overwriting each other.
    const search = query.search?.trim();
    const studentWhere: Prisma.StudentWhereInput = {
      ...(query.batchId && { batchId: query.batchId }),
      ...(search &&
        search.length >= 2 && {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { middleName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            { stdRegNumber: { contains: search, mode: 'insensitive' } },
          ],
        }),
    };

    if (Object.keys(studentWhere).length > 0) {
      where.student = { is: studentWhere };
    }

    const [data, total, sums, vouchersIssued, pendingPayments] =
      await this.prisma.$transaction(
        [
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
                  batch: { select: { id: true, name: true } },
                },
              },
              batchFeePlan: {
                select: { id: true, name: true },
              },
              studentAcademicRecord: {
                select: {
                  id: true,
                  section: { select: { id: true, name: true } },
                  semester: { select: { id: true, number: true } },
                  academicSession: {
                    select: {
                      id: true,
                      name: true,
                      academicYear: { select: { id: true, name: true } },
                    },
                  },
                },
              },
              vouchers: {
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true,
                  voucherNo: true,
                  installmentId: true,
                  type: true,
                  amountDue: true,
                  fineAmount: true,
                  totalAmount: true,
                  dueDate: true,
                  status: true,
                },
              },
              installments: { orderBy: { sequence: 'asc' } },
            },
          }),
          this.prisma.studentFeeRecord.count({ where }),
          this.prisma.studentFeeRecord.aggregate({
            where,
            _sum: {
              netAmount: true,
              fineAmount: true,
              paidAmount: true,
            },
          }),
          this.prisma.studentFeeRecord.count({
            where: { ...where, vouchers: { some: {} } },
          }),
          this.prisma.studentFeeRecord.count({
            where: {
              AND: [
                where,
                {
                  status: {
                    in: [
                      FeeRecordStatus.PENDING,
                      FeeRecordStatus.PARTIAL,
                      FeeRecordStatus.OVERDUE,
                    ],
                  },
                },
              ],
            },
          }),
        ],
        { timeout: 20_000 },
      );

    const zero = new Prisma.Decimal(0);
    const payable = (sums._sum.netAmount ?? zero).plus(
      sums._sum.fineAmount ?? zero,
    );
    const outstanding = payable.minus(sums._sum.paidAmount ?? zero);

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
      summary: {
        totalStudents: total,
        vouchersIssued,
        vouchersNotIssued: Math.max(0, total - vouchersIssued),
        pendingPayments,
        totalPayable: payable.toFixed(2),
        outstanding: outstanding.toFixed(2),
      },
    };
  }

  // GET /finance/fee-records/:id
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
        studentAcademicRecord: {
          select: {
            semester: { select: { number: true } },
            academicSession: { select: { name: true } },
          },
        },
        installments: { orderBy: { sequence: 'asc' } },
        vouchers: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!record) throw new NotFoundException('Fee record not found');
    return record;
  }

  // GET /finance/fee-records/assignment-preview
  /**
   * Read-only view of what assigning this session would do, grouped per
   * batch + semester: how many students, what each pays, and how many already
   * have this semester's fee record.
   */
  async previewSession(academicSessionId: string) {
    const { session, records, structures, batchNameById } =
      await this.loadSessionContext(academicSessionId);

    const structureByBatch = new Map(structures.map((s) => [s.batchId, s]));
    const existing = records.length
      ? await this.prisma.studentFeeRecord.findMany({
          where: {
            studentAcademicRecordId: { in: records.map((r) => r.id) },
          },
          select: {
            id: true,
            studentAcademicRecordId: true,
            installmentCount: true,
            netAmount: true,
            fineAmount: true,
            paidAmount: true,
            installments: {
              orderBy: { sequence: 'asc' },
              select: {
                id: true,
                status: true,
                amount: true,
                fineAmount: true,
                paidAmount: true,
              },
            },
          },
        })
      : [];
    const assignedIds = new Set(existing.map((e) => e.studentAcademicRecordId));

    // Same rule the issuance engine uses: only the current (earliest unpaid)
    // installment needs a challan — never the whole schedule at once. Expired
    // challans keep owning their installment; renewing them is a reissue.
    const liveVouchers = existing.length
      ? await this.prisma.feeVoucher.findMany({
          where: {
            studentFeeRecordId: { in: existing.map((e) => e.id) },
            status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
          },
          select: { studentFeeRecordId: true, installmentId: true },
        })
      : [];
    const liveKeysByRecord = new Map<string, Set<string>>();
    for (const voucher of liveVouchers) {
      const key = voucher.installmentId ?? `R:${voucher.studentFeeRecordId}`;
      const keys =
        liveKeysByRecord.get(voucher.studentFeeRecordId) ?? new Set();
      keys.add(key);
      liveKeysByRecord.set(voucher.studentFeeRecordId, keys);
    }

    const recordNeedsChallan = (record: (typeof existing)[number]) => {
      const keys = liveKeysByRecord.get(record.id) ?? new Set<string>();
      const unpaid = record.installments.filter(
        (i) =>
          i.status !== InstallmentStatus.PAID &&
          amountToPaisa(i.amount) +
            amountToPaisa(i.fineAmount) -
            amountToPaisa(i.paidAmount) >
            0,
      );
      if (record.installmentCount > 1 && unpaid.length > 0) {
        return !keys.has(unpaid[0].id);
      }
      const remaining =
        amountToPaisa(record.netAmount) +
        amountToPaisa(record.fineAmount) -
        amountToPaisa(record.paidAmount);
      return remaining > 0 && !keys.has(`R:${record.id}`);
    };

    const recordByAar = new Map(
      existing.map((e) => [e.studentAcademicRecordId, e]),
    );

    type Row = {
      batchId: string;
      batchName: string;
      semesterNumber: number | null;
      students: number;
      assigned: number;
      studentsWithChallans: number;
      studentsMissingChallans: number;
      structureExists: boolean;
      structureStatus: string | null;
      recurring: string;
      oneTime: string;
      feePerStudent: string;
    };
    const rows = new Map<string, Row>();

    for (const record of records) {
      const batchId = record.section?.batchId ?? record.student.batchId;
      const semesterNumber = record.semester?.number ?? null;
      const key = `${batchId}:${semesterNumber ?? 0}`;
      const structure = structureByBatch.get(batchId);
      const row = rows.get(key) ?? {
        batchId,
        batchName: batchNameById.get(batchId) ?? '—',
        semesterNumber,
        students: 0,
        assigned: 0,
        studentsWithChallans: 0,
        studentsMissingChallans: 0,
        structureExists: !!structure,
        structureStatus: structure?.status ?? null,
        recurring: '0.00',
        oneTime: '0.00',
        feePerStudent: '0.00',
      };

      row.students += 1;
      if (structure && assignedIds.has(record.id)) {
        row.assigned += 1;
        const assignedRecord = recordByAar.get(record.id)!;
        if (recordNeedsChallan(assignedRecord)) {
          row.studentsMissingChallans += 1;
        } else {
          row.studentsWithChallans += 1;
        }
      }

      if (structure) {
        const components = resolveComponents(structure.components);
        const recurringP = recurringPaisa(components);
        const oneTimeP = oneTimePaisa(components);
        const isFirst = (semesterNumber ?? 1) === 1;
        row.recurring = paisaToAmount(recurringP);
        row.oneTime = paisaToAmount(isFirst ? oneTimeP : 0);
        row.feePerStudent = paisaToAmount(
          recurringP + (isFirst ? oneTimeP : 0),
        );
      }

      rows.set(key, row);
    }

    const data = [...rows.values()].sort(
      (a, b) =>
        a.batchName.localeCompare(b.batchName) ||
        (a.semesterNumber ?? 0) - (b.semesterNumber ?? 0),
    );

    return {
      session,
      rows: data,
      totals: {
        students: records.length,
        assigned: data.reduce((sum, r) => sum + r.assigned, 0),
        batches: new Set(
          records.map((r) => r.section?.batchId ?? r.student.batchId),
        ).size,
        studentsWithChallans: data.reduce(
          (sum, r) => sum + r.studentsWithChallans,
          0,
        ),
        studentsMissingChallans: data.reduce(
          (sum, r) => sum + r.studentsMissingChallans,
          0,
        ),
        // New assignments plus assigned records whose challans are incomplete.
        studentsToIssue: data.reduce(
          (sum, r) =>
            sum +
            (r.structureExists ? Math.max(0, r.students - r.assigned) : 0) +
            r.studentsMissingChallans,
          0,
        ),
      },
    };
  }

  // POST /finance/fee-records/assign-session
  /**
   * Assign this session's fee to every enrolled student across all batches.
   * Each student's amount comes from their batch's active structure: recurring
   * charges every semester, plus one-time charges on the first semester. Active
   * recurring scholarships are applied, and the net amount is split into the
   * requested installments. Optionally issues the challans right away.
   */
  async assignSession(dto: AssignSessionDto, actorId?: string) {
    const { session, records, structures } = await this.loadSessionContext(
      dto.academicSessionId,
    );
    if (records.length === 0) {
      throw new BadRequestException(
        'No students are enrolled in this session yet',
      );
    }

    const structureByBatch = new Map(structures.map((s) => [s.batchId, s]));
    if (
      ![...structureByBatch.values()].some(
        (s) => s.status === FeePlanStatus.ACTIVE,
      )
    ) {
      throw new BadRequestException(
        'None of these batches has an active fee structure yet — configure it under Fee Structure first',
      );
    }

    const studentIds = [...new Set(records.map((r) => r.studentId))];
    let voucherDueDate: Date | null = null;
    if (dto.generateVouchers) {
      if (!dto.voucherDueDate) {
        throw new BadRequestException(
          'A due date is required to generate challans',
        );
      }
      voucherDueDate = parseDueDate(
        dto.voucherDueDate,
        await startOfInstitutionDay(this.prisma),
      );
    }

    const [scholarships, existing] = await Promise.all([
      this.prisma.scholarship.findMany({
        where: {
          studentId: { in: studentIds },
          status: 'ACTIVE',
          // A one-time grant counts until some fee record has used it.
          OR: [{ recurring: true }, { appliedRecordId: null }],
        },
        select: {
          id: true,
          recurring: true,
          studentId: true,
          title: true,
          type: true,
          value: true,
          scope: true,
          componentCode: true,
          effectiveFromSemester: { select: { number: true } },
          effectiveUntilSemester: { select: { number: true } },
        },
      }),
      this.prisma.studentFeeRecord.findMany({
        where: { studentAcademicRecordId: { in: records.map((r) => r.id) } },
        select: { studentAcademicRecordId: true },
      }),
    ]);

    const assignedIds = new Set(existing.map((e) => e.studentAcademicRecordId));
    const scholarshipsByStudent = new Map<string, typeof scholarships>();
    for (const s of scholarships) {
      const list = scholarshipsByStudent.get(s.studentId) ?? [];
      list.push(s);
      scholarshipsByStudent.set(s.studentId, list);
    }

    const created: Array<{
      id: string;
      studentId: string;
      netAmount: string;
      discountAmount: string;
      installments: number;
    }> = [];
    const skipped: Array<{ studentAcademicRecordId: string; reason: string }> =
      [];

    const assign = this.prisma.$transaction(
      async (tx) => {
        for (const record of records) {
          const batchId = record.section?.batchId ?? record.student.batchId;
          const structure = structureByBatch.get(batchId);
          if (!structure || structure.status !== FeePlanStatus.ACTIVE) {
            skipped.push({
              studentAcademicRecordId: record.id,
              reason: 'no_active_structure',
            });
            continue;
          }
          if (assignedIds.has(record.id)) {
            skipped.push({
              studentAcademicRecordId: record.id,
              reason: 'already_assigned',
            });
            continue;
          }

          const semesterNumber = record.semester?.number ?? 1;
          const allComponents = resolveComponents(structure.components);
          const components = componentsForSemester(
            allComponents,
            semesterNumber,
          );
          const totalPaisa = componentsTotalPaisa(components);
          if (totalPaisa <= 0) {
            skipped.push({
              studentAcademicRecordId: record.id,
              reason: 'zero_fee',
            });
            continue;
          }

          const studentScholarships = (
            scholarshipsByStudent.get(record.studentId) ?? []
          )
            .filter((s) => {
              const fromSem = s.effectiveFromSemester?.number ?? -Infinity;
              const untilSem = s.effectiveUntilSemester?.number ?? Infinity;
              return semesterNumber >= fromSem && semesterNumber <= untilSem;
            })
            .map((s) => ({
              id: s.id,
              title: s.title,
              type: s.type,
              value: s.value,
              scope: s.scope,
              componentCode: s.componentCode,
            }));

          const { discountPaisa, netPaisa, applied } = computeDiscount(
            totalPaisa,
            components,
            studentScholarships,
          );

          const installmentCount = Math.min(
            3,
            Math.max(1, dto.installmentCount ?? structure.installmentCount),
          );
          const parts = splitInstallments(netPaisa, installmentCount);

          const feeRecord = await tx.studentFeeRecord.create({
            data: {
              studentId: record.studentId,
              studentAcademicRecordId: record.id,
              batchFeePlanId: structure.id,
              totalAmount: paisaToAmount(totalPaisa),
              discountAmount: paisaToAmount(discountPaisa),
              fineAmount: '0',
              paidAmount: '0',
              netAmount: paisaToAmount(netPaisa),
              graceDays: structure.graceDays,
              dailyFineAmount: structure.dailyFineAmount.toString(),
              fineCap: structure.fineCap ? structure.fineCap.toString() : null,
              installmentCount,
              componentsSnapshot: snapshotComponents(components),
              scholarshipSnapshot: applied.length
                ? (applied as unknown as Prisma.InputJsonValue)
                : undefined,
              status: deriveRecordStatus(0, netPaisa),
              installments: {
                create: parts.map((p, i) => ({
                  sequence: i + 1,
                  amount: paisaToAmount(p),
                  status: deriveInstallmentStatus(0, p),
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

          const oneTimeIds = (scholarshipsByStudent.get(record.studentId) ?? [])
            .filter(
              (s) =>
                !s.recurring && applied.some((a) => a.scholarshipId === s.id),
            )
            .map((s) => s.id);
          if (oneTimeIds.length > 0) {
            const used = await tx.scholarship.updateMany({
              where: {
                id: { in: oneTimeIds },
                status: 'ACTIVE',
                appliedRecordId: null,
              },
              data: { appliedRecordId: feeRecord.id },
            });
            if (used.count !== oneTimeIds.length) {
              throw new ConflictException(
                'A scholarship changed while the fees were being assigned; try again',
              );
            }
          }

          await tx.auditLog.create({
            data: auditEntry({
              entity: 'StudentFeeRecord',
              entityId: feeRecord.id,
              action: 'assign_session',
              actorId,
              amount: feeRecord.netAmount.toString(),
              afterJson: {
                sessionId: session.id,
                planId: structure.id,
                semesterNumber,
                discount: feeRecord.discountAmount.toString(),
                installments: feeRecord.installments.length,
              },
            }),
          });

          created.push({
            id: feeRecord.id,
            studentId: feeRecord.studentId,
            netAmount: feeRecord.netAmount.toString(),
            discountAmount: feeRecord.discountAmount.toString(),
            installments: feeRecord.installments.length,
          });
        }
      },
      { timeout: 60_000 },
    );
    try {
      await assign;
    } catch (e) {
      // Someone else assigned the same students a moment earlier.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          'These fees are being assigned by another request; refresh to see the result',
        );
      }
      throw e;
    }

    let vouchersIssued = 0;
    let voucherError: string | null = null;
    if (dto.generateVouchers) {
      try {
        // Vouchers are generated for EVERY fee record of the session, not only
        // the ones created just now: a retry fills missing vouchers and skips
        // records that already have a live challan.
        const sessionFeeRecords = await this.prisma.studentFeeRecord.findMany({
          where: {
            studentAcademicRecord: { academicSessionId: session.id },
          },
          select: { id: true },
        });
        const result = await this.vouchers.issueForRecords(
          sessionFeeRecords.map((r) => r.id),
          voucherDueDate!,
          actorId,
        );
        vouchersIssued = result.issued;
      } catch (e) {
        voucherError =
          e instanceof Error ? e.message : 'Could not generate challans';
      }
    }

    return {
      sessionId: session.id,
      sessionName: session.name,
      targeted: records.length,
      created: created.length,
      skipped: skipped.length,
      createdRecords: created,
      skippedRecords: skipped,
      vouchersIssued,
      voucherError,
    };
  }

  // GET /finance/fee-records/students/:studentId/overview
  /**
   * One student's whole fee picture for the finance desk: every fee record,
   * voucher, installment and payment so far, plus a projection of the
   * semesters that have not been assigned yet. The projection comes from the
   * batch's active structure with the student's own recurring scholarships —
   * future fees do not exist as records until Finance generates them.
   */
  async studentOverview(studentId: string) {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: {
        id: true,
        stdRegNumber: true,
        firstName: true,
        middleName: true,
        lastName: true,
        batch: {
          select: { id: true, name: true, programDuration: true },
        },
      },
    });
    if (!student) throw new NotFoundException('Student not found');

    const today = await startOfInstitutionDay(this.prisma);
    const records = await this.prisma.studentFeeRecord.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        totalAmount: true,
        discountAmount: true,
        fineAmount: true,
        paidAmount: true,
        netAmount: true,
        installmentCount: true,
        status: true,
        studentAcademicRecord: {
          select: {
            semester: { select: { number: true } },
            academicSession: {
              select: {
                name: true,
                academicYear: { select: { name: true } },
              },
            },
          },
        },
        installments: {
          orderBy: { sequence: 'asc' },
          select: {
            id: true,
            sequence: true,
            amount: true,
            fineAmount: true,
            paidAmount: true,
            status: true,
          },
        },
        vouchers: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            voucherNo: true,
            status: true,
            dueDate: true,
            totalAmount: true,
            installmentId: true,
          },
        },
      },
    });

    const payments = await this.prisma.paymentRecord.findMany({
      where: { studentFeeRecord: { studentId } },
      orderBy: { paidAt: 'desc' },
      select: {
        id: true,
        amount: true,
        method: true,
        status: true,
        paidAt: true,
        transactionRef: true,
        installment: { select: { sequence: true } },
        voucher: { select: { voucherNo: true } },
      },
    });

    const voucherCounts = {
      total: 0,
      issued: 0,
      paid: 0,
      expired: 0,
      cancelled: 0,
      reissued: 0,
    };
    const installmentCounts = { total: 0, paid: 0, pending: 0 };
    let billedPaisa = 0;
    let paidPaisa = 0;
    let outstandingPaisa = 0;
    let finePaisa = 0;
    let discountPaisa = 0;
    const semesterNumbers: number[] = [];

    const shapedRecords = records.map((r) => {
      const semesterNumber = r.studentAcademicRecord?.semester?.number ?? null;
      if (semesterNumber != null) semesterNumbers.push(semesterNumber);

      const remaining =
        amountToPaisa(r.netAmount) +
        amountToPaisa(r.fineAmount) -
        amountToPaisa(r.paidAmount);
      billedPaisa += amountToPaisa(r.totalAmount);
      discountPaisa += amountToPaisa(r.discountAmount);
      finePaisa += amountToPaisa(r.fineAmount);
      paidPaisa += amountToPaisa(r.paidAmount);
      outstandingPaisa += Math.max(0, remaining);

      const sequenceById = new Map(
        r.installments.map((i) => [i.id, i.sequence] as [string, number]),
      );

      const vouchers = r.vouchers.map((v) => {
        const effective =
          v.status === VoucherStatus.ISSUED &&
          v.dueDate.getTime() < today.getTime()
            ? 'EXPIRED'
            : v.status;
        voucherCounts.total += 1;
        if (effective === 'EXPIRED') voucherCounts.expired += 1;
        else if (effective === 'ISSUED') voucherCounts.issued += 1;
        else if (effective === 'PAID') voucherCounts.paid += 1;
        else if (effective === 'CANCELLED') voucherCounts.cancelled += 1;
        else if (effective === 'REISSUED') voucherCounts.reissued += 1;
        return {
          id: v.id,
          voucherNo: v.voucherNo,
          status: effective,
          totalAmount: v.totalAmount.toString(),
          dueDate: v.dueDate,
          installmentSequence: v.installmentId
            ? (sequenceById.get(v.installmentId) ?? null)
            : null,
        };
      });

      for (const i of r.installments) {
        installmentCounts.total += 1;
        if (i.status === InstallmentStatus.PAID) installmentCounts.paid += 1;
        else installmentCounts.pending += 1;
      }

      return {
        id: r.id,
        semesterNumber,
        sessionName: r.studentAcademicRecord?.academicSession?.name ?? null,
        academicYear:
          r.studentAcademicRecord?.academicSession?.academicYear?.name ?? null,
        totalAmount: r.totalAmount.toString(),
        discountAmount: r.discountAmount.toString(),
        fineAmount: r.fineAmount.toString(),
        paidAmount: r.paidAmount.toString(),
        netAmount: r.netAmount.toString(),
        outstanding: paisaToAmount(Math.max(0, remaining)),
        status: r.status,
        installmentCount: r.installmentCount,
        installments: r.installments.map((i) => ({
          id: i.id,
          sequence: i.sequence,
          amount: i.amount.toString(),
          fineAmount: i.fineAmount.toString(),
          paidAmount: i.paidAmount.toString(),
          status: i.status,
        })),
        vouchers,
      };
    });

    // Projection for the semesters that have no fee record yet.
    const currentSemester = semesterNumbers.length
      ? Math.max(...semesterNumbers)
      : 0;
    const maxSemester = student.batch ? student.batch.programDuration * 2 : 0;
    const assignedSemesters = new Set(semesterNumbers);
    const projected: Array<{
      semesterNumber: number;
      totalAmount: string;
      discountAmount: string;
      netAmount: string;
    }> = [];
    let projectionTotalPaisa = 0;
    let projectionNote: string | null = null;

    if (!student.batch) {
      projectionNote = 'Student has no batch — cannot project future fees.';
    } else if (maxSemester <= currentSemester) {
      projectionNote = 'No future semesters remain in this programme.';
    } else {
      const structure = await this.prisma.batchFeePlan.findFirst({
        where: {
          batchId: student.batch.id,
          status: FeePlanStatus.ACTIVE,
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          components: { orderBy: { displayOrder: 'asc' } },
        },
      });

      if (!structure) {
        projectionNote =
          'No active fee structure for this batch — future fees cannot be projected.';
      } else {
        const scholarships = await this.prisma.scholarship.findMany({
          where: { studentId, status: 'ACTIVE', recurring: true },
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

        const allComponents = resolveComponents(structure.components);
        for (let n = currentSemester + 1; n <= maxSemester; n++) {
          if (assignedSemesters.has(n)) continue;
          const components = componentsForSemester(allComponents, n);
          const totalPaisa = componentsTotalPaisa(components);
          const applicable = scholarships
            .filter((s) => {
              const from = s.effectiveFromSemester?.number ?? -Infinity;
              const until = s.effectiveUntilSemester?.number ?? Infinity;
              return n >= from && n <= until;
            })
            .map((s) => ({
              id: s.id,
              title: s.title,
              type: s.type,
              value: s.value,
              scope: s.scope,
              componentCode: s.componentCode,
            }));
          const { discountPaisa: d, netPaisa } = computeDiscount(
            totalPaisa,
            components,
            applicable,
          );
          projected.push({
            semesterNumber: n,
            totalAmount: paisaToAmount(totalPaisa),
            discountAmount: paisaToAmount(d),
            netAmount: paisaToAmount(netPaisa),
          });
          projectionTotalPaisa += netPaisa;
        }
      }
    }

    return {
      student: {
        id: student.id,
        stdRegNumber: student.stdRegNumber,
        name: [student.firstName, student.lastName].filter(Boolean).join(' '),
        batch: student.batch
          ? {
              id: student.batch.id,
              name: student.batch.name,
              programDuration: student.batch.programDuration,
            }
          : null,
      },
      summary: {
        billed: paisaToAmount(billedPaisa),
        paid: paisaToAmount(paidPaisa),
        outstanding: paisaToAmount(outstandingPaisa),
        discount: paisaToAmount(discountPaisa),
        fine: paisaToAmount(finePaisa),
        vouchers: voucherCounts,
        installments: installmentCounts,
      },
      records: shapedRecords,
      payments: payments.map((p) => ({
        id: p.id,
        amount: p.amount.toString(),
        method: p.method,
        status: p.status,
        paidAt: p.paidAt,
        transactionRef: p.transactionRef,
        installmentSequence: p.installment?.sequence ?? null,
        voucherNo: p.voucher?.voucherNo ?? null,
      })),
      future: {
        available: projectionNote === null,
        note: projectionNote,
        semesters: projected,
        total: paisaToAmount(projectionTotalPaisa),
      },
    };
  }

  // GET /finance/fee-records/:id/installments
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

  // POST /finance/fee-records/:id/installments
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
  async split(recordId: string, dto: SplitInstallmentsDto, actorId?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        // Read under the lock: a payment settling meanwhile would otherwise be
        // re-planned as if it had never happened.
        await lockFeeRecord(tx, recordId);
        const record = await tx.studentFeeRecord.findUnique({
          where: { id: recordId },
          include: { installments: { orderBy: { sequence: 'asc' } } },
        });
        if (!record) throw new NotFoundException('Fee record not found');
        if (record.status === FeeRecordStatus.CANCELLED) {
          throw new BadRequestException('This fee record is cancelled');
        }
        // Re-planning could drop the installment a waiting payment belongs to.
        const waiting = await tx.paymentRecord.findFirst({
          where: {
            studentFeeRecordId: recordId,
            status: PaymentStatus.PENDING,
          },
          select: { id: true },
        });
        if (waiting) {
          throw new BadRequestException(
            'A payment for this fee is waiting for approval; verify or reject it first',
          );
        }

        const outstandingPaisa = recordRemainingPaisa(record);
        if (outstandingPaisa <= 0) {
          throw new BadRequestException(
            'Nothing is left to split — this fee is already paid.',
          );
        }

        // Installments that hold money are kept wherever they are in the plan;
        // only untouched ones may be re-planned or removed.
        const holdsMoney = (i: (typeof record.installments)[number]) =>
          amountToPaisa(i.paidAmount) > 0;
        const frozen = record.installments.filter(holdsMoney);
        const open = record.installments.filter((i) => !holdsMoney(i));
        const freeSlots = dto.count - frozen.length;
        if (freeSlots <= 0) {
          throw new BadRequestException(
            `${frozen.length} installment(s) of this fee already have payments, so the plan cannot be reduced to ${dto.count} parts.`,
          );
        }

        const toAllocatePaisa =
          outstandingPaisa -
          frozen.reduce((sum, i) => sum + installmentRemainingPaisa(i), 0);
        if (toAllocatePaisa <= 0) {
          throw new BadRequestException(
            'Everything still owed belongs to an installment that is partly paid; settle that one first.',
          );
        }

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
          if (sum !== toAllocatePaisa) {
            throw new BadRequestException(
              `The installments must add up to the outstanding fee (PKR ${paisaToAmount(
                toAllocatePaisa,
              )}), not PKR ${paisaToAmount(sum)}.`,
            );
          }
        } else {
          parts = splitInstallmentsWhole(toAllocatePaisa, freeSlots);
        }
        if (parts.some((p) => p <= 0)) {
          throw new BadRequestException(
            'Every installment must be greater than zero.',
          );
        }

        const reused = open.slice(0, freeSlots);
        const dropped = open.slice(freeSlots);
        const droppedIds = dropped.map((d) => d.id);

        // Challans of the old plan are void: those of removed installments,
        // and one for the whole fee, which the parts now replace.
        const obsolete = await tx.feeVoucher.findMany({
          where: {
            studentFeeRecordId: recordId,
            status: { in: [VoucherStatus.ISSUED, VoucherStatus.EXPIRED] },
            OR: [{ installmentId: null }, { installmentId: { in: droppedIds } }],
          },
          select: { id: true, voucherNo: true, status: true },
        });
        for (const v of obsolete) {
          await tx.feeVoucher.update({
            where: { id: v.id },
            data: {
              status: VoucherStatus.CANCELLED,
              waiverFineAmount: null,
              waiverRequestedById: null,
              waiverRequestedAt: null,
              waiverReason: null,
            },
          });
          await tx.auditLog.create({
            data: auditEntry({
              entity: 'FeeVoucher',
              entityId: v.id,
              action: 'cancel',
              actorId,
              beforeJson: { voucherNo: v.voucherNo, status: v.status },
              afterJson: { status: VoucherStatus.CANCELLED },
              remarks: 'Replaced by a new installment plan',
            }),
          });
        }

        if (droppedIds.length > 0) {
          // Only rejected or reversed payments can still point here.
          await tx.paymentRecord.updateMany({
            where: { installmentId: { in: droppedIds } },
            data: { installmentId: null },
          });
          await tx.feeVoucher.updateMany({
            where: { installmentId: { in: droppedIds } },
            data: { installmentId: null },
          });
          await tx.feeInstallment.deleteMany({
            where: { id: { in: droppedIds } },
          });
        }

        // Each part covers fee and fine together. The fine goes to the earliest
        // parts, so fee and fine still add up to the record separately.
        let finePaisa = Math.min(
          toAllocatePaisa,
          Math.max(
            0,
            amountToPaisa(record.fineAmount) -
              frozen.reduce((sum, i) => sum + amountToPaisa(i.fineAmount), 0),
          ),
        );
        const shares = parts.map((part) => {
          const fine = Math.min(part, finePaisa);
          finePaisa -= fine;
          return {
            amount: paisaToAmount(part - fine),
            fineAmount: paisaToAmount(fine),
            status: InstallmentStatus.PENDING,
          };
        });

        // Renumber from 1 without gaps; ascending order never collides.
        const kept = [...frozen, ...reused].sort(
          (a, b) => a.sequence - b.sequence,
        );
        for (const [index, row] of kept.entries()) {
          const share = holdsMoney(row) ? undefined : shares[reused.indexOf(row)];
          await tx.feeInstallment.update({
            where: { id: row.id },
            data: { sequence: index + 1, ...share },
          });
        }
        for (const [index, share] of shares.slice(reused.length).entries()) {
          await tx.feeInstallment.create({
            data: {
              studentFeeRecordId: record.id,
              sequence: kept.length + index + 1,
              ...share,
            },
          });
        }

        await tx.studentFeeRecord.update({
          where: { id: record.id },
          data: { installmentCount: dto.count },
        });

        // The plan must describe exactly the debt it replaces.
        const planned = await tx.feeInstallment.findMany({
          where: { studentFeeRecordId: record.id },
          orderBy: { sequence: 'asc' },
        });
        const plannedPaisa = planned.reduce(
          (sum, i) => sum + installmentRemainingPaisa(i),
          0,
        );
        if (plannedPaisa !== outstandingPaisa) {
          throw new ConflictException(
            'The installments would not add up to the amount owed; nothing was changed',
          );
        }
        await syncChallans(tx, record.id, actorId);

        await tx.auditLog.create({
          data: auditEntry({
            entity: 'FeeInstallment',
            entityId: record.id,
            action: 'split',
            actorId,
            amount: paisaToAmount(outstandingPaisa),
            beforeJson: this.planSummary(record.installments),
            afterJson: this.planSummary(planned),
          }),
        });

        return planned;
      },
      { timeout: 60_000 },
    );
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /** An installment plan as it is kept in the audit log. */
  private planSummary(
    installments: Array<{
      sequence: number;
      amount: { toString(): string };
      fineAmount: { toString(): string };
      paidAmount: { toString(): string };
    }>,
  ) {
    return {
      count: installments.length,
      installments: installments.map((i) => ({
        sequence: i.sequence,
        amount: i.amount.toString(),
        fine: i.fineAmount.toString(),
        paid: i.paidAmount.toString(),
      })),
    };
  }

  /**
   * Everything an assignment needs: the session's academic records (each with
   * its batch + semester), and the degree-wide structure of every batch that
   * those records belong to.
   */
  private async loadSessionContext(academicSessionId: string) {
    const session = await this.prisma.academicSession.findUnique({
      where: { id: academicSessionId },
      select: { id: true, name: true },
    });
    if (!session) throw new NotFoundException('Academic session not found');

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: { academicSessionId },
      select: {
        id: true,
        studentId: true,
        semesterId: true,
        semester: { select: { number: true } },
        section: { select: { batchId: true } },
        student: { select: { batchId: true } },
      },
    });

    const batchIds = [
      ...new Set(records.map((r) => r.section?.batchId ?? r.student.batchId)),
    ];

    const structures: PlanStructure[] = batchIds.length
      ? await this.prisma.batchFeePlan.findMany({
          where: {
            batchId: { in: batchIds },
            status: FeePlanStatus.ACTIVE,
          },
          select: {
            id: true,
            batchId: true,
            name: true,
            status: true,
            graceDays: true,
            dailyFineAmount: true,
            fineCap: true,
            installmentCount: true,
            components: { orderBy: { displayOrder: 'asc' } },
          },
        })
      : [];

    const batchNames = batchIds.length
      ? await this.prisma.batch.findMany({
          where: { id: { in: batchIds } },
          select: { id: true, name: true },
        })
      : [];
    const batchNameById = new Map(batchNames.map((b) => [b.id, b.name]));

    return { session, records, structures, batchNameById };
  }
}
