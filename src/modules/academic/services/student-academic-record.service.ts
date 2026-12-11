import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { SectionService } from './section.service';
import { EnrollmentsService } from '../../courses-management/enrollments/services/enrollments.service';
import {
  Prisma,
  AcademicSessionStatus,
  CourseAllocationStatus,
  BatchStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/client';

type Db = Prisma.TransactionClient;

export interface CreateStudentAcademicRecordDto {
  studentId: string;
  batchId: string;
  academicSessionId?: string | null; // optional
  semesterNumber?: number | null; // optional → defaults to 1
  sectionId?: string | null; // optional → auto-balance
}

@Injectable()
export class StudentAcademicRecordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sectionService: SectionService,
    private readonly enrollmentsService: EnrollmentsService,
  ) {}

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  // Create academic record for a student
  async createRecord(
    dto: CreateStudentAcademicRecordDto,
    client: Db = this.prisma,
  ) {
    const { studentId, sectionId } = dto;

    let academicSessionId = dto.academicSessionId;
    const semesterNumber = dto.semesterNumber ?? 1;

    // ── Basic validations ──────────────────────
    if (semesterNumber < 1 || semesterNumber > 12) {
      throw new BadRequestException('semesterNumber must be between 1 and 12');
    }

    // Student exists?
    const student = await client.student.findUnique({
      where: { id: studentId },
      select: { id: true, batchId: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    const batchId = student.batchId;

    // Batch exists + active?
    const batch = await client.batch.findUnique({
      where: { id: batchId },
      select: { id: true, status: true, sectionCapacity: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');
    if (batch.status !== BatchStatus.ACTIVE) {
      throw new BadRequestException('Batch is not active');
    }

    // ── Resolve Academic Session ───────────────
    if (!academicSessionId) {
      const activeSession = await client.academicSession.findFirst({
        where: { status: AcademicSessionStatus.ACTIVE },
        select: { id: true },
        orderBy: { startDate: 'desc' },
      });

      if (!activeSession) {
        throw new BadRequestException(
          'No ACTIVE academic session found. Please provide academicSessionId.',
        );
      }
      academicSessionId = activeSession.id;
    } else {
      const session = await client.academicSession.findUnique({
        where: { id: academicSessionId },
        select: { id: true, name: true, status: true },
      });
      if (!session) {
        throw new NotFoundException('Academic session not found');
      }
      if (session.status !== AcademicSessionStatus.ACTIVE) {
        throw new BadRequestException(
          `Cannot enroll a student into session "${session.name}" because it is ${session.status}. Only the active session can accept new academic records.`,
        );
      }
    }

    // Already has a record for this session?
    const existing = await client.studentAcademicRecord.findUnique({
      where: {
        studentId_academicSessionId: {
          studentId,
          academicSessionId,
        },
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        'Student already has an academic record for this session',
      );
    }

    // ── Get the section (auto-create "A" if needed) ──
    if (batch.sectionCapacity !== null) {
      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`batch-capacity:${batchId}`}))`;
    }
    const suggested = await this.sectionService.suggestSection(
      batchId,
      sectionId,
      client,
      batch.sectionCapacity ?? undefined,
    );

    // ── Create the record ──────────────────────
    try {
      // Resolve semester ID from semester number
      const semester = await client.semester.findUnique({
        where: { number: semesterNumber },
        select: { id: true, number: true },
      });

      if (!semester) {
        throw new BadRequestException(
          `Semester ${semesterNumber} not found in database`,
        );
      }

      const record = await client.studentAcademicRecord.create({
        data: {
          studentId,
          academicSessionId,
          semesterId: semester.id,
          sectionId: suggested.id,
          status: StudentAcademicRecordStatus.ENROLLED,
        },
        include: {
          section: {
            select: { id: true, name: true },
          },
          academicSession: {
            select: { id: true, name: true },
          },
          semester: {
            select: { id: true, number: true },
          },
        },
      });

      const allocations = await client.courseAllocation.findMany({
        where: {
          sectionId: record.sectionId,
          academicSessionId: record.academicSessionId,
          status: CourseAllocationStatus.ACTIVE,
          batchCourseAssignment: { semesterId: record.semesterId },
        },
        select: { id: true },
      });
      const enrollmentSummary = await this.enrollmentsService.createEnrollments(
        [record.id],
        allocations.map((allocation) => allocation.id),
        client,
      );

      return {
        message: 'Student academic record created successfully',
        record: {
          id: record.id,
          studentId: record.studentId,
          batchId,
          academicSessionId: record.academicSessionId,
          semesterNumber: record.semester.number,
          sectionId: record.sectionId,
          sectionName: record.section?.name,
          status: record.status,
          sectionReason: suggested.reason,
        },
        enrollment: {
          coursesEnrolled: enrollmentSummary.created,
          coursesSkipped:
            enrollmentSummary.alreadyExisting +
            enrollmentSummary.skippedCreditLimit.length,
          errors: [],
          details: [],
          totalCombinations: enrollmentSummary.totalCombinations,
          alreadyExisting: enrollmentSummary.alreadyExisting,
          skippedCreditLimit: enrollmentSummary.skippedCreditLimit,
        },
      };
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          'Student already has an academic record for this session',
        );
      }
      throw e;
    }
  }
}
