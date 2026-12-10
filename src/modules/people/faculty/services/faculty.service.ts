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

@Injectable()
export class FacultyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly roleService: RoleService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  async create(dto: CreateFacultyDto): Promise<FacultyDetail> {
    const facultyRole = await this.roleService.findByName(ROLES.FACULTY);
    const [defaultPassword, automaticNumbers, numberPrefix, changePassword] = await Promise.all([
      this.systemSettings.getValue<string>(SETTING_KEYS.facultyPassword),
      this.systemSettings.getValue<boolean>(SETTING_KEYS.autoEmployeeNumber),
      this.systemSettings.getValue<string>(SETTING_KEYS.employeePrefix),
      this.systemSettings.getValue<boolean>(SETTING_KEYS.firstPasswordChange),
    ]);
    if (!dto.password && !defaultPassword) {
      throw new BadRequestException(
        'Configure a default faculty password in System Settings when no password is provided',
      );
    }
    if (!dto.employeeNumber && !automaticNumbers) {
      throw new BadRequestException('Employee number is required while automatic employee number generation is disabled');
    }

    return this.prisma.$transaction(async (tx) => {
      let employeeNumber = dto.employeeNumber?.trim();
      if (!employeeNumber && automaticNumbers) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-number:${numberPrefix}`}))`;
        const existingNumbers = await tx.faculty.findMany({ where: { employeeNumber: { startsWith: numberPrefix } }, select: { employeeNumber: true } });
        const maxSequence = existingNumbers.reduce((max, item) => {
          const suffix = item.employeeNumber.slice(numberPrefix.length);
          return /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
        }, 0);
        employeeNumber = `${numberPrefix}${String(maxSequence + 1).padStart(4, '0')}`;
      }
      const normalizedEmployeeNumber = employeeNumber!.toUpperCase();
      const normalizedUsername = (
      dto.username || normalizedEmployeeNumber
      ).toLowerCase();

      // 1. Check for existing records
      const [existingFaculty, existingUser] = await Promise.all([
        tx.faculty.findFirst({
          where: {
            OR: [
              { employeeNumber: normalizedEmployeeNumber },
              ...(dto.cnic ? [{ cnic: dto.cnic }] : []),
            ],
          },
        }),
        tx.user.findUnique({
          where: {
            username: normalizedUsername,
          },
        }),
      ]);

      if (existingFaculty?.employeeNumber === normalizedEmployeeNumber) {
        throw new ConflictException(
          `Faculty with employee number ${normalizedEmployeeNumber} already exists`,
        );
      }

      if (existingFaculty?.cnic === dto.cnic) {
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
          password: dto.password || defaultPassword!,
          roleId: facultyRole.id,
          mustChangePassword: changePassword,
        },
        tx,
      );
      // 3. Create faculty
      const faculty = await tx.faculty.create({
        data: {
          userId: user.id,
          employeeNumber: normalizedEmployeeNumber,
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
        { employeeNumber: { contains: search, mode: 'insensitive' } },
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { cnic: { contains: search, mode: 'insensitive' } },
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
          employeeNumber: true,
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
      data: data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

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
            employeeNumber: true,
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
}
