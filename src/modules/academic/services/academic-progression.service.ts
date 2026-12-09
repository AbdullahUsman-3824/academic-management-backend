import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  AcademicSessionStatus,
  BatchStatus,
  CourseAllocationStatus,
  CourseAllocationType,
  CourseEnrollmentStatus,
  CourseResult,
  ResultStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/enums';
import {
  ImplementProgressionResponse,
  ProgressionBatchPreview,
  ProgressionIneligibleStudent,
  ProgressionOutcome,
  ProgressionPreviewResponse,
  ProgressionStudentPreview,
  ProgressionTransitionPreview,
} from '../types/progression.types';
import { ImplementProgressionDto } from '../dto/implement-progression.dto';

// ─── Helper ──────────────────────────────────────────────────────────────────

function fullName(
  first: string,
  middle: string | null,
  last: string | null,
): string {
  return [first, middle, last].filter(Boolean).join(' ');
}

function groupKey(batchId: string, from: number, to: number): string {
  return `${batchId}:${from}:${to}`;
}

interface FailedCourse {
  courseId: string;
  code: string;
  name: string;
  creditHours: number;
}

interface StudentRow {
  id: string;
  stdRegNumber: string;
  firstName: string;
  middleName: string | null;
  lastName: string | null;
  batchId: string;
  batch: {
    id: string;
    name: string;
    programDuration: number;
    sections: Array<{ id: string; name: string }>;
  };
  academicRecords: Array<{
    id: string;
    status: StudentAcademicRecordStatus;
    semesterId: string;
    semester: { id: string; number: number; maxCredits: number | null };
    sectionId: string;
    section: { name: string };
    courseEnrollments: Array<{
      status: CourseEnrollmentStatus;
      attemptNumber: number;
      courseResult: { status: ResultStatus; result: CourseResult | null } | null;
      allocation: {
        batchCourseAssignment: {
          courseId: string;
          course: { code: string; name: string; creditHours: number };
        };
      };
    }>;
  }>;
}

interface SemesterState {
  current: number;
  max: number;
  defaultTarget: number;
  isFinal: boolean;
  failed: FailedCourse[];
  pendingCount: number;
}

interface Plan {
  student: StudentRow;
  latest: StudentRow['academicRecords'][number];
  state: SemesterState;
  outcome: ProgressionOutcome;
  targetSemester: number;
  targetSemesterId: string;
  targetSectionId: string;
  reason?: string;
}

@Injectable()
export class AcademicProgressionService {
  constructor(private readonly prisma: PrismaService) {}

  // ══════════════════════════════════════════════════════════════════════════
  // SHARED HELPERS
  // ══════════════════════════════════════════════════════════════════════════

  /**
   * Progression targets the session students are moving INTO, so it must be
   * the active one. `progressed` is informational only: a session may be
   * progressed again later (e.g. once late final results let final-semester
   * students graduate). Students already holding a record in the session are
   * simply no longer eligible.
   */
  private async resolveSessionForProgression(academicSessionId?: string) {
    const session = academicSessionId
      ? await this.prisma.academicSession.findUnique({
          where: { id: academicSessionId },
          select: { id: true, name: true, status: true },
        })
      : await this.prisma.academicSession.findFirst({
          where: { status: AcademicSessionStatus.ACTIVE },
          select: { id: true, name: true, status: true },
          orderBy: { startDate: 'desc' },
        });

    if (!session) {
      throw new NotFoundException(
        academicSessionId
          ? `Academic session ${academicSessionId} not found`
          : 'No ACTIVE academic session found for progression',
      );
    }

    if (session.status !== AcademicSessionStatus.ACTIVE) {
      throw new BadRequestException(`Session "${session.name}" is not ACTIVE`);
    }

    return session;
  }

