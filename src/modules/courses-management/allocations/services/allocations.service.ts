import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import {
  Prisma,
  StudentAcademicRecordStatus,
  AcademicSessionStatus,
  CourseAllocationStatus,
  BatchStatus,
  CourseEnrollmentStatus,
} from '../../../../generated/prisma/client';
import { EnrollmentsService } from '../../enrollments/services/enrollments.service';
import {
  BulkAllocationDto,
  CreateAllocationDto,
  GetAllocationsQueryDto,
  UpdateAllocationDto,
} from '../dto';
import { SystemSettingsService } from '../../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../../system-settings/settings.registry';

type TransactionClient = Prisma.TransactionClient;

@Injectable()
export class AllocationsService {
  private readonly logger = new Logger(AllocationsService.name);

  private readonly facultyStatusActive = 'active';

  constructor(
    private readonly prisma: PrismaService,
    private readonly enrollmentsService: EnrollmentsService,
    private readonly systemSettings: SystemSettingsService,
  ) {
  }

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /allocations
  async create(dto: CreateAllocationDto, tx?: TransactionClient) {
    const assignment = await (
      tx ?? this.prisma
    ).batchCourseAssignment.findUnique({
      where: { id: dto.batchCourseAssignmentId },
      select: {
        id: true,
        batchId: true,
        semesterId: true,
        course: {
          select: { id: true, code: true, status: true, creditHours: true },
        },
        semester: { select: { id: true, number: true, maxCredits: true } },
      },
    });
    if (!assignment)
      throw new NotFoundException('Batch course assignment not found');

    const [section, faculty] = await Promise.all([
      (tx ?? this.prisma).section.findUnique({
        where: { id: dto.sectionId },
        select: {
          id: true,
          name: true,
          isActive: true,
          batch: {
            select: {
              id: true,
              name: true,
              status: true,
              currentSemesterId: true,
            },
          },
        },
      }),
      (tx ?? this.prisma).faculty.findUnique({
        where: { id: dto.facultyId },
        select: {
          id: true,
          firstName: true,
          middleName: true,
          lastName: true,
          status: true,
        },
      }),
    ]);
    if (!section) throw new NotFoundException('Section not found');
    if (!faculty) throw new NotFoundException('Faculty not found');

    const run = async (client: TransactionClient) => {
      const session = await this.getActiveSessionOrThrow(client);
      return this.createWithinTx(
        client,
        { session, section, faculty },
        assignment,
      );
    };
    if (tx) return run(tx);
    return this.prisma.$transaction(run, this.getTransactionOptions());
  }

