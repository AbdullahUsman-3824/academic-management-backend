import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { UserService } from '../../../user/user.service';
import { RoleService } from '../../../user/role/role.service';
import { CreateFacultyDto } from '../dto/create-faculty.dto';
import { UpdateFacultyDto } from '../dto/update-faculty.dto';
import { QueryFacultyDto } from '../dto/query-faculty.dto';
import { UpdateFacultyStatusDto } from '../dto/update-faculty-status.dto';
import { ROLES } from '../../../../common/constants/roles';
import { Prisma } from '../../../../generated/prisma/client';
import {
  CourseAllocationStatus,
  CourseEnrollmentStatus,
} from '../../../../generated/prisma/enums';
import type {
  FacultyDetail,
  PaginatedFaculty,
  TeachingLoad,
} from '../types/faculty.types';
import { SystemSettingsService } from '../../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../../system-settings/settings.registry';

const normalizeUsernamePart = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s.]/g, '')
    .trim()
    .replace(/[\s.]+/g, '.')
    .replace(/^\.+|\.+$/g, '');

const facultyUsernameBase = (firstName: string, lastName?: string | null) => {
  const parts = [
    normalizeUsernamePart(firstName),
    normalizeUsernamePart(lastName ?? ''),
  ].filter(Boolean);
  const base = parts.join('.');
  if (!base)
    throw new BadRequestException(
      'A username could not be generated from the faculty name',
    );
  return base;
};

