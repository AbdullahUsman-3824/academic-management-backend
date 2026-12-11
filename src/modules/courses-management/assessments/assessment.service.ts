import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  Prisma,
  CourseEnrollmentStatus,
} from '../../../generated/prisma/client';
import {
  CreateAssessmentDto,
  UpdateAssessmentDto,
} from './dto/create-assessment.dto';
import {
  BulkMarkEntryDto,
  UpdateStudentMarkDto,
} from './dto/student-marks.dto';

@Injectable()
export class AssessmentService {
  constructor(private prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /faculty/assessments
  // Create a new assessment
  async createAssessment(dto: CreateAssessmentDto, facultyUserId: string) {
    // Verify faculty owns this allocation
    await this.verifyAllocationOwnership(dto.courseAllocationId, facultyUserId);

    // Get faculty ID from user ID
    const faculty = await this.prisma.faculty.findUnique({
      where: { userId: facultyUserId },
    });

    if (!faculty) {
      throw new NotFoundException('Faculty not found');
    }

    return this.prisma.assessment.create({
      data: {
        courseAllocationId: dto.courseAllocationId,
        assessmentCategoryId: dto.assessmentCategoryId,
        title: dto.title,
        totalMarks: dto.totalMarks,
        assessmentDate: dto.assessmentDate
          ? new Date(dto.assessmentDate)
          : null,
        createdBy: faculty.id,
        status: 'draft',
      },
      include: {
        assessmentCategory: true,
      },
    });
  }

  // PUT /faculty/assessments/:id
  // Update assessment
  async updateAssessment(
    assessmentId: string,
    dto: UpdateAssessmentDto,
    facultyUserId: string,
  ) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: assessmentId },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    // Cannot update submitted assessments
    if (assessment.status === 'submitted') {
      throw new BadRequestException('Cannot update submitted assessment');
    }

