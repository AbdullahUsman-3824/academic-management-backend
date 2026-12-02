import { PrismaService } from '../../../../database/prisma.service';
import { EnrollmentsService } from './enrollments.service';

describe('EnrollmentsService', () => {
  it('lists section courses with enrollment counts for the requested session', async () => {
    const prisma = {
      academicSession: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'session-1',
          name: '2024-2025',
          status: 'ACTIVE',
        }),
      },
      section: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'section-1',
          name: 'Section 1',
          batch: { id: 'batch-1', name: 'Batch A' },
        }),
      },
      courseAllocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'allocation-1',
            type: 'REGULAR',
            faculty: {
              firstName: 'Jane',
              middleName: null,
              lastName: 'Smith',
            },
            batchCourseAssignment: {
              course: {
                id: 'course-1',
                name: 'Data Structures',
                code: 'CS201',
              },
            },
          },
        ]),
      },
      courseEnrollment: {
        groupBy: jest.fn().mockResolvedValue([
          {
            allocationId: 'allocation-1',
            status: 'enrolled',
            isExtra: false,
            _count: { _all: 30 },
          },
          {
            allocationId: 'allocation-1',
            status: 'enrolled',
            isExtra: true,
            _count: { _all: 10 },
          },
          {
            allocationId: 'allocation-1',
            status: 'reappear',
            isExtra: false,
            _count: { _all: 5 },
          },
          {
            allocationId: 'allocation-1',
            status: 'dropped',
            isExtra: false,
            _count: { _all: 2 },
          },
        ]),
      },
    };
    const service = new EnrollmentsService(prisma as unknown as PrismaService);

    await expect(
      service.listCourseEnrollments('session-1', 'section-1'),
    ).resolves.toEqual({
      info: {
        academicSession: {
          id: 'session-1',
          name: '2024-2025',
          status: 'active',
        },
        batch: { id: 'batch-1', name: 'Batch A' },
        section: { id: 'section-1', name: 'Section 1' },
        totalCourses: 1,
      },
      courses: [
        {
          courseId: 'course-1',
          name: 'Data Structures',
          code: 'CS201',
          facultyName: 'Jane Smith',
          totalEnrolled: 45,
          counts: { regular: 30, extra: 10, reappear: 5 },
        },
      ],
    });
    expect(prisma.courseAllocation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { academicSessionId: 'session-1', sectionId: 'section-1' },
      }),
    );
  });

  it('returns only the requested enrollment detail fields', async () => {
    const prisma = {
      courseEnrollment: {
        findUnique: jest.fn().mockResolvedValue({
          attemptNumber: 2,
          enrolledAt: new Date('2026-12-02T10:00:00.000Z'),
          status: 'enrolled',
          isExtra: false,
          studentAcademicRecord: {
            student: {
              id: 'student-1',
              firstName: 'Alex',
              middleName: null,
              lastName: 'Student',
              stdRegNumber: '2024-CS-001',
            },
            semester: { number: 1 },
            academicSession: { id: 'session-1', name: '2024-2025' },
            section: { id: 'section-1', name: 'Section 1' },
          },
          allocation: {
            batchCourseAssignment: {
              course: {
                id: 'course-1',
                name: 'Data Structures',
                code: 'CS201',
              },
            },
          },
        }),
      },
    };
    const service = new EnrollmentsService(prisma as unknown as PrismaService);

    await expect(service.findOne('enrollment-1')).resolves.toEqual({
      student: {
        id: 'student-1',
        name: 'Alex Student',
        regNumber: '2024-CS-001',
        semester: 1,
      },
      course: {
        id: 'course-1',
        name: 'Data Structures',
        code: 'CS201',
      },
      academicSession: { id: 'session-1', name: '2024-2025' },
      section: { id: 'section-1', name: 'Section 1' },
      attempt: 2,
      enrollmentDate: new Date('2026-12-02T10:00:00.000Z'),
      enrollmentType: 'regular',
    });
  });
});