@Injectable()
export class FacultyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly roleService: RoleService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /faculty
  async create(dto: CreateFacultyDto): Promise<FacultyDetail> {
    const facultyRole = await this.roleService.findByName(ROLES.FACULTY);
    const [defaultPassword, changePassword] = await Promise.all([
      this.systemSettings.getValue<string>(SETTING_KEYS.facultyPassword),
      this.systemSettings.getValue<boolean>(SETTING_KEYS.firstPasswordChange),
    ]);
    if (!dto.password && !defaultPassword) {
      throw new BadRequestException(
        'Configure a default faculty password in System Settings when no password is provided',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const usernameBase =
        normalizeUsernamePart(dto.username ?? '') ||
        facultyUsernameBase(dto.firstName, dto.lastName);
      const usernameFamily = usernameBase.replace(/\.\d+$/, '');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`faculty-username:${usernameFamily}`}))`;
      const normalizedUsername = await this.availableUsername(usernameBase, tx);

      const [existingFaculty, existingUser] = await Promise.all([
        dto.cnic ? tx.faculty.findUnique({ where: { cnic: dto.cnic } }) : null,
        tx.user.findUnique({ where: { username: normalizedUsername } }),
      ]);

      if (existingFaculty) {
        throw new ConflictException(`CNIC ${dto.cnic} is already registered`);
      }

      if (existingUser) {
        throw new ConflictException(
          `Username ${normalizedUsername} already exists`,
        );
      }

      // 2. Create user
      const user = await this.userService.create(
        {
          username: normalizedUsername,
          password: dto.password || defaultPassword,
          roleId: facultyRole.id,
          mustChangePassword: changePassword,
        },
        tx,
      );
      // 3. Create faculty
      const faculty = await tx.faculty.create({
        data: {
          userId: user.id,
          firstName: dto.firstName,
          middleName: dto.middleName,
          lastName: dto.lastName,
          email: dto.email,
          dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
          gender: dto.gender,
          cnic: dto.cnic,
          phone: dto.phone,
          address: dto.address,
          city: dto.city,
          designation: dto.designation,
          qualification: dto.qualification,
          joiningDate: dto.joiningDate ? new Date(dto.joiningDate) : undefined,
        },
      });
      // Fetch within the same transaction to ensure data consistency
      const result = await tx.faculty.findUnique({
        where: { id: faculty.id },
        include: {
          user: {
            select: {
              id: true,
              username: true,
            },
          },
        },
      });

      if (!result) {
        throw new BadRequestException('Failed to create faculty record');
      }

      return result;
    });
  }

  // GET /faculty
  async findAll(query: QueryFacultyDto): Promise<PaginatedFaculty> {
    const { page = 1, limit = 20, search, status, designation } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.FacultyWhereInput = {};

    if (status) {
      where.status = status;
    }

    if (designation) {
      where.designation = designation;
    }

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { cnic: { contains: search, mode: 'insensitive' } },
        { user: { username: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.faculty.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          user: { select: { username: true } },
          firstName: true,
          middleName: true,
          lastName: true,
          email: true,
          phone: true,
          designation: true,
          qualification: true,
          joiningDate: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.faculty.count({ where }),
    ]);

    return {
      data: data.map(({ user, ...faculty }) => ({
        ...faculty,
        username: user.username,
      })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // GET /faculty/:id
  async findOne(id: string): Promise<FacultyDetail> {
    const faculty = await this.prisma.faculty.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    if (!faculty) {
      throw new NotFoundException(`Faculty with ID ${id} not found`);
    }

    return faculty;
  }

  // PATCH /faculty/:id
  async update(id: string, dto: UpdateFacultyDto): Promise<FacultyDetail> {
    const faculty = await this.findOne(id);

    // Check CNIC uniqueness if updating
    if (dto.cnic && dto.cnic !== faculty.cnic) {
      const existingCnic = await this.prisma.faculty.findUnique({
        where: { cnic: dto.cnic },
      });
      if (existingCnic) {
        throw new ConflictException(`CNIC ${dto.cnic} is already registered`);
      }
    }

    await this.prisma.faculty.update({
      where: { id },
      data: {
        firstName: dto.firstName,
        middleName: dto.middleName,
        lastName: dto.lastName,
        email: dto.email,
        dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
        gender: dto.gender,
        cnic: dto.cnic,
        phone: dto.phone,
        address: dto.address,
        city: dto.city,
        designation: dto.designation,
        qualification: dto.qualification,
        joiningDate: dto.joiningDate ? new Date(dto.joiningDate) : undefined,
      },
    });

    return this.findOne(id);
  }

  // DELETE /faculty/:id
  async remove(id: string): Promise<{ message: string; id: string }> {
    await this.findOne(id);

    // Check if faculty has any active allocations
    const allocations = await this.prisma.courseAllocation.count({
      where: { facultyId: id, status: CourseAllocationStatus.ACTIVE },
    });

    if (allocations > 0) {
      throw new BadRequestException(
        `Cannot delete faculty with active course allocations. Please remove allocations first or set status to inactive.`,
      );
    }

    // Soft delete by setting status to inactive
    await this.prisma.faculty.update({
      where: { id },
      data: { status: 'inactive' },
    });

    return {
      message: 'Faculty deactivated successfully',
      id,
    };
  }

  // GET /faculty/username-preview
  async previewUsername(
    firstName: string,
    lastName?: string,
    customUsername?: string,
  ) {
    const base =
      normalizeUsernamePart(customUsername ?? '') ||
      facultyUsernameBase(firstName, lastName);
    return { username: await this.availableUsername(base, this.prisma) };
  }

  // GET /faculty/me
  // GET /faculty/me/teaching-load
  // GET /faculty/me/allocations/:allocationId
  // GET /faculty/me/allocations/:allocationId/students
  async findByUserId(userId: string): Promise<FacultyDetail> {
    const faculty = await this.prisma.faculty.findUnique({
      where: { userId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    if (!faculty) {
      throw new NotFoundException('Faculty profile not found');
    }

    return faculty;
  }

  // PATCH /faculty/:id/status
  async updateStatus(
    id: string,
    dto: UpdateFacultyStatusDto,
  ): Promise<FacultyDetail> {
    await this.findOne(id);

    await this.prisma.faculty.update({
      where: { id },
      data: { status: dto.status },
    });

    return this.findOne(id);
  }

  // GET /faculty/me/teaching-load
  // GET /faculty/:id/teaching-load
  async getTeachingLoad(
    id: string,
    academicSessionId?: string,
  ): Promise<TeachingLoad> {
    await this.findOne(id);

    const where: Prisma.CourseAllocationWhereInput = {
      facultyId: id,
      status: CourseAllocationStatus.ACTIVE,
    };

    if (academicSessionId) {
      where.academicSessionId = academicSessionId;
    }

    const allocations = await this.prisma.courseAllocation.findMany({
      where,
      include: {
        batchCourseAssignment: { include: { course: true, semester: true } },
        section: {
          include: {
            batch: true,
          },
        },
        academicSession: true,
      },
    });

    const totalCreditHours = allocations.reduce(
      (sum, alloc) =>
        sum + (alloc.batchCourseAssignment.course.creditHours || 0),
      0,
    );

    return {
      allocations,
      totalCourses: allocations.length,
      totalCreditHours,
    };
  }

  // GET /faculty/me/allocations/:allocationId
  async getAllocationDetails(facultyId: string, allocationId: string) {
    const allocation = await this.prisma.courseAllocation.findUnique({
      where: { id: allocationId },
      include: {
        batchCourseAssignment: { include: { course: true, semester: true } },
        section: {
          include: {
            batch: true,
          },
        },
        academicSession: true,
        faculty: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            user: { select: { username: true } },
          },
        },
      },
    });

    if (!allocation) {
      throw new NotFoundException('Course allocation not found');
    }

    if (allocation.facultyId !== facultyId) {
      throw new NotFoundException('You do not have access to this allocation');
    }

    // Count enrolled students (both regular section students and extra course enrollments)
    const studentCount = await this.prisma.courseEnrollment.count({
      where: {
        OR: [
          { allocationId, isExtra: false },
          { allocationId, isExtra: true },
        ],
        status: CourseEnrollmentStatus.ENROLLED,
      },
    });

    return {
      ...allocation,
      studentCount,
    };
  }

  // GET /faculty/me/allocations/:allocationId/students
  async getAllocationStudents(facultyId: string, allocationId: string) {
    const allocation = await this.prisma.courseAllocation.findUnique({
      where: { id: allocationId },
    });

    if (!allocation) {
      throw new NotFoundException('Course allocation not found');
    }

    if (allocation.facultyId !== facultyId) {
      throw new NotFoundException('You do not have access to this allocation');
    }

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        OR: [
          { allocationId, isExtra: false },
          { allocationId, isExtra: true },
        ],
        status: CourseEnrollmentStatus.ENROLLED,
      },
      include: {
        studentAcademicRecord: {
          include: {
            student: {
              select: {
                id: true,
                stdRegNumber: true,
                firstName: true,
                middleName: true,
                lastName: true,
                email: true,
                phone: true,
              },
            },
          },
        },
      },
      orderBy: {
        studentAcademicRecord: {
          student: {
            stdRegNumber: 'asc',
          },
        },
      },
    });

    return enrollments.map((enrollment) => ({
      enrollmentId: enrollment.id,
      status: enrollment.status,
      student: enrollment.studentAcademicRecord.student,
    }));
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async availableUsername(base: string, client: any): Promise<string> {
    const existing = await client.user.findMany({
      where: { username: { startsWith: base } },
      select: { username: true },
    });
    const used = new Set<string>(
      existing.map((user: { username: string }) => user.username),
    );
    if (!used.has(base)) return base;
    let suffix = 2;
    while (used.has(`${base}.${suffix}`)) suffix += 1;
    return `${base}.${suffix}`;
  }
}