    return this.prisma.assessment.update({
      where: { id: assessmentId },
      data: {
        ...(dto.title && { title: dto.title }),
        ...(dto.totalMarks && { totalMarks: dto.totalMarks }),
        ...(dto.assessmentDate && {
          assessmentDate: new Date(dto.assessmentDate),
        }),
      },
      include: {
        assessmentCategory: true,
      },
    });
  }

  // DELETE /faculty/assessments/:id
  // Delete assessment
  async deleteAssessment(assessmentId: string, facultyUserId: string) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: assessmentId },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    // Cannot delete submitted assessments
    if (assessment.status === 'submitted') {
      throw new BadRequestException('Cannot delete submitted assessment');
    }

    return this.prisma.assessment.delete({
      where: { id: assessmentId },
    });
  }

  // GET /faculty/assessments/categories
  // Get all assessment categories
  async getAssessmentCategories() {
    return this.prisma.assessmentCategory.findMany({
      where: { isActive: true },
      orderBy: { displayOrder: 'asc' },
    });
  }

  // GET /faculty/assessments/allocation/:allocationId
  // Get assessments for a specific allocation (course)
  async getAssessmentsByAllocation(
    allocationId: string,
    facultyUserId: string,
  ) {
    // Verify faculty owns this allocation
    await this.verifyAllocationOwnership(allocationId, facultyUserId);

    return this.prisma.assessment.findMany({
      where: { courseAllocationId: allocationId },
      include: {
        assessmentCategory: true,
        _count: {
          select: { studentMarks: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // GET /faculty/assessments/:id/details
  // Get assessment details with student marks
  async getAssessmentDetails(assessmentId: string, facultyUserId: string) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: assessmentId },
      include: {
        assessmentCategory: true,
        courseAllocation: {
          include: {
            batchCourseAssignment: { include: { course: true } },
            section: true,
            academicSession: true,
          },
        },
      },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    // Get all enrolled students for this course allocation
    const students = await this.getEnrolledStudents(
      assessment.courseAllocationId,
    );

    // Get marks for this assessment
    const marks = await this.prisma.studentMark.findMany({
      where: { assessmentId },
      include: {
        courseEnrollment: {
          include: {
            studentAcademicRecord: { include: { student: true } },
          },
        },
      },
    });

    // Map marks to students
    const marksMap = new Map(
      marks.map((m) => [m.courseEnrollment.studentAcademicRecord.studentId, m]),
    );

    const studentsWithMarks = students.map((student) => ({
      studentId: student.id,
      rollNumber: student.rollNumber,
      name: student.name,
      section: student.sectionName,
      mark: marksMap.get(student.id) || null,
    }));

    return {
      assessment,
      students: studentsWithMarks,
      statistics: {
        totalStudents: students.length,
        marksEntered: marks.length,
        pending: students.length - marks.length,
        averageMarks:
          marks.length > 0
            ? marks.reduce((sum, m) => sum + Number(m.marksObtained), 0) /
              marks.length
            : 0,
      },
    };
  }

  // POST /faculty/assessments/marks/bulk
  // Bulk mark entry
  async bulkMarkEntry(dto: BulkMarkEntryDto, facultyUserId: string) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: dto.assessmentId },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    // Get faculty ID
    const faculty = await this.prisma.faculty.findUnique({
      where: { userId: facultyUserId },
    });

    if (!faculty) {
      throw new NotFoundException('Faculty not found');
    }

    // Validate marks against total marks
    for (const mark of dto.marks) {
      if (mark.marksObtained > Number(assessment.totalMarks.toString())) {
        throw new BadRequestException(
          `Marks obtained (${mark.marksObtained}) cannot exceed total marks (${assessment.totalMarks.toString()})`,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockDraftAssessment(tx, assessment.id);
      const results: Prisma.StudentMarkGetPayload<object>[] = [];
      for (const mark of dto.marks) {
        const enrollment = await this.resolveEnrollment(
          tx,
          assessment.courseAllocationId,
          mark.studentId,
        );
        results.push(
          await tx.studentMark.upsert({
            where: {
              assessmentId_courseEnrollmentId: {
                assessmentId: dto.assessmentId,
                courseEnrollmentId: enrollment.id,
              },
            },
            create: {
              assessmentId: dto.assessmentId,
              courseEnrollmentId: enrollment.id,
              marksObtained: mark.marksObtained,
              remarks: mark.remarks,
              enteredBy: faculty.id,
            },
            update: {
              marksObtained: mark.marksObtained,
              remarks: mark.remarks,
              updatedBy: faculty.id,
            },
          }),
        );
      }
      return results;
    });
  }

  // PUT /faculty/assessments/:assessmentId/marks/:studentId
  // Update single student mark
  async updateStudentMark(
    assessmentId: string,
    studentId: string,
    dto: UpdateStudentMarkDto,
    facultyUserId: string,
  ) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: assessmentId },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    // Validate marks
    if (dto.marksObtained > Number(assessment.totalMarks.toString())) {
      throw new BadRequestException(
        `Marks obtained (${dto.marksObtained}) cannot exceed total marks (${assessment.totalMarks.toString()})`,
      );
    }

    const faculty = await this.prisma.faculty.findUnique({
      where: { userId: facultyUserId },
    });

    if (!faculty) {
      throw new NotFoundException('Faculty not found');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockDraftAssessment(tx, assessment.id);
      const enrollment = await this.resolveEnrollment(
        tx,
        assessment.courseAllocationId,
        studentId,
      );
      return tx.studentMark.upsert({
        where: {
          assessmentId_courseEnrollmentId: {
            assessmentId,
            courseEnrollmentId: enrollment.id,
          },
        },
        create: {
          assessmentId,
          courseEnrollmentId: enrollment.id,
          marksObtained: dto.marksObtained,
          remarks: dto.remarks,
          enteredBy: faculty.id,
        },
        update: {
          marksObtained: dto.marksObtained,
          remarks: dto.remarks,
          updatedBy: faculty.id,
        },
      });
    });
  }

  // POST /faculty/assessments/:id/submit
  // Submit assessment (lock it)
  async submitAssessment(assessmentId: string, facultyUserId: string) {
    const assessment = await this.prisma.assessment.findUnique({
      where: { id: assessmentId },
    });

    if (!assessment) {
      throw new NotFoundException('Assessment not found');
    }

    // Verify ownership
    await this.verifyAllocationOwnership(
      assessment.courseAllocationId,
      facultyUserId,
    );

    const updated = await this.prisma.assessment.updateMany({
      where: { id: assessmentId, status: 'draft' },
      data: { status: 'submitted', submittedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new BadRequestException('Assessment has already been submitted');
    }
    return this.prisma.assessment.findUniqueOrThrow({
      where: { id: assessmentId },
    });
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /** Atomically claim the draft row so submitting cannot race with mark writes. */
  private async lockDraftAssessment(
    tx: Prisma.TransactionClient,
    assessmentId: string,
  ) {
    const claimed = await tx.assessment.updateMany({
      where: { id: assessmentId, status: 'draft' },
      data: { updatedAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw new BadRequestException(
        'Cannot change marks for a submitted assessment',
      );
    }
  }

  // Helper: Verify faculty owns the allocation
  private async verifyAllocationOwnership(
    allocationId: string,
    facultyUserId: string,
  ) {
    const faculty = await this.prisma.faculty.findUnique({
      where: { userId: facultyUserId },
    });

    if (!faculty) {
      throw new NotFoundException('Faculty not found');
    }

    const allocation = await this.prisma.courseAllocation.findFirst({
      where: {
        id: allocationId,
        facultyId: faculty.id,
      },
    });

    if (!allocation) {
      throw new ForbiddenException(
        'You do not have access to this course allocation',
      );
    }

    return allocation;
  }

  // Helper: Get enrolled students for an allocation
  private async resolveEnrollment(
    client: PrismaService | Prisma.TransactionClient,
    allocationId: string,
    studentId: string,
  ) {
    const enrollment = await client.courseEnrollment.findFirst({
      where: {
        allocationId,
        studentAcademicRecord: { studentId },
        status: CourseEnrollmentStatus.ENROLLED,
      },
    });
    if (!enrollment) {
      throw new BadRequestException(
        'Student is not enrolled in this course allocation',
      );
    }
    return enrollment;
  }

  private async getEnrolledStudents(allocationId: string) {
    const allocation = await this.prisma.courseAllocation.findUnique({
      where: { id: allocationId },
      include: {
        section: true,
        batchCourseAssignment: { include: { course: true } },
      },
    });

    if (!allocation) {
      throw new NotFoundException('Allocation not found');
    }

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: { allocationId, status: CourseEnrollmentStatus.ENROLLED },
      include: {
        studentAcademicRecord: {
          include: {
            student: true,
            section: true,
          },
        },
      },
    });

    return enrollments.map((enrollment) => {
      const record = enrollment.studentAcademicRecord;
      const student = record.student;
      return {
        id: student.id,
        rollNumber: student.stdRegNumber,
        name: `${student.firstName} ${student.middleName || ''} ${student.lastName || ''}`.trim(),
        sectionName: record.section.name,
      };
    });
  }
}
