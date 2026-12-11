import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import {
  AcademicSessionStatus,
  BatchSemesterStatus,
  CourseResult,
  ResultStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/enums';
import { PrismaService } from '../../../database/prisma.service';

@Injectable()
export class AdminDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /dashboard/admin
  async getOverview() {
    const activeRecordStatuses = [
      StudentAcademicRecordStatus.ENROLLED,
      StudentAcademicRecordStatus.PROMOTED,
      StudentAcademicRecordStatus.REPEATED,
      StudentAcademicRecordStatus.ON_PROBATION,
    ];

    const [
      studentStatuses,
      facultyStatuses,
      activeSession,
      activeBatches,
      activeBatchStudentCounts,
      activeBatchSectionCounts,
      activeSections,
      ongoingSemesters,
      semesterRecordCounts,
      finalizedResults,
      pendingResultSessions,
    ] = await Promise.all([
      this.prisma.student.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.faculty.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.academicSession.findFirst({
        where: { status: AcademicSessionStatus.ACTIVE },
        select: {
          id: true,
          name: true,
          academicYear: { select: { name: true } },
          startDate: true,
          endDate: true,
        },
        orderBy: [{ startDate: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.batch.findMany({
        where: { status: 'ACTIVE' },
        select: {
          id: true,
          name: true,
          currentSemester: { select: { number: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.student.groupBy({
        by: ['batchId'],
        where: { status: 'active', batch: { status: 'ACTIVE' } },
        _count: { _all: true },
      }),
      this.prisma.section.groupBy({
        by: ['batchId'],
        where: { isActive: true, batch: { status: 'ACTIVE' } },
        _count: { _all: true },
      }),
      this.prisma.section.count({
        where: { isActive: true, batch: { status: 'ACTIVE' } },
      }),
      this.prisma.batchSemester.count({
        where: {
          status: BatchSemesterStatus.ACTIVE,
          batch: { status: 'ACTIVE' },
        },
      }),
      this.prisma.studentAcademicRecord.groupBy({
        by: ['semesterId'],
        where: {
          status: { in: activeRecordStatuses },
          student: { status: 'active' },
          academicSession: { status: AcademicSessionStatus.ACTIVE },
        },
        _count: { _all: true },
      }),
      this.prisma.studentCourseResult.groupBy({
        by: ['result'],
        where: {
          status: ResultStatus.FINALIZED,
          result: { in: [CourseResult.PASS, CourseResult.FAIL] },
          courseEnrollment: {
            allocation: {
              academicSession: { status: AcademicSessionStatus.COMPLETED },
            },
          },
        },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<
        Array<{
          id: string;
          name: string;
          eligibleCount: bigint;
          finalizedCount: bigint;
        }>
      >(Prisma.sql`
        SELECT
          s.id,
          s.name,
          COUNT(DISTINCT ce.id) FILTER (WHERE ce.status <> 'DROPPED') AS "eligibleCount",
          COUNT(DISTINCT ce.id) FILTER (
            WHERE ce.status <> 'DROPPED' AND scr.status = 'FINALIZED'
          ) AS "finalizedCount"
        FROM academic_sessions s
        LEFT JOIN course_allocations ca ON ca.academic_session_id = s.id
        LEFT JOIN course_enrollments ce ON ce.allocation_id = ca.id
        LEFT JOIN student_course_results scr ON scr.course_enrollment_id = ce.id
        WHERE s.status = 'COMPLETED'
        GROUP BY s.id, s.name, s.start_date
        HAVING COUNT(DISTINCT ce.id) FILTER (WHERE ce.status <> 'DROPPED') >
               COUNT(DISTINCT ce.id) FILTER (
                 WHERE ce.status <> 'DROPPED' AND scr.status = 'FINALIZED'
               )
        ORDER BY s.start_date DESC, s.name ASC
      `),
    ]);

    const studentCounts = new Map(
      studentStatuses.map(({ status, _count }) => [status.toLowerCase(), _count._all]),
    );
    const facultyCounts = new Map(
      facultyStatuses.map(({ status, _count }) => [status.toLowerCase(), _count._all]),
    );
    const semesterIds = semesterRecordCounts.map((row) => row.semesterId);
    const semesters = semesterIds.length
      ? await this.prisma.semester.findMany({
          where: { id: { in: semesterIds } },
          select: { id: true, number: true },
          orderBy: { number: 'asc' },
        })
      : [];
    const countsBySemester = new Map(
      semesterRecordCounts.map((row) => [row.semesterId, row._count._all]),
    );
    const resultCounts = new Map(
      finalizedResults.map(({ result, _count }) => [result, _count._all]),
    );
    const activeStudentsByBatch = new Map(
      activeBatchStudentCounts.map((row) => [row.batchId, row._count._all]),
    );
    const activeSectionsByBatch = new Map(
      activeBatchSectionCounts.map((row) => [row.batchId, row._count._all]),
    );

    return {
      generatedAt: new Date().toISOString(),
      students: {
        total: studentStatuses.reduce((sum, row) => sum + row._count._all, 0),
        active: studentCounts.get('active') ?? 0,
        inactive: studentCounts.get('inactive') ?? 0,
        graduated: studentCounts.get('graduated') ?? 0,
      },
      faculty: {
        total: facultyStatuses.reduce((sum, row) => sum + row._count._all, 0),
        active: facultyCounts.get('active') ?? 0,
      },
      academics: {
        activeSession: activeSession
          ? {
              id: activeSession.id,
              name: activeSession.name,
              academicYear: activeSession.academicYear.name,
              startDate: activeSession.startDate,
              endDate: activeSession.endDate,
            }
          : null,
        activeBatches: activeBatches.map((batch) => ({
          id: batch.id,
          name: batch.name,
          currentSemester: batch.currentSemester?.number ?? null,
          activeStudents: activeStudentsByBatch.get(batch.id) ?? 0,
          activeSections: activeSectionsByBatch.get(batch.id) ?? 0,
        })),
        activeSections,
        ongoingSemesters,
        studentsBySemester: semesters.map((semester) => ({
          semesterNumber: semester.number,
          activeStudentRecords: countsBySemester.get(semester.id) ?? 0,
        })),
      },
      results: {
        pass: resultCounts.get(CourseResult.PASS) ?? 0,
        fail: resultCounts.get(CourseResult.FAIL) ?? 0,
        pendingFinalization: pendingResultSessions.reduce(
          (sum, session) => sum + Number(session.eligibleCount - session.finalizedCount),
          0,
        ),
        sessionsWithPendingResults: pendingResultSessions.map((session) => ({
          id: session.id,
          name: session.name,
          pendingCount: Number(session.eligibleCount - session.finalizedCount),
        })),
      },
    };
  }
}
