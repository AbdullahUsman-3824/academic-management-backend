import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { StudentAcademicRecordService } from '../../../academic/services/student-academic-record.service';
import { RoleService } from '../../../user/role/role.service';
import { SystemSettingsService } from '../../../system-settings/system-settings.service';
import { StudentsService } from './students.service';

function buildService(overrides: {
  student?: unknown;
  academicRecords?: unknown[];
}) {
  const prisma = {
    student: {
      findUnique: jest.fn(() =>
        'student' in overrides ? overrides.student : { id: 'student-1' },
      ),
    },
    studentAcademicRecord: {
      findMany: jest.fn((_arg: unknown) => overrides.academicRecords ?? []),
    },
  };
  const service = new StudentsService(
    prisma as unknown as PrismaService,
    {} as unknown as SystemSettingsService,
    {} as unknown as RoleService,
    {} as unknown as StudentAcademicRecordService,
  );
  return { service, prisma };
}

describe('StudentsService', () => {
  it('normalizes student names and email when creating a student', async () => {
    const tx = {
      batch: { findUnique: jest.fn().mockResolvedValue({ id: 'batch-1' }) },
      student: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(
          (_args: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: 'student-1',
              createdAt: new Date('2026-01-01T00:00:00.000Z'),
            }),
        ),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn((_args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'user-1' }),
        ),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (transaction: unknown) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new StudentsService(
      prisma as unknown as PrismaService,
      {
        studentPasswordHash: jest.fn().mockResolvedValue('default-hash'),
      } as unknown as SystemSettingsService,
      {
        findByName: jest.fn().mockResolvedValue({ id: 'role-1' }),
      } as unknown as RoleService,
      {
        createRecord: jest.fn().mockResolvedValue(undefined),
      } as unknown as StudentAcademicRecordService,
    );

    await service.create({
      batchId: 'batch-1',
      stdRegNumber: '2026-CS-001',
      firstName: ' jOHN ',
      cnic: '12345-1234567-1',
      middleName: 'mARY-jANE',
      lastName: 'dOE',
      email: 'STUDENT@EXAMPLE.COM',
      guardianName: "jANE o'NEIL",
      city: 'nEW yORK',
    });

    // Starts on the shared default and has to replace it at the first login.
    expect(tx.user.create.mock.calls[0][0].data).toEqual({
      username: '2026-cs-001',
      roleId: 'role-1',
      passwordHash: 'default-hash',
      mustChangePassword: true,
    });
    expect(tx.student.create.mock.calls[0][0].data).toMatchObject({
      firstName: 'John',
      middleName: 'Mary-Jane',
      lastName: 'Doe',
      email: 'student@example.com',
      guardianName: "Jane O'Neil",
      city: 'New York',
    });
  });

  it('returns only IDs, full names, and registration numbers for options', async () => {
    const students = [
      {
        id: 'student-1',
        firstName: 'Alex',
        middleName: 'Q',
        lastName: 'Student',
        stdRegNumber: '2024-CS-001',
      },
    ];
    const prisma = {
      student: {
        findMany: jest.fn().mockResolvedValue(students),
      },
    };
    const service = new StudentsService(
      prisma as unknown as PrismaService,
      {} as unknown as SystemSettingsService,
      {} as unknown as RoleService,
      {} as unknown as StudentAcademicRecordService,
    );

    await expect(service.listOptions()).resolves.toEqual([
      {
        id: 'student-1',
        name: 'Alex Q Student',
        regNumber: '2024-CS-001',
      },
    ]);
    expect(prisma.student.findMany).toHaveBeenCalledWith({
      select: {
        id: true,
        firstName: true,
        middleName: true,
        lastName: true,
        stdRegNumber: true,
      },
      orderBy: [{ stdRegNumber: 'asc' }, { id: 'asc' }],
    });
  });

  it('groups finalized results per semester with a pass/fail summary', async () => {
    const finalizedAt = new Date('2026-06-30T00:00:00.000Z');
    const { service } = buildService({
      academicRecords: [
        {
          semester: { number: 2 },
          academicSession: { name: 'Spring 2026' },
          courseEnrollments: [
            {
              id: 'enr-b',
              courseResult: { result: 'FAIL', finalizedAt },
              allocation: {
                batchCourseAssignment: {
                  course: { code: 'CS-202', name: 'Data Structures', creditHours: 3 },
                },
              },
            },
            {
              id: 'enr-a',
              courseResult: { result: 'PASS', finalizedAt },
              allocation: {
                batchCourseAssignment: {
                  course: { code: 'CS-201', name: 'OOP', creditHours: 4 },
                },
              },
            },
          ],
        },
        {
          // A semester with no finalized results is omitted entirely.
          semester: { number: 1 },
          academicSession: { name: 'Fall 2025' },
          courseEnrollments: [],
        },
      ],
    });

    const res = await service.getMyResults('user-1');

    expect(res).toHaveLength(1);
    expect(res[0].semesterNumber).toBe(2);
    expect(res[0].sessionName).toBe('Spring 2026');
    expect(res[0].courses.map((c) => c.courseCode)).toEqual(['CS-201', 'CS-202']);
    expect(res[0].summary).toEqual({
      totalCourses: 2,
      passed: 1,
      failed: 1,
      creditHours: 7,
    });
    expect(res[0].finalizedAt).toEqual(finalizedAt);
  });

  it('only queries the caller own finalized, non-dropped enrollments', async () => {
    const { service, prisma } = buildService({ academicRecords: [] });

    await service.getMyResults('user-1');

    expect(prisma.student.findUnique).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { id: true },
    });
    expect(prisma.studentAcademicRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { studentId: 'student-1' },
      }),
    );
    const arg = prisma.studentAcademicRecord.findMany.mock.calls[0][0] as {
      select: { courseEnrollments: { where: unknown } };
    };
    expect(arg.select.courseEnrollments.where).toEqual({
      status: { not: 'DROPPED' },
      courseResult: { is: { status: 'FINALIZED' } },
    });
  });

  it('throws when the user has no student profile', async () => {
    const { service } = buildService({ student: null });
    await expect(service.getMyResults('user-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('builds academic history from every semester with results and statuses', async () => {
    const { service, prisma } = buildService({
      student: {
        id: 'student-1',
        stdRegNumber: '2024-CS-001',
        firstName: 'Alex',
        middleName: null,
        lastName: 'Student',
        batch: { name: 'CS 2024' },
      },
      academicRecords: [
        {
          id: 'rec-2',
          status: 'ENROLLED',
          semester: { number: 2 },
          section: { name: 'B' },
          academicSession: { name: 'Spring 2026' },
          courseEnrollments: [
            {
              id: 'enr-2',
              status: 'COMPLETED',
              attemptNumber: 1,
              courseResult: { result: 'PASS', status: 'FINALIZED' },
              allocation: {
                batchCourseAssignment: {
                  course: { code: 'CS-202', name: 'Data Structures' },
                },
              },
            },
            {
              id: 'enr-1',
              status: 'DROPPED',
              attemptNumber: 1,
              courseResult: null,
              allocation: {
                batchCourseAssignment: {
                  course: { code: 'CS-201', name: 'OOP' },
                },
              },
            },
          ],
        },
      ],
    });

    const res = await service.getAcademicHistory('student-1');

    expect(res.student).toEqual({
      id: 'student-1',
      stdRegNumber: '2024-CS-001',
      fullName: 'Alex Student',
      batchName: 'CS 2024',
    });
    expect(prisma.studentAcademicRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { studentId: 'student-1' } }),
    );
    // No enrollment filter: history keeps enrolled, dropped, failed and reappear.
    const arg = prisma.studentAcademicRecord.findMany.mock.calls[0][0] as {
      select: { courseEnrollments: { where?: unknown } };
    };
    expect(arg.select.courseEnrollments.where).toBeUndefined();

    expect(res.semesters).toHaveLength(1);
    const [semester] = res.semesters;
    expect(semester.semesterNumber).toBe(2);
    expect(semester.section).toBe('B');
    expect(semester.academicSession).toBe('Spring 2026');
    expect(semester.courses.map((course) => course.courseCode)).toEqual([
      'CS-201',
      'CS-202',
    ]);

    const [dropped, completed] = semester.courses;
    expect(dropped).toEqual({
      enrollmentId: 'enr-1',
      courseCode: 'CS-201',
      courseName: 'OOP',
      attemptNumber: 1,
      enrollmentStatus: 'DROPPED',
      result: null,
      resultStatus: null,
    });
    expect(completed.result).toBe('PASS');
    expect(completed.resultStatus).toBe('FINALIZED');

    expect(semester.summary).toEqual({
      totalCourses: 2,
      completed: 1,
      failed: 0,
      reappeared: 0,
      dropped: 1,
      inProgress: 0,
    });
  });

  it('throws for academic history when the student does not exist', async () => {
    const { service } = buildService({ student: null });
    await expect(
      service.getAcademicHistory('missing-student'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