  /**
   * Eligible students: ACTIVE, in an ACTIVE batch, holding a record in an
   * earlier session, and not yet holding a record in the target session.
   */
  private async getEligibleStudents(sessionId: string): Promise<StudentRow[]> {
    return this.prisma.student.findMany({
      where: {
        status: { equals: 'active', mode: 'insensitive' },
        batch: { status: BatchStatus.ACTIVE },
        AND: [
          {
            academicRecords: {
              some: { academicSessionId: { not: sessionId } },
            },
          },
          { academicRecords: { none: { academicSessionId: sessionId } } },
        ],
      },
      select: {
        id: true,
        stdRegNumber: true,
        firstName: true,
        middleName: true,
        lastName: true,
        batchId: true,
        batch: {
          select: {
            id: true,
            name: true,
            programDuration: true,
            sections: {
              where: { isActive: true },
              select: { id: true, name: true },
              orderBy: { name: 'asc' },
            },
          },
        },
        academicRecords: {
          where: { academicSessionId: { not: sessionId } },
          orderBy: { semester: { number: 'desc' } },
          take: 1,
          select: {
            id: true,
            status: true,
            semesterId: true,
            semester: { select: { id: true, number: true, maxCredits: true } },
            sectionId: true,
            section: { select: { name: true } },
            courseEnrollments: {
              where: { status: { not: CourseEnrollmentStatus.DROPPED } },
              select: {
                status: true,
                attemptNumber: true,
                courseResult: {
                  select: { status: true, result: true },
                },
                allocation: {
                  select: {
                    batchCourseAssignment: {
                      select: {
                        courseId: true,
                        course: {
                          select: {
                            code: true,
                            name: true,
                            creditHours: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: [{ batch: { name: 'asc' } }, { stdRegNumber: 'asc' }],
    }) as unknown as Promise<StudentRow[]>;
  }

  /**
   * A course counts as PASSED only when its result is FINALIZED as PASS (or
   * the enrollment already carries a terminal COMPLETED status). FAILED means a
   * finalized FAIL. Anything else still open is *pending*: results may be
   * finalized after the teaching session ends.
   */
  private classify(
    latest: StudentRow['academicRecords'][number],
    programDuration: number,
  ): SemesterState {
    const current = latest.semester.number;
    const max = programDuration * 2;
    const defaultTarget = Math.min(current + 1, max);

    const failed = new Map<string, FailedCourse>();
    let pendingCount = 0;

    for (const enrollment of latest.courseEnrollments) {
      const course = enrollment.allocation.batchCourseAssignment.course;
      const finalized = enrollment.courseResult?.status === ResultStatus.FINALIZED;

      if (
        (finalized && enrollment.courseResult?.result === CourseResult.PASS) ||
        enrollment.status === CourseEnrollmentStatus.COMPLETED
      ) {
        continue;
      }
      if (
        (finalized && enrollment.courseResult?.result === CourseResult.FAIL) ||
        enrollment.status === CourseEnrollmentStatus.FAILED
      ) {
        failed.set(course.code + ':' + course.name, {
          courseId: enrollment.allocation.batchCourseAssignment.courseId,
          code: course.code,
          name: course.name,
          creditHours: course.creditHours,
        });
        continue;
      }
      pendingCount++;
    }

    return {
      current,
      max,
      defaultTarget,
      isFinal: current >= max,
      failed: [...failed.values()],
      pendingCount,
    };
  }

  private computeOutcome(
    state: SemesterState,
    adjustedTarget: number | undefined,
  ): { outcome: ProgressionOutcome; targetSemester: number; reason?: string } {
    // An explicit adjustment may hold a student back (or move them ahead).
    if (adjustedTarget !== undefined) {
      if (adjustedTarget === state.current) {
        return { outcome: 'REPEAT', targetSemester: state.current };
      }
      return { outcome: 'PROMOTE', targetSemester: adjustedTarget };
    }

    if (state.isFinal) {
      if (state.pendingCount > 0) {
        return {
          outcome: 'INELIGIBLE',
          targetSemester: state.current,
          reason:
            'Final-semester results are not finalized yet. Finalize them and run progression again.',
        };
      }
      if (state.failed.length > 0) {
        return { outcome: 'REPEAT', targetSemester: state.current };
      }
      return { outcome: 'GRADUATE', targetSemester: state.current };
    }

    return { outcome: 'PROMOTE', targetSemester: state.defaultTarget };
  }

  private buildPlan(
    student: StudentRow,
    adjustments: Map<string, number>,
    sectionAssignments: Map<string, string>,
  ): Plan {
    const latest = student.academicRecords[0];
    const state = this.classify(latest, student.batch.programDuration);
    const { outcome, targetSemester, reason } = this.computeOutcome(
      state,
      adjustments.get(student.id),
    );

    if (outcome !== 'GRADUATE' && targetSemester > state.max) {
      throw new BadRequestException(
        `Target semester ${targetSemester} exceeds the program duration for ${student.stdRegNumber}.`,
      );
    }

    const requestedSectionId =
      sectionAssignments.get(student.id) ?? latest.sectionId;
    const targetSection = student.batch.sections.find(
      (section) => section.id === requestedSectionId,
    );

    if (outcome !== 'GRADUATE' && outcome !== 'INELIGIBLE' && !targetSection) {
      throw new BadRequestException(
        `Target section for ${student.stdRegNumber} is inactive or does not belong to batch "${student.batch.name}". Assign an active section.`,
      );
    }

    return {
      student,
      latest,
      state,
      outcome,
      targetSemester,
      targetSemesterId: latest.semester.id,
      targetSectionId: targetSection?.id ?? latest.sectionId,
      reason,
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PREVIEW (read only)
  // ══════════════════════════════════════════════════════════════════════════

  async getPreview(
    academicSessionId?: string,
  ): Promise<ProgressionPreviewResponse> {
    const session = await this.resolveSessionForProgression(academicSessionId);

    const semesters = await this.prisma.semester.findMany({
      select: { id: true, number: true },
      orderBy: { number: 'asc' },
    });
    const semesterMap = new Map(semesters.map((s) => [s.number, s]));

    const students = await this.getEligibleStudents(session.id);
    const batchMap = new Map<
      string,
      {
        batchId: string;
        batchName: string;
        sections: Array<{ id: string; name: string }>;
        totalStudents: number;
        transitions: Map<string, ProgressionTransitionPreview>;
      }
    >();

    let graduateCount = 0;
    let ineligibleCount = 0;
    let repeatCount = 0;

    for (const student of students) {
      const latest = student.academicRecords[0];
      const state = this.classify(latest, student.batch.programDuration);
      const { outcome, targetSemester, reason } = this.computeOutcome(
        state,
        undefined,
      );

      if (outcome === 'GRADUATE') graduateCount++;
      else if (outcome === 'INELIGIBLE') ineligibleCount++;
      else if (outcome === 'REPEAT') repeatCount++;

      const current = state.current;
      const displayTarget =
        outcome === 'GRADUATE' || outcome === 'REPEAT'
          ? current
          : targetSemester;
      const currentSem = semesterMap.get(current);
      const targetSem = semesterMap.get(displayTarget);

      let batchBucket = batchMap.get(student.batch.id);
      if (!batchBucket) {
        batchBucket = {
          batchId: student.batch.id,
          batchName: student.batch.name,
          sections: student.batch.sections,
          totalStudents: 0,
          transitions: new Map(),
        };
        batchMap.set(student.batch.id, batchBucket);
      }

      const key = `${current}:${displayTarget}`;
      let transition = batchBucket.transitions.get(key);
      if (!transition) {
        transition = {
          fromSemester: current,
          fromSemesterId: latest.semester?.id ?? currentSem?.id ?? null,
          fromSemesterName: `Semester ${current}`,
          toSemester: displayTarget,
          toSemesterId: targetSem?.id ?? null,
          toSemesterName: `Semester ${displayTarget}`,
          isFinal: displayTarget === current,
          missingTargetSemester: !targetSem,
          count: 0,
          students: [],
        };
        batchBucket.transitions.set(key, transition);
      }

      const preview: ProgressionStudentPreview = {
        studentId: student.id,
        regNumber: student.stdRegNumber,
        fullName: fullName(
          student.firstName,
          student.middleName,
          student.lastName,
        ),
        currentSectionId: latest.sectionId,
        currentSectionName: latest.section?.name ?? null,
        targetSectionId: latest.sectionId,
        outcome,
        failedCourses: state.failed.map((course) => ({
          courseId: course.courseId,
          code: course.code,
          name: course.name,
        })),
        pendingResults: state.pendingCount,
        ...(reason && { reason }),
      };

      transition.students.push(preview);
      transition.count++;
      batchBucket.totalStudents++;
    }

    const batches: ProgressionBatchPreview[] = [...batchMap.values()].map(
      (batch) => ({
        batchId: batch.batchId,
        batchName: batch.batchName,
        totalStudents: batch.totalStudents,
        sections: batch.sections,
        transitions: [...batch.transitions.values()].sort(
          (a, c) => a.fromSemester - c.fromSemester,
        ),
      }),
    );

    return {
      academicSessionId: session.id,
      academicSessionName: session.name,
      totalStudents: students.length,
      totalBatches: batches.length,
      graduateCount,
      ineligibleCount,
      repeatCount,
      batches,
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // IMPLEMENT (the only write operation)
  // ══════════════════════════════════════════════════════════════════════════

  /**
   * Creates the next semester's academic record for every included student,
   * auto-enrolls them in the target section's active allocations, re-enrolls
   * failed courses as reappears, passes out students who completed their final
   * semester, and completes batches that no longer have active students.
   * Everything happens in one Serializable transaction.
   */
  async implement(
    dto: ImplementProgressionDto,
  ): Promise<ImplementProgressionResponse> {
    const session = await this.resolveSessionForProgression(
      dto.academicSessionId,
    );

    const adjustmentMap = new Map<string, number>();
    for (const adj of dto.adjustments ?? []) {
      if (adj.targetSemester < 1 || adj.targetSemester > 12) {
        throw new BadRequestException(
          `Invalid targetSemester ${adj.targetSemester} for student ${adj.studentId}`,
        );
      }
      adjustmentMap.set(adj.studentId, adj.targetSemester);
    }

    const sectionAssignmentMap = new Map<string, string>();
    for (const assignment of dto.sectionAssignments ?? []) {
      if (sectionAssignmentMap.has(assignment.studentId)) {
        throw new BadRequestException(
          `Duplicate section assignment for student ${assignment.studentId}`,
        );
      }
      sectionAssignmentMap.set(assignment.studentId, assignment.targetSectionId);
    }

    const excludedIds = new Set(dto.excludedStudentIds ?? []);
    const excludedKeys = new Set(
      (dto.excludedGroups ?? []).map((group) =>
        groupKey(group.batchId, group.fromSemester, group.toSemester),
      ),
    );

    const students = await this.getEligibleStudents(session.id);
    if (students.length === 0) {
      throw new BadRequestException(
        'No eligible students found for progression',
      );
    }

    const eligibleIds = new Set(students.map((student) => student.id));
    for (const studentId of adjustmentMap.keys()) {
      if (!eligibleIds.has(studentId)) {
        throw new BadRequestException(
          `Adjustment given for student ${studentId} who is not eligible for progression`,
        );
      }
    }
    for (const studentId of sectionAssignmentMap.keys()) {
      if (!eligibleIds.has(studentId)) {
        throw new BadRequestException(
          `Section assignment given for student ${studentId} who is not eligible for progression`,
        );
      }
    }

    const semesters = await this.prisma.semester.findMany({
      select: { id: true, number: true, maxCredits: true },
    });
    const semesterByNumber = new Map(
      semesters.map((semester) => [semester.number, semester]),
    );

    // ── Plan every student before writing anything ──────────────────────────
    const plans: Plan[] = [];
    const ineligible: ProgressionIneligibleStudent[] = [];
    let skippedCount = 0;

    for (const student of students) {
      const latest = student.academicRecords[0];
      const state = this.classify(latest, student.batch.programDuration);
      const key = groupKey(
        student.batchId,
        state.current,
        state.defaultTarget,
      );
      if (excludedIds.has(student.id) || excludedKeys.has(key)) {
        skippedCount++;
        continue;
      }

      const plan = this.buildPlan(student, adjustmentMap, sectionAssignmentMap);
      const targetSemester = semesterByNumber.get(plan.targetSemester);
      if (!targetSemester) {
        throw new BadRequestException(
          `Semester ${plan.targetSemester} not found in database`,
        );
      }
      plan.targetSemesterId = targetSemester.id;

      if (plan.outcome === 'INELIGIBLE') {
        ineligible.push({
          studentId: student.id,
          regNumber: student.stdRegNumber,
          fullName: fullName(
            student.firstName,
            student.middleName,
            student.lastName,
          ),
          reason: plan.reason ?? 'Not eligible for progression',
        });
        continue;
      }
      plans.push(plan);
    }

    const graduates = plans.filter((plan) => plan.outcome === 'GRADUATE');
    const rowsToCreate = plans.filter(
      (plan) => plan.outcome === 'PROMOTE' || plan.outcome === 'REPEAT',
    );

    if (plans.length === 0 && ineligible.length === 0) {
      throw new BadRequestException(
        'All eligible students were excluded, nothing to progress',
      );
    }

    const warnings: string[] = [];
    const batchCompleted: Array<{ id: string; name: string }> = [];
    let enrollmentsCreated = 0;
    let retakeEnrollmentsCreated = 0;
    let createdCount = 0;

    if (plans.length > 0) {
      const result = await this.prisma.$transaction(
        async (tx) => {
          // 1. Pass out graduates: student status + final record status.
          if (graduates.length > 0) {
            const graduateStudentIds = graduates.map(
              (plan) => plan.student.id,
            );
            await tx.student.updateMany({
              where: {
                id: { in: graduateStudentIds },
                status: { equals: 'active', mode: 'insensitive' },
              },
              data: { status: 'graduated' },
            });
            await tx.studentAcademicRecord.updateMany({
              where: {
                id: { in: graduates.map((plan) => plan.latest.id) },
                status: { not: StudentAcademicRecordStatus.GRADUATED },
              },
              data: { status: StudentAcademicRecordStatus.GRADUATED },
            });
          }

          // 2. Close the previous records of progressing students.
          const promotedRecordIds = rowsToCreate
            .filter((plan) => plan.outcome === 'PROMOTE')
            .map((plan) => plan.latest.id);
          const repeatedRecordIds = rowsToCreate
            .filter((plan) => plan.outcome === 'REPEAT')
            .map((plan) => plan.latest.id);

          if (promotedRecordIds.length > 0) {
            await tx.studentAcademicRecord.updateMany({
              where: {
                id: { in: promotedRecordIds },
                status: {
                  in: [
                    StudentAcademicRecordStatus.ENROLLED,
                    StudentAcademicRecordStatus.REPEATED,
                  ],
                },
              },
              data: { status: StudentAcademicRecordStatus.PROMOTED },
            });
          }
          if (repeatedRecordIds.length > 0) {
            await tx.studentAcademicRecord.updateMany({
              where: {
                id: { in: repeatedRecordIds },
                status: {
                  in: [
                    StudentAcademicRecordStatus.ENROLLED,
                    StudentAcademicRecordStatus.REPEATED,
                  ],
                },
              },
              data: { status: StudentAcademicRecordStatus.REPEATED },
            });
          }

          // 3. Create the new academic records.
          const created =
            rowsToCreate.length > 0
              ? await tx.studentAcademicRecord.createManyAndReturn({
                  data: rowsToCreate.map((plan) => ({
                    studentId: plan.student.id,
                    academicSessionId: session.id,
                    semesterId: plan.targetSemesterId,
                    sectionId: plan.targetSectionId,
                    status:
                      plan.outcome === 'REPEAT'
                        ? StudentAcademicRecordStatus.REPEATED
                        : StudentAcademicRecordStatus.ENROLLED,
                  })),
                  select: {
                    id: true,
                    studentId: true,
                    semesterId: true,
                    sectionId: true,
                  },
                })
              : [];

          // 4. Auto-enrollment from the target allocations that already exist.
          const recordIdByStudentId = new Map(
            created.map((record) => [record.studentId, record.id]),
          );
          const createdPlans = rowsToCreate.filter((plan) =>
            recordIdByStudentId.has(plan.student.id),
          );

          if (createdPlans.length > 0) {
            const sectionIds = [
              ...new Set(createdPlans.map((plan) => plan.targetSectionId)),
            ];
            const semesterIds = [
              ...new Set(createdPlans.map((plan) => plan.targetSemesterId)),
            ];
            const failedCourseIds = [
              ...new Set(
                createdPlans.flatMap((plan) =>
                  plan.state.failed.map((course) => course.courseId),
                ),
              ),
            ];

            const [regularAllocations, retakeAllocations, priorAttempts] =
              await Promise.all([
                tx.courseAllocation.findMany({
                  where: {
                    academicSessionId: session.id,
                    status: CourseAllocationStatus.ACTIVE,
                    sectionId: { in: sectionIds },
                    batchCourseAssignment: {
                      semesterId: { in: semesterIds },
                    },
                  },
                  select: {
                    id: true,
                    sectionId: true,
                    type: true,
                    batchCourseAssignment: {
                      select: {
                        courseId: true,
                        semesterId: true,
                        displayOrder: true,
                        isCompulsory: true,
                        course: {
                          select: { code: true, creditHours: true },
                        },
                      },
                    },
                  },
                  orderBy: { batchCourseAssignment: { displayOrder: 'asc' } },
                }),
                failedCourseIds.length > 0
                  ? tx.courseAllocation.findMany({
                      where: {
                        academicSessionId: session.id,
                        status: CourseAllocationStatus.ACTIVE,
                        batchCourseAssignment: { courseId: { in: failedCourseIds } },
                      },
                      select: {
                        id: true,
                        type: true,
                        sectionId: true,
                        batchCourseAssignment: {
                          select: {
                            batchId: true,
                            courseId: true,
                            course: {
                              select: { code: true, creditHours: true },
                            },
                          },
                        },
                      },
                    })
                  : Promise.resolve([]),
                failedCourseIds.length > 0
                  ? tx.courseEnrollment.findMany({
                      where: {
                        studentAcademicRecord: {
                          studentId: { in: createdPlans.map((plan) => plan.student.id) },
                        },
                        allocation: {
                          batchCourseAssignment: {
                            courseId: { in: failedCourseIds },
                          },
                        },
                      },
                      select: {
                        attemptNumber: true,
                        studentAcademicRecord: {
                          select: { studentId: true },
                        },
                        allocation: {
                          select: {
                            batchCourseAssignment: {
                              select: { courseId: true },
                            },
                          },
                        },
                      },
                    })
                  : Promise.resolve([]),
              ]);

            type AllocationRow = (typeof regularAllocations)[number];
            const regularBySectionSemester = new Map<string, AllocationRow[]>();
            for (const allocation of regularAllocations) {
              if (allocation.type !== CourseAllocationType.REGULAR) continue;
              const key = `${allocation.sectionId}:${allocation.batchCourseAssignment.semesterId}`;
              const list = regularBySectionSemester.get(key) ?? [];
              list.push(allocation);
              regularBySectionSemester.set(key, list);
            }
            // Compulsory courses first so elective capacity is what the cap
            // trims, never a mandatory course.
            for (const list of regularBySectionSemester.values()) {
              list.sort(
                (a, b) =>
                  Number(b.batchCourseAssignment.isCompulsory) -
                    Number(a.batchCourseAssignment.isCompulsory) ||
                  a.batchCourseAssignment.displayOrder -
                    b.batchCourseAssignment.displayOrder,
              );
            }

            type RetakeRow = (typeof retakeAllocations)[number];
            const retakeByBatchCourse = new Map<string, RetakeRow[]>();
            for (const allocation of retakeAllocations) {
              const { batchId, courseId } =
                allocation.batchCourseAssignment;
              const key = `${batchId}:${courseId}`;
              const list = retakeByBatchCourse.get(key) ?? [];
              list.push(allocation);
              retakeByBatchCourse.set(key, list);
            }

            const maxAttemptByStudentCourse = new Map<string, number>();
            for (const attempt of priorAttempts) {
              const key = `${attempt.studentAcademicRecord.studentId}:${attempt.allocation.batchCourseAssignment.courseId}`;
              maxAttemptByStudentCourse.set(
                key,
                Math.max(
                  maxAttemptByStudentCourse.get(key) ?? 0,
                  attempt.attemptNumber,
                ),
              );
            }

            const enrollmentRows: Prisma.CourseEnrollmentCreateManyInput[] = [];

            for (const plan of createdPlans) {
              const recordId = recordIdByStudentId.get(plan.student.id)!;
              const maxCredits =
                semesterByNumber.get(plan.targetSemester)?.maxCredits ?? null;
              let credits = 0;
              const enrolledCourseIds = new Set<string>();

              const regular =
                regularBySectionSemester.get(
                  `${plan.targetSectionId}:${plan.targetSemesterId}`,
                ) ?? [];

              for (const allocation of regular) {
                const { courseId, course, isCompulsory } =
                  allocation.batchCourseAssignment;
                if (enrolledCourseIds.has(courseId)) continue;
                // Compulsory courses are mandatory and always enrolled; the
                // credit cap only limits optional (elective) courses.
                if (
                  !isCompulsory &&
                  maxCredits !== null &&
                  credits + course.creditHours > maxCredits
                ) {
                  warnings.push(
                    `${plan.student.stdRegNumber}: credit limit reached — ${course.code} was not auto-enrolled.`,
                  );
                  continue;
                }
                const priorMax = maxAttemptByStudentCourse.get(
                  `${plan.student.id}:${courseId}`,
                );
                enrollmentRows.push({
                  studentAcademicRecordId: recordId,
                  allocationId: allocation.id,
                  status: CourseEnrollmentStatus.ENROLLED,
                  isExtra: false,
                  ...(priorMax && { attemptNumber: priorMax + 1 }),
                });
                enrolledCourseIds.add(courseId);
                credits += course.creditHours;
              }

              if (regular.length === 0) {
                warnings.push(
                  `${plan.student.stdRegNumber}: no active course allocations for Section ${plan.student.batch.sections.find((section) => section.id === plan.targetSectionId)?.name ?? ''} in the target semester — the record was created without enrollments.`,
                );
              }

              for (const failed of plan.state.failed) {
                if (enrolledCourseIds.has(failed.courseId)) continue;

                const candidates =
                  retakeByBatchCourse.get(
                    `${plan.student.batchId}:${failed.courseId}`,
                  ) ?? [];
                if (candidates.length === 0) {
                  warnings.push(
                    `${plan.student.stdRegNumber}: ${failed.code} has no active offering in the target session and was not re-enrolled.`,
                  );
                  continue;
                }
                const allocation =
                  candidates.find(
                    (candidate) => candidate.type === CourseAllocationType.RETAKE,
                  ) ??
                  candidates.find(
                    (candidate) => candidate.sectionId === plan.targetSectionId,
                  ) ??
                  candidates[0];

                // Reappears are mandatory backlogs and ride on top of the
                // semester cap rather than competing with electives for it.
                const attemptKey = `${plan.student.id}:${failed.courseId}`;
                enrollmentRows.push({
                  studentAcademicRecordId: recordId,
                  allocationId: allocation.id,
                  status: CourseEnrollmentStatus.REAPPEAR,
                  isExtra: false,
                  attemptNumber:
                    (maxAttemptByStudentCourse.get(attemptKey) ?? 1) + 1,
                });
                enrolledCourseIds.add(failed.courseId);
                retakeEnrollmentsCreated++;
              }
            }

            for (let index = 0; index < enrollmentRows.length; index += 5000) {
              const chunk = enrollmentRows.slice(index, index + 5000);
              const inserted = await tx.courseEnrollment.createMany({
                data: chunk,
                skipDuplicates: true,
              });
              enrollmentsCreated += inserted.count;
            }
          }

          // 5. Batch status: complete when no active students remain, else
          //    move the cohort's current semester pointer forward.
          const touchedBatchIds = [
            ...new Set(plans.map((plan) => plan.student.batchId)),
          ];
          for (const batchId of touchedBatchIds) {
            const activeStudents = await tx.student.count({
              where: {
                batchId,
                status: { equals: 'active', mode: 'insensitive' },
              },
            });

            if (activeStudents === 0) {
              const updated = await tx.batch.updateMany({
                where: { id: batchId, status: BatchStatus.ACTIVE },
                data: { status: BatchStatus.COMPLETED },
              });
              if (updated.count > 0) {
                batchCompleted.push({
                  id: batchId,
                  name:
                    plans.find((plan) => plan.student.batchId === batchId)
                      ?.student.batch.name ?? batchId,
                });
              }
              continue;
            }

            const batchRows = rowsToCreate.filter(
              (plan) => plan.student.batchId === batchId,
            );
            if (batchRows.length === 0) continue;
            const highest = batchRows.reduce((best, plan) =>
              plan.targetSemester > best.targetSemester ? plan : best,
            );
            await tx.batch.updateMany({
              where: { id: batchId, status: BatchStatus.ACTIVE },
              data: { currentSemesterId: highest.targetSemesterId },
            });
          }

          // 6. Mark the session as progression-run (informational).
          await tx.academicSession.update({
            where: { id: session.id },
            data: { progressed: true },
          });

          return created.length;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 60_000,
        },
      );
      createdCount = result;
    }

    return {
      message: `Progression completed for session "${session.name}"`,
      academicSessionId: session.id,
      createdCount,
      skippedCount,
      graduatedCount: graduates.length,
      repeatedCount: rowsToCreate.filter((plan) => plan.outcome === 'REPEAT')
        .length,
      ineligibleCount: ineligible.length,
      ineligible,
      enrollmentsCreated,
      retakeEnrollmentsCreated,
      batchCompleted,
      warnings,
    };
  }
}
