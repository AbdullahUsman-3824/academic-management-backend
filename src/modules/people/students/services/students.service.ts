import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { UserService } from '../../../user/user.service';
import { RoleService } from '../../../user/role/role.service';
import { StudentAcademicRecordService } from '../../../academic/services/student-academic-record.service';
import { CreateStudentDto } from '../dto/create-student.dto';
import { UpdateStudentDto } from '../dto/update-student.dto';
import { UpdateStudentStatusDto } from '../dto/update-student-status.dto';
import { QueryStudentsDto } from '../dto/query-students.dto';
import { QueryStudentMarksDto } from '../dto/query-student-marks.dto';
import { StudentStatus } from '../enums/student-status.enum';
import { ROLES } from '../../../../common/constants/roles';
import {
  CourseEnrollmentStatus,
  ResultStatus,
  ScholarshipScope,
  ScholarshipStatus,
} from '../../../../generated/prisma/enums';
import type {
  StudentDetail,
  StudentListItem,
  PaginatedStudents,
  StudentCourseOption,
  StudentCourseDetails,
  StudentSemesterResult,
  StudentAcademicHistory,
  AcademicHistoryCourse,
  AcademicHistorySemester,
} from '../types/student.types';
import {
  Prisma,
  StudentAcademicRecordStatus,
} from '../../../../generated/prisma/client';
import type { CellValue } from 'exceljs';
import ExcelJS from 'exceljs';
import { SystemSettingsService } from '../../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../../system-settings/settings.registry';
import { buildStudentBulkTemplate } from './student-bulk-template.builder';

const latestRecordSelect = {
  orderBy: { academicSession: { startDate: 'desc' } },
  take: 1,
  select: {
    semester: { select: { number: true } },
    section: { select: { name: true } },
    academicSession: { select: { name: true } },
  },
} satisfies Prisma.Student$academicRecordsArgs;

const listInclude = {
  batch: { select: { id: true, name: true } },
  academicRecords: latestRecordSelect,
} satisfies Prisma.StudentInclude;

const detailInclude = {
  ...listInclude,
  user: {
    select: { id: true, username: true, status: true, lastLoginAt: true },
  },
} satisfies Prisma.StudentInclude;

type StudentListRow = Prisma.StudentGetPayload<{ include: typeof listInclude }>;
type StudentDetailRow = Prisma.StudentGetPayload<{
  include: typeof detailInclude;
}>;

function normalizeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_, separator: string, letter: string) =>
      separator + letter.toUpperCase(),
    );
}

