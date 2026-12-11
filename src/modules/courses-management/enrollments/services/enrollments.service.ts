import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { Prisma } from '../../../../generated/prisma/client';
import {
  EnrollmentRosterQueryDto,
  StudentCourseEnrollmentsQueryDto,
} from '../dto/course-enrollment-query.dto';
import {
  EnrollmentResponseDto,
  EnrollmentSyncSummaryDto,
  ManualEnrollmentDto,
  SyncEnrollmentsDto,
} from '../dto/enrollment-management.dto';
import {
  CourseEnrollmentStatus,
  CourseAllocationStatus,
  AcademicSessionStatus,
} from '../../../../generated/prisma/enums';
import { SystemSettingsService } from '../../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../../system-settings/settings.registry';

interface EnrollmentCreationOptions {
  adminOverride?: boolean;
  allowSectionMismatch?: boolean;
  attemptNumber?: number;
  status?: CourseEnrollmentStatus;
}

interface EnrollmentCreationInput {
  studentAcademicRecordId?: string;
  studentId?: string;
  courseId: string;
  isExtra?: boolean;
  allocationId?: string;
}

@Injectable()
export class EnrollmentsService {
  constructor(private readonly prisma: PrismaService, private readonly systemSettings: SystemSettingsService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /course-enrollments
  async createAdminEnrollment(
    dto: ManualEnrollmentDto,
  ): Promise<EnrollmentResponseDto> {
    const enrollmentType: string = dto.enrollmentType;

    if (enrollmentType !== 'REAPPEAR' && enrollmentType !== 'EXTRA') {
      throw new BadRequestException(
        `Invalid enrollment type '${enrollmentType}'. Expected REAPPEAR or EXTRA.`,
      );
    }

    const isReappear = dto.enrollmentType === 'REAPPEAR';
    const isExtra = dto.enrollmentType === 'EXTRA';

    const allowed = await this.systemSettings.getValue<boolean>(isReappear ? SETTING_KEYS.reappearEnrollment : SETTING_KEYS.extraEnrollment);
    if (!allowed) throw new BadRequestException(isReappear ? 'Reappear enrollment is disabled by System Settings' : 'Extra course enrollment is disabled by System Settings');

    return this.prisma.$transaction(
      async (tx) => {
        const allocation = await tx.courseAllocation.findUnique({
          where: { id: dto.allocationId },
          select: {
            academicSessionId: true,
            batchCourseAssignment: {
              select: { courseId: true },
            },
          },
        });
        if (!allocation) {
          throw new NotFoundException('Course allocation not found');
        }

        const record = await tx.studentAcademicRecord.findFirst({
          where: {
            studentId: dto.studentId,
            academicSessionId: allocation.academicSessionId,
          },
          select: { id: true, studentId: true },
        });
        if (!record) {
          throw new NotFoundException(
            'Student academic record not found for the allocation academic session',
          );
        }
        if (
          dto.studentAcademicRecordId &&
          dto.studentAcademicRecordId !== record.id
        ) {
          throw new BadRequestException(
            'Student academic record does not match the student and allocation',
          );
        }

        let attemptNumber = 1;
        if (isReappear) {
          const history = await tx.courseEnrollment.findMany({
            where: {
              studentAcademicRecord: { studentId: record.studentId },
              allocation: {
                batchCourseAssignment: {
                  courseId: allocation.batchCourseAssignment.courseId,
                },
              },
            },
            select: { attemptNumber: true },
          });
          if (history.length === 0) {
            throw new BadRequestException(
              'Reappear enrollment requires a previous enrollment for this course',
            );
          }
          attemptNumber = Math.max(...history.map((e) => e.attemptNumber)) + 1;
        }

        return this.createInTransaction(
          {
            studentAcademicRecordId: record.id,
            allocationId: dto.allocationId,
            courseId: allocation.batchCourseAssignment.courseId,
            isExtra,
          },
          tx,
          {
            adminOverride: true,
            allowSectionMismatch: true,
            attemptNumber,
            status: isReappear
              ? CourseEnrollmentStatus.REAPPEAR
              : CourseEnrollmentStatus.ENROLLED,
          },
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  // GET /course-enrollments
  async listCourseEnrollments(academicSessionId: string, sectionId: string) {
    const [academicSession, section] = await Promise.all([
      this.prisma.academicSession.findUnique({
        where: { id: academicSessionId },
        select: { id: true, name: true, status: true },
      }),
      this.prisma.section.findUnique({
        where: { id: sectionId },
        select: {
          id: true,
          name: true,
          batch: { select: { id: true, name: true } },
        },
      }),
    ]);

    if (!academicSession) {
      throw new NotFoundException('Academic session not found');
    }
    if (!section) {
      throw new NotFoundException('Section not found');
    }

    const allocations = await this.prisma.courseAllocation.findMany({
      where: { academicSessionId, sectionId },
      select: {
        id: true,
        type: true,
        faculty: {
          select: { firstName: true, middleName: true, lastName: true },
        },
        batchCourseAssignment: {
          select: {
            course: { select: { id: true, name: true, code: true } },
          },
        },
      },
      orderBy: [{ type: 'asc' }, { id: 'asc' }],
    });

    const countsByCourse = new Map<
      string,
      {
        id: string;
        name: string;
        code: string;
        facultyName: string;
        counts: { regular: number; extra: number; reappear: number };
      }
    >();
    const regularFacultyAssigned = new Set<string>();
    const courseIdByAllocationId = new Map<string, string>();

    for (const allocation of allocations) {
      const { course } = allocation.batchCourseAssignment;
      const facultyName = [
        allocation.faculty.firstName,
        allocation.faculty.middleName,
        allocation.faculty.lastName,
      ]
        .filter(Boolean)
        .join(' ');

      let courseSummary = countsByCourse.get(course.id);
      if (!courseSummary) {
        courseSummary = {
          id: course.id,
          name: course.name,
          code: course.code,
          facultyName,
          counts: { regular: 0, extra: 0, reappear: 0 },
        };
        countsByCourse.set(course.id, courseSummary);
      }

      if (
        allocation.type === 'REGULAR' &&
        !regularFacultyAssigned.has(course.id)
      ) {
        courseSummary.facultyName = facultyName;
        regularFacultyAssigned.add(course.id);
      }
      courseIdByAllocationId.set(allocation.id, course.id);
    }

    const allocationIds = allocations.map((allocation) => allocation.id);
    const groupedEnrollments =
      allocationIds.length > 0
        ? await this.prisma.courseEnrollment.groupBy({
            by: ['allocationId', 'status', 'isExtra'],
            where: { allocationId: { in: allocationIds } },
            _count: { _all: true },
          })
        : [];

    for (const group of groupedEnrollments) {
      if (group.status === CourseEnrollmentStatus.DROPPED) continue;

      const courseId = courseIdByAllocationId.get(group.allocationId);
      const courseSummary = courseId ? countsByCourse.get(courseId) : undefined;
      if (!courseSummary) continue;

      if (group.status === CourseEnrollmentStatus.REAPPEAR) {
        courseSummary.counts.reappear += group._count._all;
      } else if (group.isExtra) {
        courseSummary.counts.extra += group._count._all;
      } else {
        courseSummary.counts.regular += group._count._all;
      }
    }

    const courses = [...countsByCourse.values()]
      .map(({ counts, id, ...rest }) => ({
        courseId: id,
        ...rest,
        totalEnrolled: counts.regular + counts.extra + counts.reappear,
        counts,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      info: {
        academicSession: {
          id: academicSession.id,
          name: academicSession.name,
          status: academicSession.status.toLowerCase(),
        },
        batch: section.batch,
        section: { id: section.id, name: section.name },
        totalCourses: courses.length,
      },
      courses,
    };
  }

  // GET /course-enrollments/:id
  async findOne(id: string) {
    const enrollment = await this.prisma.courseEnrollment.findUnique({
      where: { id },
      select: {
        attemptNumber: true,
        enrolledAt: true,
        status: true,
        isExtra: true,
        studentAcademicRecord: {
          select: {
            student: {
              select: {
                id: true,
                firstName: true,
                middleName: true,
                lastName: true,
                stdRegNumber: true,
              },
            },
            semester: { select: { number: true } },
            academicSession: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
        allocation: {
          select: {
            batchCourseAssignment: {
              select: {
                course: { select: { id: true, name: true, code: true } },
              },
            },
          },
        },
      },
    });

    if (!enrollment) {
      throw new NotFoundException('Enrollment not found');
    }

    const { student, semester, academicSession, section } =
      enrollment.studentAcademicRecord;

    return {
      student: {
        id: student.id,
        name: [student.firstName, student.middleName, student.lastName]
          .filter(Boolean)
          .join(' '),
        regNumber: student.stdRegNumber,
        semester: semester.number,
      },
      course: enrollment.allocation.batchCourseAssignment.course,
      academicSession,
      section,
      attempt: enrollment.attemptNumber,
      enrollmentDate: enrollment.enrolledAt,
      enrollmentType: this.getEnrollmentType(
        enrollment.status,
        enrollment.isExtra,
      ),
    };
  }

  // POST /course-enrollments/sync
  async synchronizeEnrollments(
    dto: SyncEnrollmentsDto,
  ): Promise<EnrollmentSyncSummaryDto> {
    return this.prisma.$transaction(async (tx) => {
      const [section, session] = await Promise.all([
        tx.section.findUnique({
          where: { id: dto.sectionId },
          select: { id: true, name: true, isActive: true },
        }),
        tx.academicSession.findUnique({
          where: { id: dto.academicSessionId },
          select: { id: true, name: true, status: true },
        }),
      ]);
      if (!section) throw new NotFoundException('Section not found');
      if (!section.isActive) {
        throw new BadRequestException(
          `Section '${section.name}' is deactivated and cannot receive enrollments.`,
        );
      }
      if (!session) throw new NotFoundException('Academic session not found');
      if (
        session.status === AcademicSessionStatus.COMPLETED ||
        session.status === AcademicSessionStatus.CANCELLED
      ) {
        throw new BadRequestException(
          `Cannot synchronize enrollments for a ${session.status.toLowerCase()} academic session.`,
        );
      }

      const [records, allocations] = await Promise.all([
        tx.studentAcademicRecord.findMany({
          where: {
            academicSessionId: dto.academicSessionId,
            sectionId: dto.sectionId,
            semester: { number: dto.semesterNumber },
          },
          select: { id: true },
        }),
        tx.courseAllocation.findMany({
          where: {
            academicSessionId: dto.academicSessionId,
            sectionId: dto.sectionId,
            status: CourseAllocationStatus.ACTIVE,
            batchCourseAssignment: {
              semester: { number: dto.semesterNumber },
            },
          },
          select: { id: true },
        }),
      ]);

      const totalExpected = records.length * allocations.length;
      if (totalExpected === 0) {
        return {
          totalExpected,
          created: 0,
          alreadyExisting: 0,
          failed: 0,
        };
      }

      const recordIds = records.map((r) => r.id);
      const allocationIds = allocations.map((a) => a.id);

      const existing = await tx.courseEnrollment.findMany({
        where: {
          studentAcademicRecordId: { in: recordIds },
          allocationId: { in: allocationIds },
        },
        select: {
          studentAcademicRecordId: true,
          allocationId: true,
        },
      });

      const existingPairs = new Set(
        existing.map((e) => `${e.studentAcademicRecordId}:${e.allocationId}`),
      );

      const missing: Prisma.CourseEnrollmentCreateManyInput[] = [];
      for (const recordId of recordIds) {
        for (const allocationId of allocationIds) {
          if (existingPairs.has(`${recordId}:${allocationId}`)) continue;
          missing.push({
            studentAcademicRecordId: recordId,
            allocationId,
            status: CourseEnrollmentStatus.ENROLLED,
            isExtra: false,
          });
        }
      }

      const result =
        missing.length > 0
          ? await tx.courseEnrollment.createMany({
              data: missing,
              skipDuplicates: true,
            })
          : { count: 0 };

      return {
        totalExpected,
        created: result.count,
        alreadyExisting: totalExpected - result.count,
        failed: 0,
      };
    });
  }

  // GET /course-enrollments/:allocationId/students
  async listAllocationStudents(
    allocationId: string,
    query: EnrollmentRosterQueryDto,
  ) {
    return this.getAllocationRoster(
      allocationId,
      query,
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  // PATCH /course-enrollments/:id/drop
  async dropCourseEnrollment(id: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const enrollment = await tx.courseEnrollment.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          studentAcademicRecord: {
            select: { courseRegistrationFinalizedAt: true },
          },
        },
      });

      if (!enrollment) {
        throw new NotFoundException('Enrollment not found');
      }
      if (enrollment.status === CourseEnrollmentStatus.DROPPED) {
        throw new ConflictException('Enrollment has already been dropped');
      }
      if (
        enrollment.status !== CourseEnrollmentStatus.ENROLLED &&
        enrollment.status !== CourseEnrollmentStatus.REAPPEAR
      ) {
        throw new BadRequestException(
          `Cannot drop an enrollment with status "${enrollment.status}"`,
        );
      }
      if (enrollment.studentAcademicRecord.courseRegistrationFinalizedAt) {
        throw new BadRequestException(
          'Cannot change the active course load after registration has been finalized',
        );
      }

      const updated = await tx.courseEnrollment.updateMany({
        where: {
          id,
          status: {
            in: [
              CourseEnrollmentStatus.ENROLLED,
              CourseEnrollmentStatus.REAPPEAR,
            ],
          },
        },
        data: {
          status: CourseEnrollmentStatus.DROPPED,
          droppedAt: new Date(),
          droppedReason: reason,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Enrollment status changed before it could be dropped',
        );
      }

      const dropped = await tx.courseEnrollment.findUnique({
        where: { id },
        include: {
          allocation: {
            include: { batchCourseAssignment: { include: { course: true } } },
          },
          studentAcademicRecord: {
            include: { student: true, academicSession: true, section: true },
          },
        },
      });

      if (!dropped) {
        throw new NotFoundException('Enrollment not found');
      }
      return dropped;
    });
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  // Create Enrollments For Student Records
  async createEnrollments(
    studentAcademicRecordIds: string[],
    allocationIds: string[],
    tx?: Prisma.TransactionClient,
  ) {
    const recordIds = [...new Set(studentAcademicRecordIds)];
    const uniqueAllocationIds = [...new Set(allocationIds)];
    const totalCombinations = recordIds.length * uniqueAllocationIds.length;

    const emptyResult = {
      totalCombinations,
      created: 0,
      alreadyExisting: 0,
      skippedCreditLimit: [] as string[],
    };
    if (totalCombinations === 0) return emptyResult;

    const createInTransaction = async (client: Prisma.TransactionClient) => {
      const [records, allocations] = await Promise.all([
        client.studentAcademicRecord.findMany({
          where: { id: { in: recordIds } },
          select: {
            id: true,
            academicSessionId: true,
            sectionId: true,
            semesterId: true,
            semester: { select: { maxCredits: true } },
            student: { select: { stdRegNumber: true } },
          },
        }),
        client.courseAllocation.findMany({
          where: { id: { in: uniqueAllocationIds } },
          select: {
            id: true,
            academicSessionId: true,
            sectionId: true,
            status: true,
            section: { select: { isActive: true } },
            academicSession: { select: { status: true } },
            batchCourseAssignment: {
              select: {
                semesterId: true,
                course: { select: { creditHours: true } },
              },
            },
          },
        }),
      ]);

      const foundRecordIds = new Set(records.map((r) => r.id));
      const missingRecordIds = recordIds.filter(
        (id) => !foundRecordIds.has(id),
      );
      if (missingRecordIds.length > 0) {
        throw new NotFoundException(
          `Student academic records not found: ${missingRecordIds.join(', ')}`,
        );
      }

      const foundAllocationIds = new Set(allocations.map((a) => a.id));
      const missingAllocationIds = uniqueAllocationIds.filter(
        (id) => !foundAllocationIds.has(id),
      );
      if (missingAllocationIds.length > 0) {
        throw new NotFoundException(
          `Course allocations not found: ${missingAllocationIds.join(', ')}`,
        );
      }

      const recordsById = new Map(records.map((r) => [r.id, r]));
      const allocationsById = new Map(allocations.map((a) => [a.id, a]));
      const orderedRecords = recordIds.map((id) => recordsById.get(id)!);
      const orderedAllocations = uniqueAllocationIds.map((id) =>
        allocationsById.get(id)!,
      );

      for (const allocation of orderedAllocations) {
        if (allocation.status !== CourseAllocationStatus.ACTIVE) {
          throw new BadRequestException(
            `Course allocation ${allocation.id} is not active`,
          );
        }
        if (!allocation.section.isActive) {
          throw new BadRequestException(
            `Course allocation ${allocation.id} belongs to a deactivated section`,
          );
        }
        if (
          allocation.academicSession.status ===
            AcademicSessionStatus.COMPLETED ||
          allocation.academicSession.status === AcademicSessionStatus.CANCELLED
        ) {
          throw new BadRequestException(
            `Course allocation ${allocation.id} belongs to a ${allocation.academicSession.status.toLowerCase()} academic session`,
          );
        }
        for (const record of orderedRecords) {
          if (
            record.academicSessionId !== allocation.academicSessionId ||
            record.sectionId !== allocation.sectionId ||
            record.semesterId !== allocation.batchCourseAssignment.semesterId
          ) {
            throw new BadRequestException(
              `Course allocation ${allocation.id} does not match student academic record ${record.id}`,
            );
          }
        }
      }

      const existingEnrollments = await client.courseEnrollment.findMany({
        where: { studentAcademicRecordId: { in: recordIds } },
        select: {
          studentAcademicRecordId: true,
          allocationId: true,
          status: true,
          allocation: {
            select: {
              batchCourseAssignment: {
                select: { course: { select: { creditHours: true } } },
              },
            },
          },
        },
      });

      const existingPairs = new Set(
        existingEnrollments.map(
          (e) => `${e.studentAcademicRecordId}:${e.allocationId}`,
        ),
      );

      const creditLoad = new Map<string, number>();
      for (const e of existingEnrollments) {
        if (e.status === CourseEnrollmentStatus.DROPPED) continue;
        const current = creditLoad.get(e.studentAcademicRecordId) ?? 0;
        creditLoad.set(
          e.studentAcademicRecordId,
          current +
            (e.allocation.batchCourseAssignment.course.creditHours ?? 0),
        );
      }

      const data: Prisma.CourseEnrollmentCreateManyInput[] = [];
      const skippedCreditLimit: string[] = [];

      for (const allocation of orderedAllocations) {
        for (const record of orderedRecords) {
          const pairKey = `${record.id}:${allocation.id}`;
          if (existingPairs.has(pairKey)) continue;

          const currentCredits = creditLoad.get(record.id) ?? 0;
          const courseCreditHours =
            allocation.batchCourseAssignment.course.creditHours;
          const maxCredits = record.semester.maxCredits;

          if (
            maxCredits !== null &&
            currentCredits + courseCreditHours > maxCredits
          ) {
            skippedCreditLimit.push(record.student.stdRegNumber);
            continue;
          }

          data.push({
            studentAcademicRecordId: record.id,
            allocationId: allocation.id,
            status: CourseEnrollmentStatus.ENROLLED,
            isExtra: false,
          });
          creditLoad.set(record.id, currentCredits + courseCreditHours);
        }
      }

      const result =
        data.length > 0
          ? await client.courseEnrollment.createMany({
              data,
              skipDuplicates: true,
            })
          : { count: 0 };

      return {
        totalCombinations,
        created: result.count,
        alreadyExisting:
          totalCombinations - result.count - skippedCreditLimit.length,
        skippedCreditLimit,
      };
    };

    if (tx) return createInTransaction(tx);
    return this.prisma.$transaction(
      (transaction) => createInTransaction(transaction),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  // Get Student Course Enrollments
  async getStudentCourseEnrollments(
    studentId: string,
    query: StudentCourseEnrollmentsQueryDto,
  ) {
    const sessionContext = await this.getSessionContext(
      query.academicSessionId,
      query.allSessions,
    );
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.CourseEnrollmentWhereInput = {
      ...(query.status && { status: query.status }),
      studentAcademicRecord: {
        studentId,
        ...(sessionContext.sessionFilter && {
          academicSessionId: sessionContext.sessionFilter,
        }),
      },
    };
    const direction = query.sortOrder ?? 'asc';
    const orderBy: Prisma.CourseEnrollmentOrderByWithRelationInput[] =
      query.sortBy === 'enrolledAt'
        ? [{ enrolledAt: direction }, { id: 'asc' }]
        : [
            {
              allocation: {
                batchCourseAssignment: { course: { name: direction } },
              },
            },
            { id: 'asc' },
          ];

    const [total, enrollments] = await Promise.all([
      this.prisma.courseEnrollment.count({ where }),
      this.prisma.courseEnrollment.findMany({
        where,
        select: {
          id: true,
          studentAcademicRecordId: true,
          allocationId: true,
          attemptNumber: true,
          status: true,
          isExtra: true,
          enrolledAt: true,
          droppedAt: true,
          droppedReason: true,
          allocation: {
            select: {
              type: true,
              status: true,
              academicSession: { select: { id: true, name: true } },
              section: {
                select: {
                  id: true,
                  name: true,
                  batch: { select: { id: true, name: true } },
                },
              },
              faculty: {
                select: {
                  id: true,
                  firstName: true,
                  middleName: true,
                  lastName: true,
                  user: { select: { username: true } },
                },
              },
              batchCourseAssignment: {
                select: {
                  semester: { select: { id: true, number: true } },
                  course: {
                    select: {
                      id: true,
                      name: true,
                      code: true,
                      creditHours: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      academicSessions: sessionContext.academicSessions,
      selectedAcademicSessionId: sessionContext.selectedAcademicSessionId,
      data: enrollments.map((enrollment) => {
        const { allocation } = enrollment;
        const course = allocation.batchCourseAssignment.course;
        return {
          id: enrollment.id,
          studentAcademicRecordId: enrollment.studentAcademicRecordId,
          allocationId: enrollment.allocationId,
          attemptNumber: enrollment.attemptNumber,
          status: enrollment.status,
          isExtra: enrollment.isExtra,
          enrollmentType: this.getEnrollmentType(
            enrollment.status,
            enrollment.isExtra,
          ),
          enrolledAt: enrollment.enrolledAt,
          droppedAt: enrollment.droppedAt,
          droppedReason: enrollment.droppedReason,
          allocationType: allocation.type,
          allocationStatus: allocation.status,
          course,
          creditHours: course.creditHours,
          faculty: {
            id: allocation.faculty.id,
            username: allocation.faculty.user.username,
            name: [
              allocation.faculty.firstName,
              allocation.faculty.middleName,
              allocation.faculty.lastName,
            ]
              .filter(Boolean)
              .join(' '),
          },
          section: allocation.section,
          semester: allocation.batchCourseAssignment.semester,
          academicSession: allocation.academicSession,
        };
      }),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async getCurrentCreditLoad(
    prisma: PrismaService | Prisma.TransactionClient,
    studentAcademicRecordId: string,
  ): Promise<{
    credits: number;
    minCredits: number | null;
    maxCredits: number | null;
  }> {
    const record = await prisma.studentAcademicRecord.findUnique({
      where: { id: studentAcademicRecordId },
      select: {
        semester: {
          select: { minCredits: true, maxCredits: true },
        },
      },
    });

    const enrollments = await prisma.courseEnrollment.findMany({
      where: {
        studentAcademicRecordId,
        status: { not: CourseEnrollmentStatus.DROPPED },
      },
      select: {
        allocation: {
          select: {
            batchCourseAssignment: {
              select: { course: { select: { creditHours: true } } },
            },
          },
        },
      },
    });

    return {
      credits: enrollments.reduce(
        (sum, enrollment) =>
          sum +
          (enrollment.allocation.batchCourseAssignment.course.creditHours || 0),
        0,
      ),
      minCredits: record?.semester.minCredits ?? null,
      maxCredits: record?.semester.maxCredits ?? null,
    };
  }

  private async createInTransaction(
    dto: EnrollmentCreationInput,
    prisma: Prisma.TransactionClient,
    options: EnrollmentCreationOptions = {},
  ) {
    let studentAcademicRecordId = dto.studentAcademicRecordId;

    if (!studentAcademicRecordId && dto.studentId) {
      const activeSession = await prisma.academicSession.findFirst({
        where: { status: AcademicSessionStatus.ACTIVE },
        orderBy: { startDate: 'desc' },
      });

      if (!activeSession) {
        throw new BadRequestException(
          'No active academic session found. Please activate a session in Academic Management first.',
        );
      }

      const academicRecord = await prisma.studentAcademicRecord.findFirst({
        where: {
          studentId: dto.studentId,
          academicSessionId: activeSession.id,
        },
      });

      if (!academicRecord) {
        throw new BadRequestException(
          'Student does not have an academic record for the current session. Please ensure the student is enrolled in a batch and section for the active academic session.',
        );
      }

      studentAcademicRecordId = academicRecord.id;
    }

    if (!studentAcademicRecordId) {
      throw new BadRequestException(
        'Either studentAcademicRecordId or studentId must be provided',
      );
    }
    if (!dto.allocationId) {
      throw new BadRequestException(
        'allocationId is required for course enrollments',
      );
    }

    const studentRecord = await prisma.studentAcademicRecord.findUnique({
      where: { id: studentAcademicRecordId },
      include: {
        student: { select: { id: true, batchId: true } },
      },
    });
    if (!studentRecord) {
      throw new NotFoundException('Student academic record not found');
    }
    if (studentRecord.courseRegistrationFinalizedAt && !options.adminOverride) {
      throw new BadRequestException(
        'Course registration has already been finalized for this academic record',
      );
    }

    const course = await prisma.course.findUnique({
      where: { id: dto.courseId },
    });
    if (!course) {
      throw new NotFoundException('Course not found');
    }

    const allocation = await prisma.courseAllocation.findUnique({
      where: { id: dto.allocationId },
      select: {
        status: true,
        sectionId: true,
        academicSessionId: true,
        section: { select: { isActive: true } },
        academicSession: { select: { status: true } },
        batchCourseAssignment: {
          select: { courseId: true, semesterId: true },
        },
      },
    });
    if (!allocation) {
      throw new NotFoundException('Course allocation not found');
    }
    if (allocation.status !== CourseAllocationStatus.ACTIVE) {
      throw new BadRequestException('Selected allocation is not active');
    }
    if (!allocation.section.isActive) {
      throw new BadRequestException(
        'The section for this allocation is deactivated and cannot accept enrollments',
      );
    }
    if (
      allocation.academicSession.status === AcademicSessionStatus.COMPLETED ||
      allocation.academicSession.status === AcademicSessionStatus.CANCELLED
    ) {
      throw new BadRequestException(
        `Cannot enroll into a ${allocation.academicSession.status.toLowerCase()} academic session`,
      );
    }
    if (allocation.batchCourseAssignment.courseId !== dto.courseId) {
      throw new BadRequestException(
        'Allocation does not match the selected course',
      );
    }
    if (
      allocation.academicSessionId !== studentRecord.academicSessionId ||
      (!dto.isExtra &&
        !options.allowSectionMismatch &&
        (allocation.sectionId !== studentRecord.sectionId ||
          allocation.batchCourseAssignment.semesterId !==
            studentRecord.semesterId))
    ) {
      throw new BadRequestException(
        'Allocation does not match the student academic record',
      );
    }

    if (!options.adminOverride) {
      const { credits, maxCredits } = await this.getCurrentCreditLoad(
        prisma,
        studentAcademicRecordId,
      );
      if (maxCredits != null && credits + course.creditHours > maxCredits) {
        throw new BadRequestException(
          `Enrolling in ${course.code} would exceed the maximum credit hours for this semester (${credits} + ${course.creditHours} > ${maxCredits}).`,
        );
      }
    }

    try {
      return await prisma.courseEnrollment.create({
        data: {
          studentAcademicRecordId,
          isExtra: dto.isExtra ?? false,
          allocationId: dto.allocationId,
          status: options.status ?? CourseEnrollmentStatus.ENROLLED,
          ...(options.attemptNumber !== undefined && {
            attemptNumber: options.attemptNumber,
          }),
        },
        include: {
          allocation: {
            include: {
              section: { include: { batch: true } },
              faculty: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  user: { select: { username: true } },
                },
              },
            },
          },
          studentAcademicRecord: {
            include: {
              student: {
                select: {
                  id: true,
                  stdRegNumber: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
        },
      });
    } catch (error: unknown) {
      const prismaError = error as { code?: string };
      if (prismaError.code === 'P2002') {
        throw new ConflictException(
          'Student is already enrolled in this course',
        );
      }
      throw error;
    }
  }

  private async getSessionContext(
    academicSessionId?: string,
    allSessions = false,
  ) {
    const sessions = await this.prisma.academicSession.findMany({
      select: {
        id: true,
        name: true,
        status: true,
        startDate: true,
        endDate: true,
      },
      orderBy: { startDate: 'desc' },
    });

    const academicSessions = [...sessions].sort((left, right) => {
      const activeDifference =
        Number(right.status === AcademicSessionStatus.ACTIVE) -
        Number(left.status === AcademicSessionStatus.ACTIVE);
      return (
        activeDifference || right.startDate.getTime() - left.startDate.getTime()
      );
    });

    let selectedAcademicSessionId = academicSessionId;
    if (selectedAcademicSessionId) {
      if (!sessions.some((s) => s.id === selectedAcademicSessionId)) {
        throw new NotFoundException('Academic session not found');
      }
    } else if (!allSessions) {
      selectedAcademicSessionId = academicSessions.find(
        (s) => s.status === AcademicSessionStatus.ACTIVE,
      )?.id;
      if (!selectedAcademicSessionId) {
        throw new BadRequestException(
          'No active academic session found. Select a session or request all sessions.',
        );
      }
    }

    return {
      academicSessions,
      selectedAcademicSessionId: selectedAcademicSessionId ?? null,
      sessionFilter: selectedAcademicSessionId,
    };
  }

  private buildStudentSearchWhere(search?: string): Prisma.StudentWhereInput {
    if (!search?.trim()) return {};

    const terms = search.trim().split(/\s+/);
    return {
      AND: terms.map((term) => ({
        OR: [
          { stdRegNumber: { contains: term, mode: 'insensitive' as const } },
          { firstName: { contains: term, mode: 'insensitive' as const } },
          { middleName: { contains: term, mode: 'insensitive' as const } },
          { lastName: { contains: term, mode: 'insensitive' as const } },
          ...(this.isUuid(term) ? [{ id: term }] : []),
        ],
      })),
    };
  }

  private isUuid(value: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }

  private getEnrollmentType(
    status: CourseEnrollmentStatus,
    isExtra: boolean,
  ): 'regular' | 'extra' | 'reappear' | 'dropped' {
    if (status === CourseEnrollmentStatus.DROPPED) return 'dropped';
    if (status === CourseEnrollmentStatus.REAPPEAR) return 'reappear';
    return isExtra ? 'extra' : 'regular';
  }

  private async getAllocationRoster(
    allocationId: string,
    query: EnrollmentRosterQueryDto,
    page: number,
    limit: number,
  ) {
    const allocation = await this.prisma.courseAllocation.findFirst({
      where: { id: allocationId },
      select: {
        id: true,
        type: true,
        status: true,
        academicSession: { select: { id: true, name: true } },
        section: {
          select: {
            id: true,
            name: true,
            batch: { select: { id: true, name: true } },
          },
        },
        faculty: {
          select: {
            id: true,
            firstName: true,
            middleName: true,
            lastName: true,
            user: { select: { username: true } },
          },
        },
        batchCourseAssignment: {
          select: {
            semester: { select: { id: true, number: true } },
            course: {
              select: {
                id: true,
                name: true,
                code: true,
                creditHours: true,
              },
            },
          },
        },
      },
    });
    if (!allocation) throw new NotFoundException('Course allocation not found');

    // Build the enrollment-type filter condition
    const typeFilterWhere = (
      type?: 'regular' | 'extra' | 'reappear',
    ): Prisma.CourseEnrollmentWhereInput => {
      if (type === 'regular')
        return { isExtra: false, status: CourseEnrollmentStatus.ENROLLED };
      if (type === 'extra') return { isExtra: true };
      if (type === 'reappear')
        return { status: CourseEnrollmentStatus.REAPPEAR };
      return {};
    };

    // Search filter on the nested student
    const studentWhere = this.buildStudentSearchWhere(query.search);
    const studentFilter: Prisma.CourseEnrollmentWhereInput =
      Object.keys(studentWhere).length > 0
        ? { studentAcademicRecord: { student: { is: studentWhere } } }
        : {};

    // Base where: scoped to this allocation only (reappear students may come from other sections)
    const baseWhere: Prisma.CourseEnrollmentWhereInput = {
      allocationId: allocation.id,
    };

    // Where for the paginated list (applies type filter + search)
    const listWhere: Prisma.CourseEnrollmentWhereInput = {
      ...baseWhere,
      ...typeFilterWhere(query.enrollmentType),
      ...studentFilter,
    };

    // Counts are allocation-wide (independent of search and type filter)
    const [
      totalEnrolled,
      regularCount,
      extraCount,
      reappearCount,
      total,
      enrollments,
    ] = await Promise.all([
      this.prisma.courseEnrollment.count({ where: baseWhere }),
      this.prisma.courseEnrollment.count({
        where: { ...baseWhere, ...typeFilterWhere('regular') },
      }),
      this.prisma.courseEnrollment.count({
        where: { ...baseWhere, ...typeFilterWhere('extra') },
      }),
      this.prisma.courseEnrollment.count({
        where: { ...baseWhere, ...typeFilterWhere('reappear') },
      }),
      this.prisma.courseEnrollment.count({ where: listWhere }),
      this.prisma.courseEnrollment.findMany({
        where: listWhere,
        select: {
          id: true,
          attemptNumber: true,
          status: true,
          isExtra: true,
          enrolledAt: true,
          studentAcademicRecord: {
            select: {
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
        orderBy: {
          studentAcademicRecord: { student: { stdRegNumber: 'asc' } },
        },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      allocation: {
        allocationId: allocation.id,
        allocationType: allocation.type,
        allocationStatus: allocation.status,
        course: allocation.batchCourseAssignment.course,
        faculty: {
          id: allocation.faculty.id,
          username: allocation.faculty.user.username,
          name: [
            allocation.faculty.firstName,
            allocation.faculty.middleName,
            allocation.faculty.lastName,
          ]
            .filter(Boolean)
            .join(' '),
        },
        section: allocation.section,
        semester: allocation.batchCourseAssignment.semester,
        academicSession: allocation.academicSession,
      },
      totalEnrolled,
      counts: {
        regular: regularCount,
        extra: extraCount,
        reappear: reappearCount,
      },
      data: enrollments.map((enrollment) => {
        const student = enrollment.studentAcademicRecord.student;
        return {
          id: enrollment.id,
          student: {
            ...student,
            name: [student.firstName, student.middleName, student.lastName]
              .filter(Boolean)
              .join(' '),
            registrationNumber: student.stdRegNumber,
          },
          enrollmentType: this.getEnrollmentType(
            enrollment.status,
            enrollment.isExtra,
          ),
          attemptNumber: enrollment.attemptNumber,
          status: enrollment.status,
          enrolledAt: enrollment.enrolledAt,
        };
      }),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
