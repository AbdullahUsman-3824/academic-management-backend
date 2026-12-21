import { AdminDashboardService } from './admin-dashboard.service';
import { PrismaService } from '../../../database/prisma.service';
import {
  AcademicSessionStatus,
  BatchSemesterStatus,
  CourseResult,
  ResultStatus,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/enums';

describe('AdminDashboardService', () => {
  it('maps database aggregates to admin-level counts and completed-session alerts', async () => {
    const prisma = {
      student: {
        groupBy: jest
          .fn()
          .mockResolvedValueOnce([
            { status: 'active', _count: { _all: 72 } },
            { status: 'inactive', _count: { _all: 9 } },
            { status: 'graduated', _count: { _all: 14 } },
          ])
          .mockResolvedValueOnce([
            { batchId: 'batch-1', _count: { _all: 20 } },
            { batchId: 'batch-2', _count: { _all: 16 } },
          ]),
      },
      faculty: {
        groupBy: jest.fn().mockResolvedValue([
          { status: 'active', _count: { _all: 8 } },
          { status: 'inactive', _count: { _all: 2 } },
        ]),
      },
      academicSession: {
        findFirst: jest.fn().mockResolvedValue({
            id: 'active-session',
            name: 'Fall',
            academicYear: { name: '2026–2027' },
            startDate: new Date('2026-09-01'),
            endDate: new Date('2027-01-31'),
        }),
      },
      batch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'batch-1', name: '2025', currentSemester: { number: 3 } },
          { id: 'batch-2', name: '2024', currentSemester: null },
        ]),
      },
      section: {
        groupBy: jest.fn().mockResolvedValue([
          { batchId: 'batch-1', _count: { _all: 2 } },
          { batchId: 'batch-2', _count: { _all: 3 } },
        ]),
        count: jest.fn().mockResolvedValue(7),
      },
      batchSemester: { count: jest.fn().mockResolvedValue(4) },
      studentAcademicRecord: {
        groupBy: jest.fn().mockResolvedValue([
          { semesterId: 'semester-1', _count: { _all: 31 } },
          { semesterId: 'semester-3', _count: { _all: 41 } },
        ]),
      },
      semester: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'semester-1', number: 1 },
          { id: 'semester-3', number: 3 },
        ]),
      },
      studentCourseResult: {
        groupBy: jest.fn().mockResolvedValue([
          { result: CourseResult.PASS, _count: { _all: 56 } },
          { result: CourseResult.FAIL, _count: { _all: 11 } },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: 'completed-session',
          name: 'Spring 2026',
          eligibleCount: 30n,
          finalizedCount: 23n,
        },
      ]),
    };

    const service = new AdminDashboardService(prisma as unknown as PrismaService);
    const overview = await service.getOverview();

    expect(overview.students).toEqual({
      total: 95,
      active: 72,
      inactive: 9,
      graduated: 14,
    });
    expect(overview.faculty).toEqual({ total: 10, active: 8 });
    expect(overview.academics).toMatchObject({
      activeSession: {
        id: 'active-session',
        name: 'Fall',
        academicYear: '2026–2027',
      },
      activeBatches: [
        {
          id: 'batch-1',
          name: '2025',
          currentSemester: 3,
          activeStudents: 20,
          activeSections: 2,
        },
        {
          id: 'batch-2',
          name: '2024',
          currentSemester: null,
          activeStudents: 16,
          activeSections: 3,
        },
      ],
      activeSections: 7,
      ongoingSemesters: 4,
      studentsBySemester: [
        { semesterNumber: 1, activeStudentRecords: 31 },
        { semesterNumber: 3, activeStudentRecords: 41 },
      ],
    });
    expect(overview.results).toEqual({
      pass: 56,
      fail: 11,
      pendingFinalization: 7,
      sessionsWithPendingResults: [
        { id: 'completed-session', name: 'Spring 2026', pendingCount: 7 },
      ],
    });

    expect(prisma.studentAcademicRecord.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: [
              StudentAcademicRecordStatus.ENROLLED,
              StudentAcademicRecordStatus.PROMOTED,
              StudentAcademicRecordStatus.REPEATED,
              StudentAcademicRecordStatus.ON_PROBATION,
            ],
          },
          academicSession: { status: AcademicSessionStatus.ACTIVE },
        }) as unknown,
      }),
    );
    expect(prisma.studentCourseResult.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: ResultStatus.FINALIZED }) as unknown,
      }),
    );
    expect(prisma.batchSemester.count).toHaveBeenCalledWith({
      where: {
        status: BatchSemesterStatus.ACTIVE,
        batch: { status: 'ACTIVE' },
      },
    });
  });

  it('returns empty data rather than invented values when the institute has no records', async () => {
    const prisma = {
      student: { groupBy: jest.fn().mockResolvedValue([]) },
      faculty: { groupBy: jest.fn().mockResolvedValue([]) },
      academicSession: { findFirst: jest.fn().mockResolvedValue(null) },
      batch: { findMany: jest.fn().mockResolvedValue([]) },
      section: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      batchSemester: { count: jest.fn().mockResolvedValue(0) },
      studentAcademicRecord: { groupBy: jest.fn().mockResolvedValue([]) },
      semester: { findMany: jest.fn().mockResolvedValue([]) },
      studentCourseResult: { groupBy: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as unknown as PrismaService;

    const overview = await new AdminDashboardService(prisma).getOverview();

    expect(overview.students).toEqual({ total: 0, active: 0, inactive: 0, graduated: 0 });
    expect(overview.faculty).toEqual({ total: 0, active: 0 });
    expect(overview.academics.activeSession).toBeNull();
    expect(overview.academics.activeBatches).toEqual([]);
    expect(overview.academics.studentsBySemester).toEqual([]);
    expect(overview.results).toEqual({
      pass: 0,
      fail: 0,
      pendingFinalization: 0,
      sessionsWithPendingResults: [],
    });
  });
});
