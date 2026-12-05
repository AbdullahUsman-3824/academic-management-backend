import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { FeeRecordStatus, InstallmentStatus } from '../../../generated/prisma/enums';
import { addMonths } from '../common/money.util';
import { auditEntry } from '../common/audit.util';
import { SetSemesterDueDateDto } from './dto/set-semester-due-date.dto';

/**
 * Per-semester payment due dates. Fee plans are degree-wide templates, so the
 * due date is set here (one per semester) by the finance portal. Assignments
 * snapshot it onto each StudentFeeRecord; re-setting it later re-applies to
 * unpaid (PENDING) records so corrections propagate.
 */
@Injectable()
export class DueDatesService {
  constructor(private readonly prisma: PrismaService) {}

  async listForBatch(batchId: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: {
        id: true,
        name: true,
        programDuration: true,
        currentSemesterId: true,
      },
    });
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found`);

    // Semesters are global entities; a batch spans semester numbers
    // 1..programDuration*2 (two semesters per year). Mirror the academics
    // `findForBatch` logic so the due-date list matches the rest of the app.
    const semesters = await this.prisma.semester.findMany({
      where: {
        isActive: true,
        number: { gte: 1, lte: batch.programDuration * 2 },
      },
      orderBy: { number: 'asc' },
      select: {
        id: true,
        number: true,
        isActive: true,
        dueDateSetting: { select: { dueDate: true, updatedAt: true } },
      },
    });

    return {
      batch: { id: batch.id, name: batch.name },
      data: semesters.map((s) => ({
        semesterId: s.id,
        number: s.number,
        isActive: s.isActive,
        isCurrent: batch.currentSemesterId === s.id,
        status: batch.currentSemesterId === s.id ? 'CURRENT' : 'ACTIVE',
        dueDate: s.dueDateSetting?.dueDate ?? null,
        updatedAt: s.dueDateSetting?.updatedAt ?? null,
      })),
    };
  }

  async set(dto: SetSemesterDueDateDto, actorId?: string) {
    const semester = await this.prisma.semester.findUnique({
      where: { id: dto.semesterId },
      select: { id: true, number: true },
    });
    if (!semester) {
      throw new NotFoundException(`Semester ${dto.semesterId} not found`);
    }

    const dueDate = new Date(dto.dueDate);

    return this.prisma.$transaction(async (tx) => {
      const row = await tx.semesterDueDate.upsert({
        where: { semesterId: dto.semesterId },
        update: { dueDate, setById: actorId },
        create: { semesterId: dto.semesterId, dueDate, setById: actorId },
      });

      // Records that follow this semester's due date: fully unpaid (PENDING)
      // ones — so a later correction still applies — plus PARTIAL records that
      // were assigned before any due date existed. PAID/OVERDUE/CANCELLED and
      // already-dated PARTIAL records keep their snapshot untouched.
      const targets = await tx.studentFeeRecord.findMany({
        where: {
          batchFeePlan: { semesterId: dto.semesterId },
          OR: [
            { status: FeeRecordStatus.PENDING },
            { status: FeeRecordStatus.PARTIAL, dueDate: null },
          ],
        },
        select: { id: true },
      });
      const targetIds = targets.map((t) => t.id);

      const backfilled = targetIds.length
        ? await tx.studentFeeRecord.updateMany({
            where: { id: { in: targetIds } },
            data: { dueDate },
          })
        : { count: 0 };

      if (targetIds.length > 0) {
        const pendings = await tx.feeInstallment.findMany({
          where: {
            studentFeeRecordId: { in: targetIds },
            status: InstallmentStatus.PENDING,
          },
          select: { id: true, sequence: true },
        });
        for (const inst of pendings) {
          await tx.feeInstallment.update({
            where: { id: inst.id },
            data: { dueDate: addMonths(dueDate, inst.sequence - 1) },
          });
        }
      }

      await tx.auditLog.create({
        data: auditEntry({
          entity: 'SemesterDueDate',
          entityId: row.id,
          action: 'set',
          actorId,
          afterJson: {
            semesterId: dto.semesterId,
            semesterNumber: semester.number,
            dueDate: dto.dueDate,
            backfilledRecords: backfilled.count,
          },
        }),
      });

      return { ...row, backfilledRecords: backfilled.count };
    });
  }
}
