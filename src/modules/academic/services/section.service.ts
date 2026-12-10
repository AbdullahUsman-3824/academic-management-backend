import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { SystemSettingsService } from '../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../system-settings/settings.registry';
import {
  Prisma,
  AcademicSessionStatus,
  CourseAllocationStatus,
  CourseEnrollmentStatus,
  ResultStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/client';
import {
  CreateSectionDto,
  UpdateSectionDto,
  MoveStudentsSectionDto,
} from '../dto/section.dto';

type Db = PrismaService | Prisma.TransactionClient;

const IMMUTABLE_RESULT_STATUSES: CourseEnrollmentStatus[] = [
  CourseEnrollmentStatus.COMPLETED,
  CourseEnrollmentStatus.FAILED,
];

@Injectable()
export class SectionService {
  constructor(private readonly prisma: PrismaService, private readonly systemSettings: SystemSettingsService) {}

  // ─────────────────────────────────────────────
  // Create a new section for a batch
  // ─────────────────────────────────────────────
  async createSection(dto: CreateSectionDto, batchId: string) {
    let name: string;

    if (dto.name?.trim()) {
      name = dto.name.trim().toUpperCase();
    } else {
      const existingSections = await this.prisma.section.findMany({
        where: { batchId },
        select: { name: true },
      });
      const existingNames = new Set(
        existingSections.map((s) => s.name.toUpperCase()),
      );

      let nextCharCode = 65; // 'A'
      while (existingNames.has(String.fromCharCode(nextCharCode))) {
        nextCharCode++;
        if (nextCharCode > 90) {
          throw new BadRequestException(
            'All section letters (A-Z) are already used in this batch.',
          );
        }
      }
      name = String.fromCharCode(nextCharCode);
    }

    if (!dto.copyAllocationsFromSectionId) {
      return this.createSectionWithName(batchId, name);
    }

    return this.prisma.$transaction(
      async (tx) => {
        const section = await this.createSectionWithName(batchId, name, tx);
        const copied = await this.copyAllocations(
          batchId,
          dto.copyAllocationsFromSectionId!,
          section.id,
          dto.academicSessionId,
          tx,
        );
        return {
          ...section,
          copiedAllocations: copied,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 30000,
      },
    );
  }

  // ─────────────────────────────────────────────
  // List real sections of a batch
  // ─────────────────────────────────────────────
  async listSections(batchId: string) {
    const sections = await this.prisma.section.findMany({
      where: {
        batchId,
      },
      orderBy: { name: 'asc' },
    });

    return sections.map((s) => ({
      id: s.id,
      name: s.name,
      isActive: s.isActive,
    }));
  }

  // ─────────────────────────────────────────────
  // Update a section for a batch
  // ─────────────────────────────────────────────
  async updateSection(batchId: string, id: string, dto: UpdateSectionDto) {
    const section = await this.findSectionOrThrow(batchId, id);

    const data: Prisma.SectionUpdateInput = {};

    if (dto.name !== undefined) {
      const name = dto.name.trim().toUpperCase();

      // Empty name allow nahi
      if (!name) {
        throw new BadRequestException('Section name cannot be empty');
      }

      if (name !== section.name) {
        data.name = name;
      }
    }

    // Kuch change nahi to DB call skip
    if (Object.keys(data).length === 0) {
      return section;
    }

    try {
      return await this.prisma.section.update({
        where: { id },
        data,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          `Section '${data.name as string}' already exists in this batch.`,
        );
      }
      throw e;
    }
  }

  // ─────────────────────────────────────────────
  // Deactivate / reactivate a section
  // ─────────────────────────────────────────────
  async deactivateSection(batchId: string, id: string) {
    const section = await this.findSectionOrThrow(batchId, id);

    if (!section.isActive) {
      return section;
    }

    const activeSections = await this.prisma.section.count({
      where: { batchId, isActive: true },
    });
    if (activeSections <= 1) {
      throw new BadRequestException(
        `Cannot deactivate '${section.name}': at least one active section must remain in the batch.`,
      );
    }

    return this.prisma.section.update({
      where: { id },
      data: { isActive: false },
    });
  }

  async reactivateSection(batchId: string, id: string) {
    const section = await this.findSectionOrThrow(batchId, id);
    if (section.isActive) {
      return section;
    }

    return this.prisma.section.update({
      where: { id },
      data: { isActive: true },
    });
  }

  // ─────────────────────────────────────────────
  // Move students to a section
  //
  // A section change also has to move the student's course enrollments to
  // the equivalent allocations of the target section, otherwise the record
  // and the enrollment rosters disagree. The whole batch is rejected if any
  // student cannot be moved cleanly.
  // ─────────────────────────────────────────────
  async moveStudents(
    batchId: string,
    dto: MoveStudentsSectionDto,
    transferredById?: string,
  ) {
    if (!dto.studentIds || dto.studentIds.length === 0) {
      throw new BadRequestException('At least one student is required');
    }

    const targetSection = await this.prisma.section.findFirst({
      where: { id: dto.targetSectionId, batchId },
      select: { id: true, name: true, isActive: true },
    });
    if (!targetSection) {
      throw new NotFoundException(
        `Section '${dto.targetSectionId}' not found in batch '${batchId}'.`,
      );
    }
    if (!targetSection.isActive) {
      throw new BadRequestException(
        `Section '${targetSection.name}' is deactivated and cannot receive students.`,
      );
    }

    return this.prisma.$transaction(
      async (tx) => {
        const session = await this.resolveTransferSession(
          tx,
          dto.academicSessionId,
        );

        const records = await tx.studentAcademicRecord.findMany({
          where: {
            studentId: { in: dto.studentIds },
            academicSessionId: session.id,
            student: { batchId },
          },
          select: {
            id: true,
            studentId: true,
            sectionId: true,
            semesterId: true,
            status: true,
            courseRegistrationFinalizedAt: true,
            section: { select: { name: true } },
            student: { select: { stdRegNumber: true } },
            courseEnrollments: {
              select: {
                id: true,
                allocationId: true,
                status: true,
                allocation: {
                  select: {
                    batchCourseAssignmentId: true,
                    type: true,
                    batchCourseAssignment: {
                      select: { course: { select: { code: true } } },
                    },
                  },
                },
                courseResult: { select: { status: true } },
                studentMarks: { select: { id: true }, take: 1 },
              },
            },
          },
        });

        if (records.length !== dto.studentIds.length) {
          const found = new Set(records.map((record) => record.studentId));
          const missingIds = dto.studentIds.filter((id) => !found.has(id));
          const missingStudents = await tx.student.findMany({
            where: { id: { in: missingIds } },
            select: { id: true, stdRegNumber: true },
          });
          const labelById = new Map(
            missingStudents.map((student) => [
              student.id,
              student.stdRegNumber,
            ]),
          );
          const labels = missingIds.map((id) => labelById.get(id) ?? id);
          throw new BadRequestException(
            `No academic record exists in session "${session.name}" for this batch for: ${labels.join(', ')}`,
          );
        }

        const capacity = await tx.batch.findUnique({ where: { id: batchId }, select: { sectionCapacity: true } });
        if (capacity?.sectionCapacity !== null && capacity?.sectionCapacity !== undefined) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`batch-capacity:${batchId}`}))`;
          const movingCount = records.filter((record) => record.sectionId !== targetSection.id && record.status === StudentAcademicRecordStatus.ENROLLED).length;
          const targetCount = await tx.studentAcademicRecord.count({ where: { sectionId: targetSection.id, status: StudentAcademicRecordStatus.ENROLLED } });
          if (targetCount + movingCount > capacity.sectionCapacity) {
            throw new BadRequestException(`Section '${targetSection.name}' would exceed its capacity of ${capacity.sectionCapacity} students`);
          }
        }

        const targetAllocations = await tx.courseAllocation.findMany({
          where: {
            sectionId: targetSection.id,
            academicSessionId: session.id,
            status: CourseAllocationStatus.ACTIVE,
            batchCourseAssignment: { batchId },
          },
          select: {
            id: true,
            type: true,
            batchCourseAssignmentId: true,
            batchCourseAssignment: {
              select: { semesterId: true, course: { select: { code: true } } },
            },
          },
        });
        const allocationKey = (
          batchCourseAssignmentId: string,
          type: string,
        ) => `${batchCourseAssignmentId}:${type}`;
        const targetByKey = new Map(
          targetAllocations.map((allocation) => [
            allocationKey(
              allocation.batchCourseAssignmentId,
              allocation.type,
            ),
            allocation,
          ]),
        );

        type EnrollmentUpdate = {
          enrollmentId: string;
          currentAllocationId: string;
          targetAllocationId: string;
        };
        type TransferPlan = {
          recordId: string;
          studentId: string;
          regNumber: string;
          previousSectionId: string;
          previousSectionName: string;
          updates: EnrollmentUpdate[];
        };

        const plans: TransferPlan[] = [];
        const skipped: Array<{ studentId: string; reason: string }> = [];

        for (const record of records) {
          const regNumber = record.student.stdRegNumber;

          if (record.sectionId === targetSection.id) {
            skipped.push({
              studentId: record.studentId,
              reason: `already in section ${targetSection.name}`,
            });
            continue;
          }

          if (record.status !== StudentAcademicRecordStatus.ENROLLED) {
            throw new BadRequestException(
              `${regNumber}: academic record status is "${record.status}". Only ENROLLED records can be transferred.`,
            );
          }
          if (record.courseRegistrationFinalizedAt) {
            throw new BadRequestException(
              `${regNumber}: course registration has been finalized; the section cannot be changed.`,
            );
          }

          const finalized = record.courseEnrollments.filter(
            (enrollment) =>
              enrollment.courseResult?.status === ResultStatus.FINALIZED,
          );
          if (finalized.length > 0) {
            throw new BadRequestException(
              `${regNumber}: ${finalized.length} finalized course result(s) exist. Section transfer is blocked after result finalization.`,
            );
          }

          const marked = record.courseEnrollments.filter(
            (enrollment) => enrollment.studentMarks.length > 0,
          );
          if (marked.length > 0) {
            throw new BadRequestException(
              `${regNumber}: marks already exist for ${marked.length} course enrollment(s). Section transfer is blocked once marks have been entered.`,
            );
          }

          const immutable = record.courseEnrollments.filter((enrollment) =>
            IMMUTABLE_RESULT_STATUSES.includes(enrollment.status),
          );
          if (immutable.length > 0) {
            throw new BadRequestException(
              `${regNumber}: ${immutable.length} enrollment(s) are already COMPLETED/FAILED and cannot be moved.`,
            );
          }

          const updates: EnrollmentUpdate[] = [];
          const missingCourses: string[] = [];
          const occupiedAllocations = new Set(
            record.courseEnrollments.map((enrollment) => enrollment.allocationId),
          );

          for (const enrollment of record.courseEnrollments) {
            if (enrollment.status === CourseEnrollmentStatus.DROPPED) {
              continue;
            }
            const target = targetByKey.get(
              allocationKey(
                enrollment.allocation.batchCourseAssignmentId,
                enrollment.allocation.type,
              ),
            );
            if (!target) {
              missingCourses.push(
                enrollment.allocation.batchCourseAssignment.course.code,
              );
              continue;
            }
            if (target.id === enrollment.allocationId) {
              continue;
            }
            if (occupiedAllocations.has(target.id)) {
              throw new ConflictException(
                `${regNumber}: the target section already has an overlapping enrollment for course ${enrollment.allocation.batchCourseAssignment.course.code}.`,
              );
            }
            occupiedAllocations.add(target.id);
            updates.push({
              enrollmentId: enrollment.id,
              currentAllocationId: enrollment.allocationId,
              targetAllocationId: target.id,
            });
          }

          if (missingCourses.length > 0) {
            throw new BadRequestException(
              `${regNumber}: section '${targetSection.name}' has no active allocation for: ${missingCourses.join(', ')}. Create the allocations first, then transfer.`,
            );
          }

          plans.push({
            recordId: record.id,
            studentId: record.studentId,
            regNumber,
            previousSectionId: record.sectionId,
            previousSectionName: record.section.name,
            updates,
          });
        }

        // Write phase: every plan already passed validation.
        const recordedAt = new Date();
        for (const plan of plans) {
          for (const update of plan.updates) {
            const result = await tx.courseEnrollment.updateMany({
              where: {
                id: update.enrollmentId,
                allocationId: update.currentAllocationId,
              },
              data: { allocationId: update.targetAllocationId },
            });
            if (result.count !== 1) {
              throw new ConflictException(
                `${plan.regNumber}: an enrollment changed concurrently; the transfer was rolled back.`,
              );
            }
          }

          const movedRecord = await tx.studentAcademicRecord.updateMany({
            where: {
              id: plan.recordId,
              sectionId: plan.previousSectionId,
            },
            data: { sectionId: targetSection.id },
          });
          if (movedRecord.count !== 1) {
            throw new ConflictException(
              `${plan.regNumber}: the academic record changed concurrently; the transfer was rolled back.`,
            );
          }

          await tx.studentSectionTransferHistory.create({
            data: {
              studentAcademicRecordId: plan.recordId,
              previousSectionId: plan.previousSectionId,
              newSectionId: targetSection.id,
              reason: dto.reason?.trim() || null,
              transferredById: transferredById ?? null,
              transferredAt: recordedAt,
            },
          });
        }

        return {
          message: 'Students moved successfully',
          movedCount: plans.length,
          skippedCount: skipped.length,
          skipped,
          targetSection: {
            id: targetSection.id,
            name: targetSection.name,
          },
          transfers: plans.map((plan) => ({
            studentId: plan.studentId,
            regNumber: plan.regNumber,
            previousSection: {
              id: plan.previousSectionId,
              name: plan.previousSectionName,
            },
          })),
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 30000,
      },
    );
  }

  // ─────────────────────────────────────────────
  // Transfer history for a section
  // ─────────────────────────────────────────────
  async listTransfers(batchId: string, sectionId: string) {
    await this.findSectionOrThrow(batchId, sectionId);

    const transfers = await this.prisma.studentSectionTransferHistory.findMany({
      where: {
        OR: [{ previousSectionId: sectionId }, { newSectionId: sectionId }],
      },
      orderBy: { transferredAt: 'desc' },
      take: 200,
      select: {
        id: true,
        reason: true,
        transferredAt: true,
        previousSection: { select: { id: true, name: true } },
        newSection: { select: { id: true, name: true } },
        transferredBy: { select: { id: true, username: true } },
        studentAcademicRecord: {
          select: {
            id: true,
            academicSession: { select: { id: true, name: true } },
            student: {
              select: {
                id: true,
                stdRegNumber: true,
                firstName: true,
                middleName: true,
                lastName: true,
              },
            },
          },
        },
      },
    });

    return transfers.map((transfer) => ({
      id: transfer.id,
      transferredAt: transfer.transferredAt,
      reason: transfer.reason,
      previousSection: transfer.previousSection,
      newSection: transfer.newSection,
      transferredBy: transfer.transferredBy,
      academicSession: transfer.studentAcademicRecord.academicSession,
      student: {
        id: transfer.studentAcademicRecord.student.id,
        registrationNumber:
          transfer.studentAcademicRecord.student.stdRegNumber,
        name: [
          transfer.studentAcademicRecord.student.firstName,
          transfer.studentAcademicRecord.student.middleName,
          transfer.studentAcademicRecord.student.lastName,
        ]
          .filter(Boolean)
          .join(' '),
      },
    }));
  }

  // ─────────────────────────────────────────────
  // DELETE a section → only when it has no dependencies
  // ─────────────────────────────────────────────
  async deleteSection(batchId: string, sectionId: string) {
    const section = await this.findSectionOrThrow(batchId, sectionId);

    const totalSections = await this.prisma.section.count({
      where: { batchId },
    });

    if (totalSections <= 1) {
      throw new BadRequestException(
        'Cannot delete the only section of the batch.',
      );
    }

    const [
      academicRecords,
      allocations,
      enrollments,
      assessments,
      marks,
      results,
      transfers,
    ] = await Promise.all([
      this.prisma.studentAcademicRecord.count({
        where: { sectionId: section.id },
      }),
      this.prisma.courseAllocation.count({
        where: { sectionId: section.id },
      }),
      this.prisma.courseEnrollment.count({
        where: { allocation: { sectionId: section.id } },
      }),
      this.prisma.assessment.count({
        where: { courseAllocation: { sectionId: section.id } },
      }),
      this.prisma.studentMark.count({
        where: {
          courseEnrollment: { allocation: { sectionId: section.id } },
        },
      }),
      this.prisma.studentCourseResult.count({
        where: {
          courseEnrollment: { allocation: { sectionId: section.id } },
        },
      }),
      this.prisma.studentSectionTransferHistory.count({
        where: {
          OR: [
            { previousSectionId: section.id },
            { newSectionId: section.id },
          ],
        },
      }),
    ]);

    if (
      academicRecords > 0 ||
      allocations > 0 ||
      enrollments > 0 ||
      assessments > 0 ||
      marks > 0 ||
      results > 0 ||
      transfers > 0
    ) {
      throw new ConflictException(
        `Cannot delete section '${section.name}'. It is referenced by ` +
          `${academicRecords} academic record(s), ${allocations} allocation(s), ` +
          `${enrollments} enrollment(s), ${assessments} assessment(s), ` +
          `${marks} mark(s), ${results} result(s) and ${transfers} transfer history row(s). ` +
          'Deactivate it instead to preserve history.',
      );
    }

    await this.prisma.section.delete({ where: { id: section.id } });

    return {
      message: `Section '${section.name}' deleted successfully.`,
    };
  }

  // ─────────────────────────────────────────────
  // Suggest / assign section for a student
  // ─────────────────────────────────────────────
  async suggestSection(
    batchId: string,
    sectionId?: string | null,
    client: Db = this.prisma,
    capacity?: number,
  ): Promise<{
    id: string;
    name: string;
    studentCount?: number;
    reason: string;
  }> {
    // 1. Explicit sectionId given → just validate & return
    if (sectionId) {
      const section = await this.findSectionOrThrow(batchId, sectionId, client);
      if (!section.isActive) {
        throw new BadRequestException(
          `Section '${section.name}' is deactivated and cannot receive new students.`,
        );
      }
      if (capacity !== undefined) {
        const enrolled = await client.studentAcademicRecord.count({ where: { sectionId, status: StudentAcademicRecordStatus.ENROLLED } });
        if (enrolled >= capacity) throw new BadRequestException(`Section '${section.name}' has reached its capacity of ${capacity} students`);
      }
      return {
        id: section.id,
        name: section.name,
        reason: 'explicitly_provided',
      };
    }

    // 2. Load existing active sections
    const sections = await client.section.findMany({
      where: { batchId, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });

    // 3. No sections at all → create default "A"
    if (sections.length === 0) {
      const allSections = await client.section.count({ where: { batchId } });
      if (allSections > 0) {
        throw new BadRequestException(
          'No active section exists for this batch. Reactivate a section or create a new one before enrolling students.',
        );
      }
      const created = await this.createSectionWithName(batchId, 'A', client);
      return {
        id: created.id,
        name: created.name,
        studentCount: 0,
        reason: 'created_default_A',
      };
    }

    // 4. Count enrolled students for each section
    const counts = await Promise.all(
      sections.map(async (s) => {
        const studentCount = await client.studentAcademicRecord.count({
          where: {
            sectionId: s.id,
            status: StudentAcademicRecordStatus.ENROLLED,
          },
        });
        return { ...s, studentCount };
      }),
    );

    const available = capacity === undefined ? counts : counts.filter((section) => section.studentCount < capacity);
    if (available.length === 0) throw new BadRequestException(`All active sections in this batch have reached their capacity of ${capacity} students`);

    // Pick the eligible section with the fewest students (ties → first by name)
    const chosen = available.reduce((best, curr) =>
      curr.studentCount < best.studentCount ? curr : best,
    );

    return {
      id: chosen.id,
      name: chosen.name,
      studentCount: chosen.studentCount,
      reason: 'least_students',
    };
  }

  // ─────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────

  private async resolveTransferSession(
    client: Db,
    academicSessionId?: string,
  ): Promise<{ id: string; name: string }> {
    const session = academicSessionId
      ? await client.academicSession.findUnique({
          where: { id: academicSessionId },
          select: { id: true, name: true, status: true },
        })
      : await client.academicSession.findFirst({
          where: { status: AcademicSessionStatus.ACTIVE },
          orderBy: { startDate: 'desc' },
          select: { id: true, name: true, status: true },
        });

    if (!session) {
      if (academicSessionId) {
        throw new NotFoundException('Academic session not found');
      }
      throw new BadRequestException(
        'No active academic session found. Section transfers are only allowed in the active session.',
      );
    }

    if (session.status !== AcademicSessionStatus.ACTIVE) {
      throw new BadRequestException(
        `Session "${session.name}" is ${session.status}. Section transfers are only allowed in the active session.`,
      );
    }

    return { id: session.id, name: session.name };
  }

  /**
   * Copy ACTIVE course allocations (faculty + course offering) from a source
   * section into a newly created section of the same batch/session.
   *
   * Deliberately copies only allocation configuration: no enrollments,
   * assessments, marks or results are duplicated. Any faculty workload or
   * eligibility breach aborts the surrounding transaction.
   */
  private async copyAllocations(
    batchId: string,
    sourceSectionId: string,
    targetSectionId: string,
    academicSessionId: string | undefined,
    client: Db,
  ): Promise<number> {
    const source = await this.findSectionOrThrow(
      batchId,
      sourceSectionId,
      client,
    );
    if (!source.isActive) {
      throw new BadRequestException(
        `Source section '${source.name}' is deactivated; allocations cannot be copied from it.`,
      );
    }

    const session = academicSessionId
      ? await client.academicSession.findUnique({
          where: { id: academicSessionId },
          select: { id: true, name: true, status: true },
        })
      : await client.academicSession.findFirst({
          where: { status: AcademicSessionStatus.ACTIVE },
          orderBy: { startDate: 'desc' },
          select: { id: true, name: true, status: true },
        });

    if (!session) {
      throw new BadRequestException(
        'No academic session was found to copy allocations from. Activate a session or pass academicSessionId explicitly.',
      );
    }
    if (
      session.status === AcademicSessionStatus.COMPLETED ||
      session.status === AcademicSessionStatus.CANCELLED
    ) {
      throw new BadRequestException(
        `Cannot copy allocations into session "${session.name}" because it is ${session.status}.`,
      );
    }

    const sourceAllocations = await client.courseAllocation.findMany({
      where: {
        sectionId: source.id,
        academicSessionId: session.id,
        status: CourseAllocationStatus.ACTIVE,
      },
      select: {
        batchCourseAssignmentId: true,
        facultyId: true,
        type: true,
        faculty: {
          select: {
            firstName: true,
            middleName: true,
            lastName: true,
            status: true,
          },
        },
        batchCourseAssignment: {
          select: {
            batchId: true,
            course: { select: { code: true, status: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    if (sourceAllocations.length === 0) {
      return 0;
    }

    const workloadByFaculty = new Map<string, number>();
    for (const allocation of sourceAllocations) {
      if (
        allocation.batchCourseAssignment.batchId !== batchId ||
        allocation.batchCourseAssignment.course.status !== 'active'
      ) {
        throw new BadRequestException(
          `Allocation for course ${allocation.batchCourseAssignment.course.code} is not valid for this batch or the course is inactive.`,
        );
      }
      if (allocation.faculty.status !== 'active') {
        throw new BadRequestException(
          `Faculty ${this.fullName(allocation.faculty)} is inactive; fix the source allocation before copying.`,
        );
      }
      if (allocation.type === 'REGULAR') {
        workloadByFaculty.set(
          allocation.facultyId,
          (workloadByFaculty.get(allocation.facultyId) ?? 0) + 1,
        );
      }
    }

    for (const [facultyId, extraRegular] of workloadByFaculty) {
      const maxAllocations = await this.systemSettings.getValue<number>(SETTING_KEYS.allocationLimit, client);
      const activeRegular = await client.courseAllocation.count({
        where: {
          facultyId,
          academicSessionId: session.id,
          status: CourseAllocationStatus.ACTIVE,
          type: 'REGULAR',
        },
      });
      if (
        activeRegular + extraRegular >
        maxAllocations
      ) {
        const faculty = sourceAllocations.find(
          (allocation) => allocation.facultyId === facultyId,
        )!.faculty;
        throw new BadRequestException(
          `${this.fullName(faculty)} would exceed the maximum of ${maxAllocations} active regular allocations for this session. Reassign faculty before copying.`,
        );
      }
    }

    try {
      const created = await client.courseAllocation.createMany({
        data: sourceAllocations.map((allocation) => ({
          batchCourseAssignmentId: allocation.batchCourseAssignmentId,
          facultyId: allocation.facultyId,
          sectionId: targetSectionId,
          academicSessionId: session.id,
          type: allocation.type,
          status: CourseAllocationStatus.ACTIVE,
        })),
      });
      return created.count;
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'One or more course allocations already exist in the target section for this session.',
        );
      }
      throw error;
    }
  }

  private fullName(faculty: {
    firstName: string;
    middleName: string | null;
    lastName: string | null;
  }): string {
    return [faculty.firstName, faculty.middleName, faculty.lastName]
      .filter(Boolean)
      .join(' ');
  }

  private async findSectionOrThrow(
    batchId: string,
    id: string,
    client: Db = this.prisma,
  ) {
    const section = await client.section.findFirst({
      where: { id, batchId },
    });

    if (!section) {
      throw new NotFoundException(
        `Section '${id}' not found in batch '${batchId}'.`,
      );
    }

    return section;
  }

  private async createSectionWithName(
    batchId: string,
    name: string,
    client: Db = this.prisma,
  ) {
    // Batch must exist
    const batch = await client.batch.findUnique({
      where: { id: batchId },
      select: { id: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const normalized = name.trim().toUpperCase();
    if (!normalized) {
      throw new BadRequestException('Section name cannot be empty');
    }

    // Duplicate check
    const duplicate = await client.section.findFirst({
      where: { batchId, name: normalized },
      select: { id: true },
    });
    if (duplicate) {
      throw new BadRequestException(
        `Section '${normalized}' already exists in this batch.`,
      );
    }

    return client.section.create({
      data: { batchId, name: normalized },
    });
  }
}
