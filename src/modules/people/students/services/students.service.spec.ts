import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { StudentAcademicRecordService } from '../../../academic/services/student-academic-record.service';
import { RoleService } from '../../../user/role/role.service';
import { UserService } from '../../../user/user.service';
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
    {} as unknown as UserService,
    {} as unknown as RoleService,
    {} as unknown as StudentAcademicRecordService,
  );
  return { service, prisma };
}

describe('StudentsService', () => {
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
      {} as unknown as UserService,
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
});
