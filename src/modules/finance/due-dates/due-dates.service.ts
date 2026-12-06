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
        currentSemesterId: true,
        currentSemester: {
          select: { id: true, number: true, isActive: true },
        },
      },
    });
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found`);

    // A batch lives in exactly one semester at a time — that's where its
    // students are enrolled and where fee plans are assigned, so that's the
    // only semester whose due date finance needs to set.
    const semester = batch.currentSemester;
    if (!semester || !batch.currentSemesterId) {
      return { batch: { id: batch.id, name: batch.name }, data: [] };
    }

    const dueDateSetting = await this.prisma.semesterDueDate.findUnique({
      where: { semesterId: semester.id },
      select: { dueDate: true, updatedAt: true },
    });

    return {
      batch: { id: batch.id, name: batch.name },
      data: [
        {
          semesterId: semester.id,
          number: semester.number,
          isActive: semester.isActive,
          isCurrent: true,
          status: 'CURRENT',
          dueDate: dueDateSetting?.dueDate ?? null,
          updatedAt: dueDateSetting?.updatedAt ?? null,
        },
      ],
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

    // Records that follow this semester's due date: fully unpaid (PENDING)
    // ones — so a later correction still applies — plus PARTIAL records that
    // were assigned before any due date existed. PAID/OVERDUE/CANCELLED and
    // already-dated PARTIAL records keep their snapshot untouched.
    const recordFilter = {
      batchFeePlan: { semesterId: dto.semesterId },
      OR: [
        { status: FeeRecordStatus.PENDING },
        { status: FeeRecordStatus.PARTIAL, dueDate: null },
      ],
    };

    return this.prisma.$transaction(
      async (tx) => {
        const row = await tx.semesterDueDate.upsert({
          where: { semesterId: dto.semesterId },
          update: { dueDate, setById: actorId },
          create: { semesterId: dto.semesterId, dueDate, setById: actorId },
        });

        const backfilled = await tx.studentFeeRecord.updateMany({
          where: recordFilter,
          data: { dueDate },
        });

        // One statement per installment slot (plans allow at most 3) instead of
        // one per row — a per-row loop blows the transaction timeout on a
        // remote database and failed the save with a 500.
        for (let sequence = 1; sequence <= 3; sequence += 1) {
          await tx.feeInstallment.updateMany({
            where: {
              studentFeeRecord: recordFilter,
              status: InstallmentStatus.PENDING,
              sequence,
            },
            data: { dueDate: addMonths(dueDate, sequence - 1) },
          });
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
      },
      { timeout: 30_000 },
    );
  }
}