  // GET /allocations
  async findAll(filters: GetAllocationsQueryDto) {
    let sessionId = filters.sessionId;
    if (!sessionId) {
      sessionId = (await this.getActiveSessionOrThrow(this.prisma)).id;
    }
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;
    const where: Prisma.CourseAllocationWhereInput = {
      academicSessionId: sessionId,
      type: 'REGULAR',
      ...(filters.facultyId && { facultyId: filters.facultyId }),
      ...(filters.sectionId && { sectionId: filters.sectionId }),
      ...(filters.status && { status: filters.status }),
      ...(filters.batchId && {
        batchCourseAssignment: { batchId: filters.batchId },
      }),
    };
    const [total, allocations] = await Promise.all([
      this.prisma.courseAllocation.count({ where }),
      this.prisma.courseAllocation.findMany({
        where,
        include: {
          batchCourseAssignment: {
            include: { course: true },
          },
          faculty: true,
          section: { include: { batch: true } },
          academicSession: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data: allocations,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // GET /allocations/:id
  async findOne(id: string) {
    const allocation = await this.prisma.courseAllocation.findUnique({
      where: { id },
      include: {
        batchCourseAssignment: {
          include: { course: true, semester: true },
        },
        faculty: true,
        section: { include: { batch: true } },
        academicSession: true,
      },
    });
    if (!allocation) throw new NotFoundException('Course allocation not found');
    if (allocation.type !== 'REGULAR') {
      throw new NotFoundException('Course allocation not found');
    }
    const enrollments = await this.prisma.courseEnrollment.groupBy({
      by: ['status'],
      where: { allocationId: id },
      _count: { _all: true },
    });
    return {
      ...allocation,
      enrollmentCounts: enrollments.map((row) => ({
        status: row.status,
        count: row._count._all,
      })),
    };
  }

  // PATCH /allocations/:id
  async update(id: string, dto: UpdateAllocationDto) {
    return this.prisma.$transaction(async (tx) => {
      const allocation = await tx.courseAllocation.findUnique({
        where: { id },
        select: {
          id: true,
          facultyId: true,
          batchCourseAssignmentId: true,
          academicSessionId: true,
          status: true,
          batchCourseAssignment: {
            select: { course: { select: { code: true } } },
          },
        },
      });
      if (!allocation)
        throw new NotFoundException('Course allocation not found');
      if (allocation.status !== CourseAllocationStatus.ACTIVE) {
        throw new BadRequestException(
          'Cannot change faculty for an inactive allocation',
        );
      }
      const session = await this.getActiveSessionOrThrow(tx);
      if (allocation.academicSessionId !== session.id) {
        throw new BadRequestException(
          'Cannot edit an allocation from a past session',
        );
      }

      const faculty = await tx.faculty.findUnique({
        where: { id: dto.facultyId },
        select: {
          id: true,
          firstName: true,
          middleName: true,
          lastName: true,
          status: true,
        },
      });
      if (!faculty) throw new NotFoundException('Faculty not found');
      if (faculty.status !== this.facultyStatusActive) {
        throw new BadRequestException('Selected faculty is inactive');
      }
      if (allocation.facultyId === dto.facultyId) {
        return {
          id: allocation.id,
          batchCourseAssignmentId: allocation.batchCourseAssignmentId,
          courseCode: allocation.batchCourseAssignment.course.code,
          facultyId: allocation.facultyId,
          facultyName: this.buildFullName(
            faculty.firstName,
            faculty.middleName,
            faculty.lastName,
          ),
          status: allocation.status,
        };
      }

      await this.lockFaculty(tx, dto.facultyId);
      const maxAllocationsPerFaculty = await this.systemSettings.getValue<number>(SETTING_KEYS.allocationLimit, tx);
      const activeLoad = await tx.courseAllocation.count({
        where: {
          facultyId: dto.facultyId,
          academicSessionId: session.id,
          status: CourseAllocationStatus.ACTIVE,
          type: 'REGULAR',
        },
      });
      if (activeLoad >= maxAllocationsPerFaculty) {
        throw new BadRequestException(
          `${this.buildFullName(faculty.firstName, faculty.middleName, faculty.lastName)} already holds the maximum of ${maxAllocationsPerFaculty} active course allocations for this session.`,
        );
      }
      const updated = await tx.courseAllocation.update({
        where: { id },
        data: { facultyId: dto.facultyId },
        select: {
          id: true,
          batchCourseAssignmentId: true,
          facultyId: true,
          status: true,
        },
      });
      return {
        id: updated.id,
        batchCourseAssignmentId: updated.batchCourseAssignmentId,
        courseCode: allocation.batchCourseAssignment.course.code,
        facultyId: updated.facultyId,
        facultyName: this.buildFullName(
          faculty.firstName,
          faculty.middleName,
          faculty.lastName,
        ),
        status: updated.status,
      };
    }, this.getTransactionOptions());
  }

  // DELETE /allocations/:id
  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const allocation = await tx.courseAllocation.findUnique({
        where: { id },
        select: {
          id: true,
          batchCourseAssignmentId: true,
          sectionId: true,
          academicSessionId: true,
          status: true,
        },
      });
      if (!allocation)
        throw new NotFoundException('Course allocation not found');
      if (allocation.status !== CourseAllocationStatus.ACTIVE) {
        throw new BadRequestException('Allocation is already inactive');
      }
      const session = await this.getActiveSessionOrThrow(tx);
      if (allocation.academicSessionId !== session.id) {
        throw new BadRequestException(
          'Cannot remove an allocation from a past academic session',
        );
      }

      const [assessmentCount, markCount, resultCount] = await Promise.all([
        tx.assessment.count({
          where: { courseAllocationId: id },
        }),
        tx.studentMark.count({
          where: { courseEnrollment: { allocationId: id } },
        }),
        tx.studentCourseResult.count({
          where: { courseEnrollment: { allocationId: id } },
        }),
      ]);
      if (assessmentCount > 0 || markCount > 0 || resultCount > 0) {
        throw new BadRequestException(
          `Cannot remove allocation: ${assessmentCount} assessment(s), ${markCount} student mark(s), and ${resultCount} course result(s) exist.`,
        );
      }

      await tx.courseAllocation.update({
        where: { id },
        data: { status: CourseAllocationStatus.INACTIVE },
      });
      const otherActive = await tx.courseAllocation.findFirst({
        where: {
          id: { not: id },
          batchCourseAssignmentId: allocation.batchCourseAssignmentId,
          sectionId: allocation.sectionId,
          academicSessionId: allocation.academicSessionId,
          status: CourseAllocationStatus.ACTIVE,
          type: 'REGULAR',
        },
        select: { id: true },
      });
      let droppedEnrollments = 0;
      if (!otherActive) {
        const dropped = await tx.courseEnrollment.updateMany({
          where: {
            allocationId: id,
            status: CourseEnrollmentStatus.ENROLLED,
          },
          data: {
            status: CourseEnrollmentStatus.DROPPED,
            droppedAt: new Date(),
          },
        });
        droppedEnrollments = dropped.count;
      }
      return {
        id,
        message: 'Allocation removed successfully',
        droppedEnrollments,
      };
    }, this.getTransactionOptions());
  }

  // GET /allocations/groups/current
  async getCurrentSessionGroups() {
    const session = await this.getActiveSessionOrThrow(this.prisma);
    const batches = await this.prisma.batch.findMany({
      where: {
        status: BatchStatus.ACTIVE,
        currentSemesterId: { not: null },
      },
      select: {
        id: true,
        name: true,
        currentSemesterId: true,
        currentSemester: { select: { number: true } },
        sections: {
          select: { id: true, name: true, isActive: true },
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });
    return {
      session: { id: session.id, name: session.name },
      groups: batches.map((batch) => ({
        batchId: batch.id,
        batchName: batch.name,
        semester: batch.currentSemester?.number ?? null,
        canAllocate: batch.currentSemesterId !== null,
        sections: batch.sections,
      })),
    };
  }

  // GET /allocations/faculty-options
  async getFacultyOptions() {
    const session = await this.getActiveSessionOrThrow(this.prisma);
    const maxAllocationsPerFaculty = await this.systemSettings.getValue<number>(SETTING_KEYS.allocationLimit);
    const faculties = await this.prisma.faculty.findMany({
      where: { status: this.facultyStatusActive },
      select: {
        id: true,
        user: { select: { username: true } },
        firstName: true,
        middleName: true,
        lastName: true,
        designation: true,
        _count: {
          select: {
            courseAllocations: {
              where: {
                academicSessionId: session.id,
                status: CourseAllocationStatus.ACTIVE,
                type: 'REGULAR',
              },
            },
          },
        },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    return faculties.map((faculty) => ({
      id: faculty.id,
      username: faculty.user.username,
      name: this.buildFullName(
        faculty.firstName,
        faculty.middleName,
        faculty.lastName,
      ),
      designation: faculty.designation,
      workload: faculty._count.courseAllocations,
      maxWorkload: maxAllocationsPerFaculty,
      atCapacity:
        faculty._count.courseAllocations >= maxAllocationsPerFaculty,
    }));
  }

  // GET /allocations/current/:sectionId
  async getCurrentSectionAllocations(sectionId: string) {
    const section = await this.prisma.section.findUnique({
      where: { id: sectionId },
      select: {
        id: true,
        name: true,
        isActive: true,
        batch: { select: { id: true, currentSemesterId: true } },
      },
    });
    if (!section) throw new NotFoundException('Section not found');
    if (!section.isActive) {
      throw new BadRequestException(
        `Section '${section.name}' is deactivated and cannot receive allocations.`,
      );
    }
    if (!section.batch.currentSemesterId) {
      throw new BadRequestException('Batch has no current semester set');
    }
    const session = await this.getActiveSessionOrThrow(this.prisma);
    return this.getCoursesForGroup(
      session.id,
      section.batch.id,
      section.batch.currentSemesterId,
      section.id,
    );
  }

  // GET /allocations/history/:sectionId
  async getSectionAllocationHistory(sectionId: string) {
    const section = await this.prisma.section.findUnique({
      where: { id: sectionId },
      select: {
        id: true,
        name: true,
        batch: { select: { id: true, name: true } },
      },
    });
    if (!section) throw new NotFoundException('Section not found');

    const assignments = await this.prisma.batchCourseAssignment.findMany({
      where: { batchId: section.batch.id },
      select: {
        id: true,
        isCompulsory: true,
        semester: { select: { number: true } },
        course: {
          select: {
            id: true,
            code: true,
            name: true,
            creditHours: true,
            status: true,
          },
        },
        allocations: {
          where: { sectionId: section.id, type: 'REGULAR' },
          select: {
            id: true,
            type: true,
            status: true,
            createdAt: true,
            academicSession: {
              select: { id: true, name: true, startDate: true, endDate: true },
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
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: [{ semester: { number: 'asc' } }, { displayOrder: 'asc' }],
    });

    const bySemester = new Map<number, any[]>();
    for (const assignment of assignments) {
      const semesterNumber = assignment.semester.number;
      const courses = bySemester.get(semesterNumber) ?? [];
      courses.push({
        batchCourseAssignmentId: assignment.id,
        courseId: assignment.course.id,
        code: assignment.course.code,
        name: assignment.course.name,
        creditHours: assignment.course.creditHours,
        courseStatus: assignment.course.status,
        isCompulsory: assignment.isCompulsory,
        allocations: assignment.allocations.map((allocation) => ({
          id: allocation.id,
          type: allocation.type,
          status: allocation.status,
          createdAt: allocation.createdAt,
          session: allocation.academicSession,
          faculty: {
            id: allocation.faculty.id,
            name: this.buildFullName(
              allocation.faculty.firstName,
              allocation.faculty.middleName,
              allocation.faculty.lastName,
            ),
            username: allocation.faculty.user.username,
          },
        })),
      });
      bySemester.set(semesterNumber, courses);
    }

    return {
      batch: section.batch.name,
      section: section.name,
      history: Array.from(bySemester, ([semester, courses]) => ({
        semester,
        courses,
      })),
    };
  }

  // POST /allocations/bulk
  async bulkCreate(dto: BulkAllocationDto) {
    return this.prisma.$transaction(async (tx) => {
      const [session, section, faculty, assignments] = await Promise.all([
        this.getActiveSessionOrThrow(tx),
        tx.section.findUnique({
          where: { id: dto.sectionId },
          select: {
            id: true,
            name: true,
            isActive: true,
            batch: {
              select: {
                id: true,
                name: true,
                status: true,
                currentSemesterId: true,
              },
            },
          },
        }),
        tx.faculty.findUnique({
          where: { id: dto.facultyId },
          select: {
            id: true,
            firstName: true,
            middleName: true,
            lastName: true,
            status: true,
          },
        }),
        tx.batchCourseAssignment.findMany({
          where: { id: { in: dto.assignmentIds } },
          select: {
            id: true,
            batchId: true,
            semesterId: true,
            course: {
              select: { id: true, code: true, status: true, creditHours: true },
            },
            semester: { select: { id: true, number: true, maxCredits: true } },
          },
        }),
      ]);
      if (!section) throw new NotFoundException('Section not found');
      if (!faculty) throw new NotFoundException('Faculty not found');

      const foundIds = new Set(assignments.map((assignment) => assignment.id));
      const missingIds = dto.assignmentIds.filter((id) => !foundIds.has(id));
      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Batch course assignments not found: ${missingIds.join(', ')}`,
        );
      }

      await this.lockFaculty(tx, dto.facultyId);
      const activeLoad = await tx.courseAllocation.count({
        where: {
          facultyId: dto.facultyId,
          academicSessionId: session.id,
          status: CourseAllocationStatus.ACTIVE,
          type: 'REGULAR',
        },
      });
      const maxAllocationsPerFaculty = await this.systemSettings.getValue<number>(SETTING_KEYS.allocationLimit, tx);
      const existing = await tx.courseAllocation.findMany({
        where: {
          batchCourseAssignmentId: { in: dto.assignmentIds },
          sectionId: dto.sectionId,
          academicSessionId: session.id,
          type: 'REGULAR',
        },
        select: { batchCourseAssignmentId: true, status: true },
      });
      // Count inactive rows directly; active duplicates are still rejected by createWithinTx.
      const reactivateCount = existing.filter(
        (row) => row.status === CourseAllocationStatus.INACTIVE,
      ).length;
      const createCount =
        dto.assignmentIds.length -
        existing.filter(
          (row) =>
            row.status === CourseAllocationStatus.ACTIVE ||
            row.status === CourseAllocationStatus.INACTIVE,
        ).length;
      if (
        activeLoad + reactivateCount + createCount >
        maxAllocationsPerFaculty
      ) {
        throw new BadRequestException(
          `Bulk allocation exceeds the faculty workload cap of ${maxAllocationsPerFaculty}.`,
        );
      }

      const allocations: Awaited<
        ReturnType<AllocationsService['createWithinTx']>
      >[] = [];
      for (const assignment of assignments) {
        try {
          allocations.push(
            await this.createWithinTx(
              tx,
              { session, section, faculty },
              assignment,
            ),
          );
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : 'Allocation failed';
          throw new BadRequestException(
            `Failed to allocate course ${assignment.course.code}: ${message}`,
          );
        }
      }

      const created = allocations.filter(
        (allocation) => !allocation.reactivated,
      ).length;
      const reactivated = allocations.filter(
        (allocation) => allocation.reactivated,
      ).length;
      return {
        allocations,
        summary: {
          total: allocations.length,
          created,
          reactivated,
          enrolledTotal: allocations.reduce(
            (sum, allocation) => sum + allocation.enrollment.enrolled,
            0,
          ),
          skippedCreditLimitTotal: allocations.reduce(
            (sum, allocation) =>
              sum + allocation.enrollment.skippedCreditLimit.length,
            0,
          ),
        },
      };
    }, this.getTransactionOptions());
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async getActiveSessionOrThrow(
    client: TransactionClient | PrismaService,
  ) {
    const [session, activeCount] = await Promise.all([
      client.academicSession.findFirst({
        where: { status: AcademicSessionStatus.ACTIVE },
        orderBy: { startDate: 'desc' },
        select: { id: true, name: true, startDate: true, endDate: true },
      }),
      client.academicSession.count({
        where: { status: AcademicSessionStatus.ACTIVE },
      }),
    ]);
    if (!session) {
      throw new BadRequestException('No active academic session found');
    }
    if (activeCount > 1) {
      // This is a data-quality warning, not a hard failure; the newest session is deterministic.
      this.logger.warn(
        `More than one active academic session exists; using ${session.name}.`,
      );
    }
    return session;
  }

  private buildFullName(
    firstName: string,
    middleName: string | null | undefined,
    lastName: string | null | undefined,
  ) {
    return [firstName, middleName, lastName]
      .filter((name): name is string => Boolean(name))
      .join(' ');
  }

  private async lockFaculty(
    tx: TransactionClient,
    facultyId: string,
  ): Promise<void> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${facultyId}))
    `;
  }

  private getTransactionOptions() {
    return {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      maxWait: 5000,
      timeout: 30000,
    };
  }

  private async getCoursesForGroup(
    sessionId: string,
    batchId: string,
    semesterId: string,
    sectionId: string,
  ) {
    const [session, batch, semester, section] = await Promise.all([
      this.prisma.academicSession.findUnique({
        where: { id: sessionId },
        select: { id: true },
      }),
      this.prisma.batch.findUnique({
        where: { id: batchId },
        select: { id: true, name: true },
      }),
      this.prisma.semester.findUnique({
        where: { id: semesterId },
        select: { id: true, number: true },
      }),
      this.prisma.section.findFirst({
        where: { id: sectionId, batchId },
        select: { id: true, name: true },
      }),
    ]);
    if (!session) throw new NotFoundException('Academic session not found');
    if (!batch) throw new NotFoundException('Batch not found');
    if (!semester) throw new NotFoundException('Semester not found');
    if (!section)
      throw new NotFoundException('Section not found in the selected batch');

    const assignments = await this.prisma.batchCourseAssignment.findMany({
      where: {
        batchId,
        semesterId: semester.id,
        course: { status: 'active' },
      },
      select: {
        id: true,
        isCompulsory: true,
        course: {
          select: { id: true, code: true, name: true, creditHours: true },
        },
        allocations: {
          where: {
            academicSessionId: session.id,
            sectionId: section.id,
            status: CourseAllocationStatus.ACTIVE,
            type: 'REGULAR',
          },
          select: {
            id: true,
            facultyId: true,
            status: true,
            faculty: {
              select: { firstName: true, middleName: true, lastName: true },
            },
          },
          take: 1,
        },
      },
      orderBy: { displayOrder: 'asc' },
    });

    return {
      group: {
        batch: batch.name,
        semester: semester.number,
        section: section.name,
      },
      courses: assignments.map((assignment) => {
        const allocation = assignment.allocations[0];
        return {
          batchCourseAssignmentId: assignment.id,
          isCompulsory: assignment.isCompulsory,
          courseId: assignment.course.id,
          code: assignment.course.code,
          name: assignment.course.name,
          creditHours: assignment.course.creditHours,
          allocation: allocation
            ? {
                id: allocation.id,
                facultyId: allocation.facultyId,
                facultyName: this.buildFullName(
                  allocation.faculty.firstName,
                  allocation.faculty.middleName,
                  allocation.faculty.lastName,
                ),
                status: allocation.status,
              }
            : null,
        };
      }),
    };
  }

  private async createWithinTx(
    tx: TransactionClient,
    context: {
      session: { id: string };
      section: {
        id: string;
        name: string;
        isActive: boolean;
        batch: {
          id: string;
          name: string;
          status: string;
          currentSemesterId: string | null;
        };
      };
      faculty: {
        id: string;
        firstName: string;
        middleName: string | null;
        lastName: string | null;
        status: string;
      };
    },
    assignment: {
      id: string;
      batchId: string;
      semesterId: string;
      course: { id: string; code: string; status: string; creditHours: number };
      semester: { id: string; number: number; maxCredits: number | null };
    },
  ) {
    if (assignment.batchId !== context.section.batch.id) {
      throw new BadRequestException(
        `Assignment ${assignment.id} does not belong to batch ${context.section.batch.name}.`,
      );
    }
    if (assignment.course.status !== 'active') {
      throw new BadRequestException(
        `Course ${assignment.course.code} is inactive.`,
      );
    }
    if (context.faculty.status !== this.facultyStatusActive) {
      throw new BadRequestException(
        `Faculty ${this.buildFullName(context.faculty.firstName, context.faculty.middleName, context.faculty.lastName)} is inactive.`,
      );
    }
    if (context.section.batch.status !== BatchStatus.ACTIVE) {
      throw new BadRequestException(
        `Batch ${context.section.batch.name} is not active.`,
      );
    }
    if (!context.section.isActive) {
      throw new BadRequestException(
        `Section ${context.section.name} is deactivated and cannot receive new course allocations.`,
      );
    }
    if (
      !context.section.batch.currentSemesterId ||
      context.section.batch.currentSemesterId !== assignment.semesterId
    ) {
      throw new BadRequestException(
        `Course ${assignment.course.code} belongs to a semester that is not the batch's current semester.`,
      );
    }

    await this.lockFaculty(tx, context.faculty.id);
    const maxAllocationsPerFaculty = await this.systemSettings.getValue<number>(SETTING_KEYS.allocationLimit, tx);
    const activeLoad = await tx.courseAllocation.count({
      where: {
        facultyId: context.faculty.id,
        academicSessionId: context.session.id,
        status: CourseAllocationStatus.ACTIVE,
        type: 'REGULAR',
      },
    });
    if (activeLoad >= maxAllocationsPerFaculty) {
      throw new BadRequestException(
        `${this.buildFullName(context.faculty.firstName, context.faculty.middleName, context.faculty.lastName)} already holds the maximum of ${maxAllocationsPerFaculty} active course allocations for this session.`,
      );
    }

    const existing = await tx.courseAllocation.findUnique({
      where: {
        batchCourseAssignmentId_sectionId_academicSessionId_type: {
          batchCourseAssignmentId: assignment.id,
          sectionId: context.section.id,
          academicSessionId: context.session.id,
          type: 'REGULAR',
        },
      },
      select: { id: true, status: true },
    });
    if (existing?.status === CourseAllocationStatus.ACTIVE) {
      throw new ConflictException(
        `This course already has a teacher in this section for the current session.`,
      );
    }

    let allocation: {
      id: string;
      status: string;
    };
    let reactivated = false;
    if (existing) {
      allocation = await tx.courseAllocation.update({
        where: { id: existing.id },
        data: {
          status: CourseAllocationStatus.ACTIVE,
          facultyId: context.faculty.id,
        },
        select: { id: true, status: true },
      });
      reactivated = true;
    } else {
      try {
        allocation = await tx.courseAllocation.create({
          data: {
            batchCourseAssignmentId: assignment.id,
            facultyId: context.faculty.id,
            sectionId: context.section.id,
            academicSessionId: context.session.id,
            type: 'REGULAR',
            status: CourseAllocationStatus.ACTIVE,
          },
          select: { id: true, status: true },
        });
      } catch (error: unknown) {
        const prismaError = error as { code?: string };
        if (prismaError.code === 'P2002') {
          throw new ConflictException(
            `This course already has a teacher in this section for the current session.`,
          );
        }
        throw error;
      }
    }

    const records = await tx.studentAcademicRecord.findMany({
      where: {
        sectionId: context.section.id,
        semesterId: assignment.semesterId,
        academicSessionId: context.session.id,
        courseRegistrationFinalizedAt: null,
        status: {
          notIn: [
            StudentAcademicRecordStatus.SUSPENDED,
            StudentAcademicRecordStatus.DROPPED_OUT,
            StudentAcademicRecordStatus.GRADUATED,
          ],
        },
      },
      select: { id: true },
    });
    const enrollmentSummary = await this.enrollmentsService.createEnrollments(
      records.map((record) => record.id),
      [allocation.id],
      tx,
    );
    const enrollment = {
      ...enrollmentSummary,
      enrolled: enrollmentSummary.created,
      reactivated: 0,
      skippedAlreadyEnrolled: enrollmentSummary.alreadyExisting,
    };

    return {
      id: allocation.id,
      batchCourseAssignmentId: assignment.id,
      courseId: assignment.course.id,
      courseCode: assignment.course.code,
      facultyId: context.faculty.id,
      sectionId: context.section.id,
      academicSessionId: context.session.id,
      status: allocation.status,
      reactivated,
      enrollment,
    };
  }
}