@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly roleService: RoleService,
    private readonly studentAcademicRecordService: StudentAcademicRecordService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  // ── Enroll one student ────────────────────────────────────────────────────

  async create(dto: CreateStudentDto, actorId?: string) {
    const studentRole = await this.roleService.findByName(ROLES.STUDENT);
    const defaultPassword = await this.systemSettings.getValue<string>(
      SETTING_KEYS.studentPassword,
    );
    if (!defaultPassword) {
      throw new BadRequestException(
        'Configure a default student password in System Settings before creating students',
      );
    }

    return this.prisma.$transaction(
      async (tx) => {
        // 1. Existence checks inside the transaction
        const [batch, existingStudent, existingUser] = await Promise.all([
          tx.batch.findUnique({ where: { id: dto.batchId } }),
          tx.student.findFirst({
            where: {
              OR: [
                { stdRegNumber: dto.stdRegNumber },
                ...(dto.cnic ? [{ cnic: dto.cnic }] : []),
              ],
            },
          }),
          tx.user.findUnique({ where: { username: dto.stdRegNumber } }),
        ]);
        if (!batch) throw new NotFoundException('Batch not found');
        if (existingStudent?.stdRegNumber === dto.stdRegNumber)
          throw new ConflictException(
            'Student registration number already exists',
          );
        if (existingStudent?.cnic === dto.cnic)
          throw new ConflictException('CNIC already exists');
        if (existingUser)
          throw new ConflictException('Username already exists');

        // 2. Create user
        const user = await this.userService.create(
          {
            username: dto.stdRegNumber.toLowerCase(),
            password: defaultPassword,
            roleId: studentRole.id,
            mustChangePassword: await this.systemSettings.getValue<boolean>(
              SETTING_KEYS.firstPasswordChange,
              tx,
            ),
          },
          tx,
        );

        // 3. Create student
        const student = await tx.student.create({
          data: {
            userId: user.id,
            batchId: dto.batchId,
            stdRegNumber: dto.stdRegNumber.toUpperCase(),
            firstName: normalizeName(dto.firstName),
            middleName: dto.middleName
              ? normalizeName(dto.middleName)
              : undefined,
            lastName: dto.lastName ? normalizeName(dto.lastName) : undefined,
            email: dto.email?.toLowerCase(),
            dateOfBirth: dto.dateOfBirth
              ? new Date(dto.dateOfBirth)
              : undefined,
            gender: dto.gender,
            cnic: dto.cnic,
            profileImageUrl: dto.profileImageUrl,
            phone: dto.phone,
            address: dto.address,
            city: dto.city ? normalizeName(dto.city) : undefined,
            guardianName: dto.guardianName
              ? normalizeName(dto.guardianName)
              : undefined,
            guardianRelation: dto.guardianRelation,
            guardianPhone: dto.guardianPhone,
            guardianCnic: dto.guardianCnic,
            admissionDate: dto.admissionDate
              ? new Date(dto.admissionDate)
              : new Date(),
            status: StudentStatus.ACTIVE,
          },
          include: {
            batch: { select: { id: true, name: true } },
            user: { select: { id: true, username: true } },
          },
        });

        // 4. Create academic record for student
        await this.studentAcademicRecordService.createRecord(
          {
            studentId: student.id,
            batchId: dto.batchId,
            academicSessionId: dto.academicSessionId,
            semesterNumber: dto.semesterNumber,
            sectionId: dto.sectionId,
          },
          tx,
        );

        // 5. Optional concession granted at registration. It is recurring, so
        // every future fee assignment for this student picks it up.
        if (
          dto.scholarshipType &&
          dto.scholarshipValue != null &&
          dto.scholarshipValue > 0
        ) {
          if (
            dto.scholarshipType === 'PERCENTAGE' &&
            dto.scholarshipValue > 100
          ) {
            throw new BadRequestException(
              'A percentage scholarship cannot exceed 100%',
            );
          }
          const title =
            dto.scholarshipTitle?.trim() ||
            (dto.scholarshipType === 'PERCENTAGE'
              ? `${dto.scholarshipValue}% concession`
              : `PKR ${dto.scholarshipValue.toLocaleString('en-PK')} concession`);
          await tx.scholarship.create({
            data: {
              studentId: student.id,
              title,
              type: dto.scholarshipType,
              value: dto.scholarshipValue,
              scope: ScholarshipScope.ALL_COMPONENTS,
              recurring: true,
              status: ScholarshipStatus.ACTIVE,
              reason: dto.scholarshipReason?.trim() || null,
              approvedById: actorId ?? null,
            },
          });
        }

        return {
          id: student.id,
          message: 'Student enrolled successfully',
          createdAt: student.createdAt,
        };
      },
      {
        maxWait: 10000,
        timeout: 30000,
      },
    );
  }

  // ── List ──────────────────────────────────────────────────────────────────

  async list(query: QueryStudentsDto): Promise<PaginatedStudents> {
    const page = query.page ?? 1;
    const limit = Math.min(Math.max(1, query.limit ?? 20), 100);
    const skip = (page - 1) * limit;

    const search = query.search?.trim();
    const hasSearch = !!search && search.length >= 2;

    const where: Prisma.StudentWhereInput = {
      ...(query.status && { status: query.status }),
      ...(query.batchId && { batchId: query.batchId }),
      ...(query.sectionId && {
        academicRecords: { some: { sectionId: query.sectionId } },
      }),
      ...(query.semesterId && {
        academicRecords: { some: { semesterId: query.semesterId } },
      }),
      ...(hasSearch && {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } },
          { middleName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { stdRegNumber: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          {
            user: {
              is: {
                username: { contains: search, mode: 'insensitive' },
              },
            },
          },
        ],
      }),
    };

    // Parallel instead of transaction (thoda faster)
    const [rows, total] = await Promise.all([
      this.prisma.student.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: listInclude,
      }),
      this.prisma.student.count({ where }),
    ]);

    return {
      data: rows.map((s) => this.toListItem(s)),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async listOptions() {
    const students = await this.prisma.student.findMany({
      select: {
        id: true,
        firstName: true,
        middleName: true,
        lastName: true,
        stdRegNumber: true,
      },
      orderBy: [{ stdRegNumber: 'asc' }, { id: 'asc' }],
    });

    return students.map((student) => ({
      id: student.id,
      name: [student.firstName, student.middleName, student.lastName]
        .filter(Boolean)
        .join(' '),
      regNumber: student.stdRegNumber,
    }));
  }

  // ── Detail ────────────────────────────────────────────────────────────────

  async findOne(id: string): Promise<StudentDetail> {
    const student = await this.prisma.student.findUnique({
      where: { id },
      include: detailInclude,
    });

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    return this.toDetail(student);
  }

  // ── Academic history (admin view: every semester, newest first) ───────────

  async getAcademicHistory(id: string): Promise<StudentAcademicHistory> {
    const student = await this.prisma.student.findUnique({
      where: { id },
      select: {
        id: true,
        stdRegNumber: true,
        firstName: true,
        middleName: true,
        lastName: true,
        batch: { select: { name: true } },
      },
    });

    if (!student) throw new NotFoundException('Student not found');

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: { studentId: id },
      orderBy: [
        { academicSession: { startDate: 'desc' } },
        { semester: { number: 'desc' } },
      ],
      select: {
        id: true,
        status: true,
        semester: { select: { number: true } },
        section: { select: { name: true } },
        academicSession: { select: { name: true } },
        courseEnrollments: {
          select: {
            id: true,
            status: true,
            attemptNumber: true,
            courseResult: {
              select: { result: true, status: true },
            },
            allocation: {
              select: {
                batchCourseAssignment: {
                  select: {
                    course: {
                      select: { code: true, name: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const semesters = records.map<AcademicHistorySemester>((record) => {
      const courses = [...record.courseEnrollments]
        .sort((left, right) =>
          left.allocation.batchCourseAssignment.course.code.localeCompare(
            right.allocation.batchCourseAssignment.course.code,
          ),
        )
        .map<AcademicHistoryCourse>((enrollment) => {
          const course = enrollment.allocation.batchCourseAssignment.course;

          return {
            enrollmentId: enrollment.id,
            courseCode: course.code,
            courseName: course.name,
            attemptNumber: enrollment.attemptNumber,
            enrollmentStatus: enrollment.status,
            result: enrollment.courseResult?.result ?? null,
            resultStatus: enrollment.courseResult?.status ?? null,
          };
        });

      const countStatus = (status: CourseEnrollmentStatus) =>
        courses.filter((course) => course.enrollmentStatus === status).length;

      return {
        academicRecordId: record.id,
        academicSession: record.academicSession.name,
        semesterNumber: record.semester.number,
        section: record.section.name,
        recordStatus: record.status,
        courses,
        summary: {
          totalCourses: courses.length,
          completed: countStatus(CourseEnrollmentStatus.COMPLETED),
          failed: countStatus(CourseEnrollmentStatus.FAILED),
          reappeared: countStatus(CourseEnrollmentStatus.REAPPEAR),
          dropped: countStatus(CourseEnrollmentStatus.DROPPED),
          inProgress: countStatus(CourseEnrollmentStatus.ENROLLED),
        },
      };
    });

    return {
      student: {
        id: student.id,
        stdRegNumber: student.stdRegNumber,
        fullName: [student.firstName, student.middleName, student.lastName]
          .filter(Boolean)
          .join(' '),
        batchName: student.batch?.name ?? null,
      },
      semesters,
    };
  }

  // ── Update profile ────────────────────────────────────────────────────────

  async update(id: string, dto: UpdateStudentDto): Promise<StudentDetail> {
    return await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.student.findUnique({
          where: { id },
          select: { id: true, cnic: true },
        });
        if (!existing) throw new NotFoundException('Student not found');

        if (dto.batchId) {
          const batch = await tx.batch.findUnique({
            where: { id: dto.batchId },
          });
          if (!batch) throw new NotFoundException('Batch not found');
        }

        if (dto.cnic && dto.cnic !== existing.cnic) {
          const conflict = await tx.student.findFirst({
            where: { cnic: dto.cnic, id: { not: id } },
            select: { id: true },
          });
          if (conflict) throw new ConflictException('CNIC already exists');
        }
        const student = await tx.student.update({
          where: { id },
          data: {
            ...(dto.batchId !== undefined && { batchId: dto.batchId }),
            ...(dto.firstName !== undefined && { firstName: dto.firstName }),
            ...(dto.middleName !== undefined && { middleName: dto.middleName }),
            ...(dto.lastName !== undefined && { lastName: dto.lastName }),
            ...(dto.email !== undefined && { email: dto.email }),
            ...(dto.dateOfBirth !== undefined && {
              dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null,
            }),
            ...(dto.gender !== undefined && { gender: dto.gender }),
            ...(dto.cnic !== undefined && { cnic: dto.cnic }),
            ...(dto.profileImageUrl !== undefined && {
              profileImageUrl: dto.profileImageUrl,
            }),
            ...(dto.phone !== undefined && { phone: dto.phone }),
            ...(dto.address !== undefined && { address: dto.address }),
            ...(dto.city !== undefined && { city: dto.city }),
            ...(dto.guardianName !== undefined && {
              guardianName: dto.guardianName,
            }),
            ...(dto.guardianRelation !== undefined && {
              guardianRelation: dto.guardianRelation,
            }),
            ...(dto.guardianPhone !== undefined && {
              guardianPhone: dto.guardianPhone,
            }),
            ...(dto.guardianCnic !== undefined && {
              guardianCnic: dto.guardianCnic,
            }),
            ...(dto.admissionDate !== undefined && {
              admissionDate: new Date(dto.admissionDate),
            }),
          },
          include: detailInclude,
        });
        return this.toDetail(student);
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  // ── Status only ───────────────────────────────────────────────────────────

  async updateStatus(id: string, dto: UpdateStudentStatusDto) {
    await this.ensureExists(id);

    const student = await this.prisma.student.update({
      where: { id },
      data: { status: dto.status },
      select: { id: true, status: true, updatedAt: true },
    });

    return student;
  }

  // ── Bulk Enrollment ─────────────────────────────────────────────────────────

  async bulkCreate(
    file: {
      buffer: Buffer;
      size: number;
      mimetype: string;
      originalname: string;
    },
    dryRun = false,
  ): Promise<{
    totalRows: number;
    successCount: number;
    failedCount: number;
    errors: Array<{
      row: number;
      stdRegNumber: string | null;
      errors: string[];
    }>;
  }> {
    if (!file?.buffer) {
      throw new BadRequestException('File is required');
    }

    const isXlsx =
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.originalname.toLowerCase().endsWith('.xlsx');

    if (!isXlsx) {
      throw new BadRequestException('Only .xlsx files are supported');
    }

    if (file.size > 5 * 1024 * 1024) {
      throw new BadRequestException('File size must be less than 5 MB');
    }

    const workbook = new ExcelJS.Workbook();

    // Force a plain Buffer and silence the type mismatch
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    await workbook.xlsx.load(Buffer.from(file.buffer) as any);

    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      throw new BadRequestException('Excel file is empty');
    }

    // Header mapping
    const headers: Record<string, number> = {};
    const headerRow = worksheet.getRow(1);

    headerRow.eachCell((cell, colNumber) => {
      const key =
        cellToString(cell.value)
          ?.toLowerCase()
          .replace(/[^a-z0-9]/g, '') ?? '';
      if (key) headers[key] = colNumber;
    });

    const hasRegistrationHeader =
      headers['stdregnumber'] || headers['registrationnumber'];
    for (const [label, present] of [
      ['Registration Number', hasRegistrationHeader],
      ['First Name', headers['firstname']],
    ] as const) {
      if (!present) {
        throw new BadRequestException(`Missing required column: ${label}`);
      }
    }

    // Pre-load once
    const studentRole = await this.roleService.findByName(ROLES.STUDENT);
    const defaultPassword = await this.systemSettings.getValue<string>(
      SETTING_KEYS.studentPassword,
    );
    if (!defaultPassword) {
      throw new BadRequestException(
        'Configure a default student password in System Settings before importing students',
      );
    }

    const allBatches = await this.prisma.batch.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true },
    });
    const batchByName = new Map(
      allBatches.map((b) => [b.name.toLowerCase().trim(), b.id]),
    );
    const batchById = new Set(allBatches.map((b) => b.id));
    const allSessions = await this.prisma.academicSession.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true },
    });
    const sessionByName = new Map(
      allSessions.map((session) => [
        session.name.toLowerCase().trim(),
        session.id,
      ]),
    );
    const sessionById = new Set(allSessions.map((session) => session.id));

    const errors: Array<{
      row: number;
      stdRegNumber: string | null;
      errors: string[];
    }> = [];
    let successCount = 0;
    let totalRows = 0;

    // Safe extractor – no `any`, no unsafe member access
    function cellToString(val: CellValue): string | null {
      if (val === null || val === undefined) return null;

      if (
        typeof val === 'string' ||
        typeof val === 'number' ||
        typeof val === 'boolean'
      ) {
        const str = String(val).trim();
        return str || null;
      }

      if (typeof val === 'object') {
        // Rich text
        if ('text' in val && typeof val.text === 'string') {
          const str = val.text.trim();
          return str || null;
        }
        // Formula result
        if ('result' in val) {
          const result = val.result;
          if (
            typeof result === 'string' ||
            typeof result === 'number' ||
            typeof result === 'boolean'
          ) {
            const str = String(result).trim();
            return str || null;
          }
        }
        // Date
        if (val instanceof Date) {
          return val.toISOString();
        }
      }

      return null;
    }

    function parseBulkDate(value: string | null): Date | null {
      if (!value) return null;
      const dmy = /^(\d{2})-(\d{2})-(\d{2})$/.exec(value);
      if (dmy) {
        const day = Number(dmy[1]);
        const month = Number(dmy[2]);
        const year = 2000 + Number(dmy[3]);
        const date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year &&
          date.getUTCMonth() === month - 1 &&
          date.getUTCDate() === day
          ? date
          : null;
      }

      // Continue accepting ISO dates from older templates.
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const date = new Date(`${value}T00:00:00.000Z`);
        return !Number.isNaN(date.getTime()) &&
          date.toISOString().slice(0, 10) === value
          ? date
          : null;
      }
      return null;
    }

    for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
      const row = worksheet.getRow(rowNumber);

      // Safe empty check
      const selectionHeaders = new Set([
        'batch',
        'batchname',
        'batchid',
        'academicsession',
        'academicsessionname',
        'academicsessionid',
        'semester',
        'semesternumber',
      ]);
      const isEmpty = Object.entries(headers)
        .filter(([header]) => !selectionHeaders.has(header))
        .every(
          ([, column]) => cellToString(row.getCell(column).value) === null,
        );
      if (isEmpty) continue;

      totalRows++;

      const getValue = (header: string): string | null => {
        const col = headers[header];
        if (!col) return null;
        return cellToString(row.getCell(col).value);
      };

      const stdRegNumber =
        getValue('stdregnumber') ?? getValue('registrationnumber');
      const firstName = getValue('firstname');
      const batchName = getValue('batch') ?? getValue('batchname');
      const batchIdRaw = getValue('batchid');
      const academicSessionName =
        getValue('academicsession') ?? getValue('academicsessionname');
      const academicSessionIdRaw = getValue('academicsessionid');
      const semesterRaw = getValue('semester') ?? getValue('semesternumber');
      const middleName = getValue('middlename');
      const lastName = getValue('lastname');
      const email = getValue('email');
      const dateOfBirth =
        getValue('dateofbirth') ??
        getValue('dateofbirthddmmyy') ??
        getValue('dateofbirthyyyymmdd');
      const gender = getValue('gender');
      const cnic = getValue('cnic');
      const phone = getValue('phone');
      const address = getValue('address');
      const city = getValue('city');
      const guardianName = getValue('guardianname');
      const guardianRelation = getValue('guardianrelation');
      const guardianPhone = getValue('guardianphone');
      const guardianCnic = getValue('guardiancnic');
      const admissionDate =
        getValue('admissiondate') ??
        getValue('admissiondateddmmyy') ??
        getValue('admissiondateyyyymmdd');

      const rowErrors: string[] = [];

      if (!stdRegNumber) rowErrors.push('stdRegNumber is required');
      if (!firstName) rowErrors.push('firstName is required');
      const dateOfBirthDate = parseBulkDate(dateOfBirth);
      const admissionDateValue = parseBulkDate(admissionDate);
      if (dateOfBirth && !dateOfBirthDate) {
        rowErrors.push('Date of Birth must use DD-MM-YY format');
      }
      if (admissionDate && !admissionDateValue) {
        rowErrors.push('Admission Date must use DD-MM-YY format');
      }

      let batchId: string | null = null;

      if (batchIdRaw) {
        if (!batchById.has(batchIdRaw)) {
          rowErrors.push('Batch not found');
        } else {
          batchId = batchIdRaw;
        }
      } else if (batchName) {
        const found = batchByName.get(batchName.toLowerCase());
        if (!found) {
          rowErrors.push('Batch not found');
        } else {
          batchId = found;
        }
      } else {
        rowErrors.push('Batch is required');
      }

      let academicSessionId: string | null = null;
      if (academicSessionIdRaw) {
        if (!sessionById.has(academicSessionIdRaw))
          rowErrors.push('Academic session not found or is not active');
        else academicSessionId = academicSessionIdRaw;
      } else if (academicSessionName) {
        const found = sessionByName.get(
          academicSessionName.toLowerCase().trim(),
        );
        if (!found)
          rowErrors.push('Academic session not found or is not active');
        else academicSessionId = found;
      } else {
        rowErrors.push('Academic session is required');
      }

      const semesterNumber = semesterRaw ? Number(semesterRaw) : 1;
      if (
        !Number.isInteger(semesterNumber) ||
        semesterNumber < 1 ||
        semesterNumber > 12
      ) {
        rowErrors.push('Semester must be a whole number from 1 to 12');
      }

      if (
        gender &&
        !['male', 'female', 'other'].includes(gender.toLowerCase())
      ) {
        rowErrors.push('Invalid gender value');
      }

      if (rowErrors.length > 0) {
        errors.push({ row: rowNumber, stdRegNumber, errors: rowErrors });
        continue;
      }

      // Dry-run
      if (dryRun) {
        const existing = await this.prisma.student.findFirst({
          where: {
            OR: [{ stdRegNumber: stdRegNumber! }, ...(cnic ? [{ cnic }] : [])],
          },
        });

        if (existing?.stdRegNumber === stdRegNumber) {
          errors.push({
            row: rowNumber,
            stdRegNumber,
            errors: ['Student registration number already exists'],
          });
        } else if (cnic && existing?.cnic === cnic) {
          errors.push({
            row: rowNumber,
            stdRegNumber,
            errors: ['CNIC already exists'],
          });
        } else {
          successCount++;
        }
        continue;
      }

      // Real create
      try {
        await this.prisma.$transaction(async (tx) => {
          const [existingStudent, existingUser] = await Promise.all([
            tx.student.findFirst({
              where: {
                OR: [
                  { stdRegNumber: stdRegNumber! },
                  ...(cnic ? [{ cnic }] : []),
                ],
              },
            }),
            tx.user.findUnique({ where: { username: stdRegNumber! } }),
          ]);
          if (existingStudent?.stdRegNumber === stdRegNumber) {
            throw new ConflictException(
              'Student registration number already exists',
            );
          }
          if (cnic && existingStudent?.cnic === cnic) {
            throw new ConflictException('CNIC already exists');
          }
          if (existingUser) {
            throw new ConflictException('Username already exists');
          }

          const user = await this.userService.create(
            {
              username: stdRegNumber!,
              password: defaultPassword,
              roleId: studentRole.id,
              mustChangePassword: await this.systemSettings.getValue<boolean>(
                SETTING_KEYS.firstPasswordChange,
                tx,
              ),
            },
            tx,
          );

          const student = await tx.student.create({
            data: {
              userId: user.id,
              batchId: batchId!,
              stdRegNumber: stdRegNumber!,
              firstName: normalizeName(firstName!),
              middleName: middleName ? normalizeName(middleName) : undefined,
              lastName: lastName ? normalizeName(lastName) : undefined,
              email: email?.toLowerCase(),
              dateOfBirth: dateOfBirthDate ?? undefined,
              gender: gender
                ? (gender.toLowerCase() as 'male' | 'female' | 'other')
                : undefined,
              cnic: cnic ?? undefined,
              phone: phone ?? undefined,
              address: address ?? undefined,
              city: city ? normalizeName(city) : undefined,
              guardianName: guardianName
                ? normalizeName(guardianName)
                : undefined,
              guardianRelation: guardianRelation ?? undefined,
              guardianPhone: guardianPhone ?? undefined,
              guardianCnic: guardianCnic ?? undefined,
              admissionDate: admissionDateValue ?? new Date(),
              status: StudentStatus.ACTIVE,
            },
          });
          await this.studentAcademicRecordService.createRecord(
            {
              studentId: student.id,
              batchId: batchId!,
              academicSessionId: academicSessionId!,
              semesterNumber,
            },
            tx,
          );
        });

        successCount++;
      } catch (err: unknown) {
        const message =
          err instanceof ConflictException || err instanceof NotFoundException
            ? err.message
            : 'Unexpected error while creating student';

        errors.push({
          row: rowNumber,
          stdRegNumber,
          errors: [message],
        });
      }
    }

    return {
      totalRows,
      successCount,
      failedCount: errors.length,
      errors,
    };
  }

  // ── Download Template ───────────────────────────────────────────────────────

  async getBulkTemplate(): Promise<Buffer> {
    const [batches, sessions] = await Promise.all([
      this.prisma.batch.findMany({
        where: { status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, name: true },
      }),
      this.prisma.academicSession.findMany({
        where: { status: 'ACTIVE' },
        orderBy: { startDate: 'desc' },
        select: { id: true, name: true },
      }),
    ]);
    return buildStudentBulkTemplate({
      batches,
      sessions,
      defaultBatchId: batches[0]?.id,
      activeSessionId: sessions[0]?.id,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STUDENT SELF-SERVICE METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  // GET /students/me
  async getMe(userId: string) {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: {
        id: true,
        stdRegNumber: true,
        firstName: true,
        middleName: true,
        lastName: true,
        profileImageUrl: true,
        academicRecords: {
          orderBy: { academicSession: { startDate: 'desc' } },
          take: 1,
          select: {
            semester: { select: { number: true } },
            section: { select: { name: true } },
          },
        },
      },
    });

    if (!student) {
      throw new NotFoundException('Student profile not found');
    }

    const record = student.academicRecords[0];

    return {
      id: student.id,
      stdRegNumber: student.stdRegNumber,
      fullName: [student.firstName, student.middleName, student.lastName]
        .filter(Boolean)
        .join(' '),
      profileImageUrl: student.profileImageUrl,
      currentSemester: record?.semester.number ?? null,
      currentSection: record?.section?.name ?? null,
    };
  }

  // GET /students/me/dashboard
  async getMyDashboard(userId: string) {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: {
        id: true,
        academicRecords: {
          orderBy: {
            academicSession: { startDate: 'desc' },
          },
          take: 1,
          select: {
            id: true,
            semester: { select: { number: true } },
            academicSessionId: true,
            sectionId: true,
          },
        },
      },
    });

    if (!student) {
      throw new NotFoundException('Student profile not found');
    }

    const currentRecord = student.academicRecords[0];

    // Keep placeholders until their models/queries are implemented.
    const [courses, recentAssessments, announcements] = await Promise.all([
      currentRecord
        ? this.getStudentCourses(currentRecord.id)
        : Promise.resolve([]),
      Promise.resolve([]),
      Promise.resolve([]),
    ]);

    return {
      studentId: student.id,
      currentSemester: currentRecord?.semester.number ?? null,
      courses,
      recentAssessments,
      announcements,
      // fee: will be added later
    };
  }

  // GET /students/me/course-options
  async getMyCourseOptions(userId: string) {
    const currentRecord = await this.prisma.studentAcademicRecord.findFirst({
      where: {
        student: {
          userId,
        },
        status: StudentAcademicRecordStatus.ENROLLED,
      },
      orderBy: {
        academicSession: {
          startDate: 'desc',
        },
      },
      select: {
        id: true,
      },
    });

    if (!currentRecord) {
      throw new NotFoundException('No active academic record found');
    }

    return this.getStudentCourseOptions(currentRecord.id);
  }

  // GET /students/me/marks
  async getMyMarks(userId: string, query: QueryStudentMarksDto) {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: { id: true },
    });

    if (!student) {
      throw new NotFoundException('Student profile not found');
    }

    const where: Prisma.StudentMarkWhereInput = {
      courseEnrollment: {
        studentAcademicRecord: { studentId: student.id },
      },
      ...(query.courseId || query.category
        ? {
            assessment: {
              ...(query.courseId
                ? {
                    courseAllocation: {
                      batchCourseAssignment: { courseId: query.courseId },
                    },
                  }
                : {}),
              ...(query.category
                ? {
                    assessmentCategory: {
                      name: query.category,
                    },
                  }
                : {}),
            },
          }
        : {}),
    };

    const marks = await this.prisma.studentMark.findMany({
      where,
      include: {
        assessment: {
          include: {
            courseAllocation: {
              include: {
                batchCourseAssignment: {
                  include: { course: { select: { code: true, name: true } } },
                },
              },
            },
            assessmentCategory: true,
          },
        },
      },
    });

    return marks.map((mark) => ({
      id: mark.id,
      assessment: mark.assessment.title,
      marks: {
        total: mark.assessment.totalMarks.toNumber(),
        obtained: mark.marksObtained.toNumber(),
      },
      course: {
        code: mark.assessment.courseAllocation.batchCourseAssignment.course
          .code,
        name: mark.assessment.courseAllocation.batchCourseAssignment.course
          .name,
      },
    }));
  }

  // GET /students/me/results
  // Only finalized course results are exposed; draft results stay internal to
  // the results office. Grouped per semester, newest session first.
  async getMyResults(userId: string): Promise<StudentSemesterResult[]> {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      select: { id: true },
    });

    if (!student) {
      throw new NotFoundException('Student profile not found');
    }

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: { studentId: student.id },
      orderBy: [
        { academicSession: { startDate: 'desc' } },
        { semester: { number: 'desc' } },
      ],
      select: {
        semester: { select: { number: true } },
        academicSession: { select: { name: true } },
        courseEnrollments: {
          where: {
            status: { not: CourseEnrollmentStatus.DROPPED },
            courseResult: {
              is: { status: ResultStatus.FINALIZED },
            },
          },
          select: {
            id: true,
            courseResult: {
              select: { result: true, finalizedAt: true },
            },
            allocation: {
              select: {
                batchCourseAssignment: {
                  select: {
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
    });

    return records
      .filter((record) => record.courseEnrollments.length > 0)
      .map((record) => {
        const courses = [...record.courseEnrollments]
          .sort((left, right) =>
            left.allocation.batchCourseAssignment.course.code.localeCompare(
              right.allocation.batchCourseAssignment.course.code,
            ),
          )
          .map((enrollment) => {
            const course = enrollment.allocation.batchCourseAssignment.course;
            return {
              enrollmentId: enrollment.id,
              courseCode: course.code,
              courseName: course.name,
              creditHours: course.creditHours,
              result: enrollment.courseResult!.result!,
              finalizedAt: enrollment.courseResult!.finalizedAt,
            };
          });

        const passed = courses.filter((c) => c.result === 'PASS').length;

        return {
          semesterNumber: record.semester.number,
          sessionName: record.academicSession.name,
          finalizedAt:
            courses.reduce<Date | null>(
              (latest, course) =>
                course.finalizedAt && (!latest || course.finalizedAt > latest)
                  ? course.finalizedAt
                  : latest,
              null,
            ) ?? null,
          courses,
          summary: {
            totalCourses: courses.length,
            passed,
            failed: courses.length - passed,
            creditHours: courses.reduce(
              (sum, course) => sum + course.creditHours,
              0,
            ),
          },
        };
      });
  }

  // GET /students/me/profile
  async getMyProfile(userId: string): Promise<StudentDetail> {
    const student = await this.prisma.student.findUnique({
      where: { userId },
      include: detailInclude,
    });

    if (!student) {
      throw new NotFoundException('Student profile not found');
    }

    return this.toDetail(student);
  }

  // ── Private Helpers ───────────────────────────────────────

  private toListItem(s: StudentListRow): StudentListItem {
    const record = s.academicRecords[0];

    return {
      id: s.id,
      stdRegNumber: s.stdRegNumber,
      fullName: [s.firstName, s.middleName, s.lastName]
        .filter(Boolean)
        .join(' '),
      email: s.email,
      phone: s.phone,
      batchName: s.batch?.name ?? null,
      currentSemester: record?.semester.number ?? null,
      currentSection: record?.section.name ?? null,
      status: s.status as StudentStatus,
      admissionDate: s.admissionDate,
    };
  }

  private toDetail(s: StudentDetailRow): StudentDetail {
    return {
      ...this.toListItem(s),
      gender: s.gender,
      dateOfBirth: s.dateOfBirth,
      cnic: s.cnic,
      profileImageUrl: s.profileImageUrl,
      address: s.address,
      city: s.city,
      guardianName: s.guardianName,
      guardianRelation: s.guardianRelation,
      guardianPhone: s.guardianPhone,
      guardianCnic: s.guardianCnic,
      userId: s.user.id,
      username: s.user.username,
      accountStatus: s.user.status,
      lastLoginAt: s.user.lastLoginAt,
      currentAcademicSession:
        s.academicRecords[0]?.academicSession.name ?? null,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  private async ensureExists(id: string) {
    const exists = await this.prisma.student.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Student not found');
  }

  private async getStudentCourses(
    studentAcademicRecordId: string,
  ): Promise<StudentCourseDetails[]> {
    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        studentAcademicRecordId,
        status: CourseEnrollmentStatus.ENROLLED,
      },
      select: {
        allocation: {
          select: {
            batchCourseAssignment: {
              select: {
                course: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    creditHours: true,
                  },
                },
              },
            },
            faculty: {
              select: {
                firstName: true,
                middleName: true,
                lastName: true,
                designation: true,
              },
            },
          },
        },
      },
      orderBy: {
        enrolledAt: 'desc',
      },
    });

    return enrollments.map(({ allocation }) => {
      const course = allocation.batchCourseAssignment.course;
      const faculty = allocation?.faculty;

      const facultyName = faculty
        ? [
            faculty.designation,
            faculty.firstName,
            faculty.middleName,
            faculty.lastName,
          ]
            .filter((part): part is string => Boolean(part))
            .join(' ')
        : null;

      return {
        id: course.id,
        code: course.code,
        name: course.name,
        creditHours: course.creditHours,
        facultyName,
      };
    });
  }

  private async getStudentCourseOptions(
    studentAcademicRecordId: string,
  ): Promise<StudentCourseOption[]> {
    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        studentAcademicRecordId,
        status: CourseEnrollmentStatus.ENROLLED,
      },
      select: {
        allocation: {
          select: {
            batchCourseAssignment: {
              select: {
                course: { select: { id: true, code: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: {
        enrolledAt: 'desc',
      },
    });

    return enrollments.map(({ allocation }) => ({
      id: allocation.batchCourseAssignment.course.id,
      code: allocation.batchCourseAssignment.course.code,
      name: allocation.batchCourseAssignment.course.name,
    }));
  }
}
