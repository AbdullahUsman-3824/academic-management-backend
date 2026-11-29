import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { Prisma } from '../../../../generated/prisma/client';
import {
  CourseEnrollmentListQueryDto,
  EnrollmentRosterQueryDto,
  StudentCourseEnrollmentsQueryDto,
} from '../dto/course-enrollment-query.dto';
import {
  AvailableAllocationsQueryDto,
  AvailableAllocationsResponseDto,
  EnrollmentResponseDto,
  EnrollmentSyncSummaryDto,
  ManualEnrollmentDto,
  SyncEnrollmentsDto,
} from '../dto/enrollment-management.dto';
import {
  ACADEMIC_SESSION_STATUS,
  ALLOCATION_STATUS,
  ENROLLMENT_STATUS,
} from '../../../../common/constants/status.constants';
import { CourseEnrollmentStatus } from '../../../../generated/prisma/enums';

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
  constructor(private readonly prisma: PrismaService) {}

  // ─── Auto / bulk pair creation ───────────────────────────────────────────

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
        if (allocation.status !== ALLOCATION_STATUS.ACTIVE) {
          throw new BadRequestException(
            `Course allocation ${allocation.id} is not active`,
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
        if (e.status === ENROLLMENT_STATUS.DROPPED) continue;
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
            status: ENROLLMENT_STATUS.ENROLLED,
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

  async createExtraEnrollment(
    dto: ManualEnrollmentDto,
  ): Promise<EnrollmentResponseDto> {
    return this.createAdminEnrollment(dto, false);
  }

  async createReappearEnrollment(
    dto: ManualEnrollmentDto,
  ): Promise<EnrollmentResponseDto> {
    return this.createAdminEnrollment(dto, true);
  }

  async getCurrentCreditLoad(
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
        status: { not: ENROLLMENT_STATUS.DROPPED },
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

  private async createAdminEnrollment(
    dto: ManualEnrollmentDto,
    isReappear: boolean,
  ): Promise<EnrollmentResponseDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const [record, allocation] = await Promise.all([
          tx.studentAcademicRecord.findUnique({
            where: { id: dto.studentAcademicRecordId },
            select: { id: true, studentId: true },
          }),
          tx.courseAllocation.findUnique({
            where: { id: dto.allocationId },
            select: {
              batchCourseAssignment: {
                select: { courseId: true },
              },
            },
          }),
        ]);

        if (!record) {
          throw new NotFoundException('Student academic record not found');
        }
        if (!allocation) {
          throw new NotFoundException('Course allocation not found');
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
            studentAcademicRecordId: dto.studentAcademicRecordId,
            allocationId: dto.allocationId,
            courseId: allocation.batchCourseAssignment.courseId,
            isExtra: !isReappear,
          },
          tx,
          {
            adminOverride: true,
            allowSectionMismatch: true,
            attemptNumber,
            status: isReappear
              ? ENROLLMENT_STATUS.REAPPEAR
              : ENROLLMENT_STATUS.ENROLLED,
          },
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async createInTransaction(
    dto: EnrollmentCreationInput,
    prisma: Prisma.TransactionClient,
    options: EnrollmentCreationOptions = {},
  ) {
    let studentAcademicRecordId = dto.studentAcademicRecordId;

    if (!studentAcademicRecordId && dto.studentId) {
      const activeSession = await prisma.academicSession.findFirst({
        where: { status: ACADEMIC_SESSION_STATUS.ACTIVE },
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
        batchCourseAssignment: {
          select: { courseId: true, semesterId: true },
        },
      },
    });
    if (!allocation) {
      throw new NotFoundException('Course allocation not found');
    }
    if (allocation.status !== ALLOCATION_STATUS.ACTIVE) {
      throw new BadRequestException('Selected allocation is not active');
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
          status: options.status ?? ENROLLMENT_STATUS.ENROLLED,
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
                  employeeNumber: true,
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

  // ─── Session / search helpers ────────────────────────────────────────────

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
        Number(right.status === ACADEMIC_SESSION_STATUS.ACTIVE) -
        Number(left.status === ACADEMIC_SESSION_STATUS.ACTIVE);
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
        (s) => s.status === ACADEMIC_SESSION_STATUS.ACTIVE,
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

  private buildAllocationWhere(
    query: CourseEnrollmentListQueryDto,
    sessionFilter?: string,
  ): Prisma.CourseAllocationWhereInput {
    const search = query.search?.trim();
    return {
      ...(sessionFilter && { academicSessionId: sessionFilter }),
      ...(query.sectionId && { sectionId: query.sectionId }),
      ...(query.allocationStatus && { status: query.allocationStatus }),
      ...(query.batchId && { section: { batchId: query.batchId } }),
      ...((query.semesterId ||
        query.courseId ||
        (search && search.length > 0)) && {
        batchCourseAssignment: {
          ...(query.semesterId && { semesterId: query.semesterId }),
          ...(query.courseId && { courseId: query.courseId }),
          ...(search && {
            course: {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { code: { contains: search, mode: 'insensitive' } },
              ],
            },
          }),
        },
      }),
    };
  }

  private getAllocationOrderBy(
    query: CourseEnrollmentListQueryDto,
  ): Prisma.CourseAllocationOrderByWithRelationInput[] {
    const direction = query.sortOrder ?? 'asc';
    switch (query.sortBy) {
      case 'courseCode':
        return [
          { batchCourseAssignment: { course: { code: direction } } },
          { id: 'asc' },
        ];
      case 'creditHours':
        return [
          { batchCourseAssignment: { course: { creditHours: direction } } },
          { id: 'asc' },
        ];
      case 'facultyName':
        return [
          { faculty: { firstName: direction } },
          { faculty: { lastName: direction } },
          { id: 'asc' },
        ];
      case 'createdAt':
        return [{ createdAt: direction }, { id: 'asc' }];
      case 'courseName':
      default:
        return [
          { batchCourseAssignment: { course: { name: direction } } },
          { id: 'asc' },
        ];
    }
  }

  private getEnrollmentType(
    status: CourseEnrollmentStatus,
    isExtra: boolean,
  ): 'regular' | 'extra' | 'reappear' | 'dropped' {
    if (status === ENROLLMENT_STATUS.DROPPED) return 'dropped';
    if (status === ENROLLMENT_STATUS.REAPPEAR) return 'reappear';
    return isExtra ? 'extra' : 'regular';
  }

  // ─── List / view methods ─────────────────────────────────────────────────

  async listCourseEnrollments(query: CourseEnrollmentListQueryDto) {
    const sessionContext = await this.getSessionContext(
      query.academicSessionId,
    );
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    return this.getCourseView(query, sessionContext, page, limit);
  }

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
                  employeeNumber: true,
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
            employeeNumber: allocation.faculty.employeeNumber,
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

  async getAvailableAllocationsForRecord(
    recordId: string,
    query: AvailableAllocationsQueryDto,
  ): Promise<AvailableAllocationsResponseDto> {
    const record = await this.prisma.studentAcademicRecord.findUnique({
      where: { id: recordId },
      select: {
        academicSessionId: true,
      },
    });

    if (!record) {
      throw new NotFoundException('Student academic record not found');
    }

    const search = query.search?.trim();
    const where: Prisma.CourseAllocationWhereInput = {
      academicSessionId: record.academicSessionId,
      status: ALLOCATION_STATUS.ACTIVE,
      batchCourseAssignment: {
        ...(search && {
          course: {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
            ],
          },
        }),
      },
      enrollments: { none: { studentAcademicRecordId: recordId } },
    };
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const [total, allocations] = await Promise.all([
      this.prisma.courseAllocation.count({ where }),
      this.prisma.courseAllocation.findMany({
        where,
        select: {
          id: true,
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
              employeeNumber: true,
            },
          },
          batchCourseAssignment: {
            select: {
              semester: { select: { number: true } },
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
        orderBy: [
          { batchCourseAssignment: { course: { code: 'asc' } } },
          { id: 'asc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      data: allocations.map((allocation) => ({
        id: allocation.id,
        course: allocation.batchCourseAssignment.course,
        creditHours: allocation.batchCourseAssignment.course.creditHours,
        faculty: {
          id: allocation.faculty.id,
          employeeNumber: allocation.faculty.employeeNumber,
          name: [
            allocation.faculty.firstName,
            allocation.faculty.middleName,
            allocation.faculty.lastName,
          ]
            .filter(Boolean)
            .join(' '),
        },
        academicSession: allocation.academicSession,
        section: allocation.section,
        semesterNumber: allocation.batchCourseAssignment.semester.number,
      })),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private async getCourseView(
    query: CourseEnrollmentListQueryDto,
    sessionContext: Awaited<
      ReturnType<EnrollmentsService['getSessionContext']>
    >,
    page: number,
    limit: number,
  ) {
    const where = this.buildAllocationWhere(
      query,
      sessionContext.sessionFilter,
    );

    const [total, allocations] = await Promise.all([
      this.prisma.courseAllocation.count({ where }),
      this.prisma.courseAllocation.findMany({
        where,
        select: {
          id: true,
          type: true,
          status: true,
          createdAt: true,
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
              employeeNumber: true,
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
        orderBy: this.getAllocationOrderBy(query),
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const allocationIds = allocations.map((a) => a.id);
    const groupedEnrollments =
      allocationIds.length > 0
        ? await this.prisma.courseEnrollment.groupBy({
            by: ['allocationId', 'status', 'isExtra'],
            where: { allocationId: { in: allocationIds } },
            _count: { _all: true },
          })
        : [];

    const counts = new Map<
      string,
      { regular: number; extra: number; reappear: number; dropped: number }
    >();
    for (const allocation of allocations) {
      counts.set(allocation.id, {
        regular: 0,
        extra: 0,
        reappear: 0,
        dropped: 0,
      });
    }
    for (const group of groupedEnrollments) {
      const count = counts.get(group.allocationId);
      if (!count) continue;
      if (group.status === ENROLLMENT_STATUS.DROPPED) {
        count.dropped += group._count._all;
      } else if (group.status === ENROLLMENT_STATUS.REAPPEAR) {
        count.reappear += group._count._all;
      } else if (group.isExtra) {
        count.extra += group._count._all;
      } else {
        count.regular += group._count._all;
      }
    }

    return {
      academicSessions: sessionContext.academicSessions,
      selectedAcademicSessionId: sessionContext.selectedAcademicSessionId,
      data: allocations.map((allocation) => {
        const enrollmentCounts = counts.get(allocation.id)!;
        return {
          allocationId: allocation.id,
          allocationType: allocation.type,
          allocationStatus: allocation.status,
          createdAt: allocation.createdAt,
          course: allocation.batchCourseAssignment.course,
          creditHours: allocation.batchCourseAssignment.course.creditHours,
          faculty: {
            id: allocation.faculty.id,
            employeeNumber: allocation.faculty.employeeNumber,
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
          totalEnrolled:
            enrollmentCounts.regular +
            enrollmentCounts.extra +
            enrollmentCounts.reappear,
          counts: enrollmentCounts,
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
            employeeNumber: true,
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

    const studentWhere: Prisma.StudentWhereInput = {
      ...this.buildStudentSearchWhere(query.search),
    };

    const where: Prisma.CourseEnrollmentWhereInput = {
      allocationId: allocation.id,
      ...(query.status && { status: query.status }),
      ...(query.isExtra !== undefined && { isExtra: query.isExtra }),
      studentAcademicRecord: {
        academicSessionId: allocation.academicSession.id,
        sectionId: allocation.section.id,
        semesterId: allocation.batchCourseAssignment.semester.id,
        ...(Object.keys(studentWhere).length > 0 && {
          student: { is: studentWhere },
        }),
      },
    };

    const orderBy =
      query.sortBy === 'studentName'
        ? {
            studentAcademicRecord: {
              student: { firstName: query.sortOrder ?? 'asc' },
            },
          }
        : query.sortBy === 'enrolledAt'
          ? { createdAt: query.sortOrder ?? 'desc' }
          : {
              studentAcademicRecord: {
                student: { stdRegNumber: query.sortOrder ?? 'asc' },
              },
            };

    const [total, enrollments] = await Promise.all([
      this.prisma.courseEnrollment.count({ where }),
      this.prisma.courseEnrollment.findMany({
        where,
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
        orderBy,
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
          employeeNumber: allocation.faculty.employeeNumber,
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
      data: enrollments.map((enrollment) => ({
        id: enrollment.id,
        student: {
          ...enrollment.studentAcademicRecord.student,
          registrationNumber:
            enrollment.studentAcademicRecord.student.stdRegNumber,
        },
        enrollmentType: this.getEnrollmentType(
          enrollment.status,
          enrollment.isExtra,
        ),
        attemptNumber: enrollment.attemptNumber,
        status: enrollment.status,
        enrolledAt: enrollment.enrolledAt,
      })),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string) {
    const enrollment = await this.prisma.courseEnrollment.findUnique({
      where: { id },
      include: {
        studentAcademicRecord: {
          include: {
            student: true,
            academicSession: true,
            section: true,
          },
        },
        allocation: {
          include: {
            batchCourseAssignment: { include: { course: true } },
            section: true,
            faculty: true,
          },
        },
      },
    });

    if (!enrollment) {
      throw new NotFoundException('Enrollment not found');
    }
    return enrollment;
  }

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
      if (enrollment.status === ENROLLMENT_STATUS.DROPPED) {
        throw new ConflictException('Enrollment has already been dropped');
      }
      if (
        enrollment.status !== ENROLLMENT_STATUS.ENROLLED &&
        enrollment.status !== ENROLLMENT_STATUS.REAPPEAR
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
            in: [ENROLLMENT_STATUS.ENROLLED, ENROLLMENT_STATUS.REAPPEAR],
          },
        },
        data: {
          status: ENROLLMENT_STATUS.DROPPED,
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

  async synchronizeEnrollments(
    dto: SyncEnrollmentsDto,
  ): Promise<EnrollmentSyncSummaryDto> {
    return this.prisma.$transaction(async (tx) => {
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
            status: ALLOCATION_STATUS.ACTIVE,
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
            status: ENROLLMENT_STATUS.ENROLLED,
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
}
