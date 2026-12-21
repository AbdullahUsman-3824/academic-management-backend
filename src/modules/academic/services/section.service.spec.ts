import { PrismaService } from '../../../database/prisma.service';
import { SectionService } from './section.service';

type MockPrisma = {
  section: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
  };
  batch: { findUnique: jest.Mock };
  academicSession: { findFirst: jest.Mock; findUnique: jest.Mock };
  courseAllocation: { findMany: jest.Mock; createMany: jest.Mock; count: jest.Mock };
  studentAcademicRecord: {
    findMany: jest.Mock;
    updateMany: jest.Mock;
    count: jest.Mock;
  };
  student: { findMany: jest.Mock };
  courseEnrollment: { updateMany: jest.Mock; count: jest.Mock };
  assessment: { count: jest.Mock };
  studentMark: { count: jest.Mock };
  studentCourseResult: { count: jest.Mock };
  studentSectionTransferHistory: { create: jest.Mock; count: jest.Mock };
  $transaction: jest.Mock;
};

function createPrismaMock(): MockPrisma {
  const prisma: Partial<MockPrisma> = {
    section: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    batch: { findUnique: jest.fn() },
    academicSession: { findFirst: jest.fn(), findUnique: jest.fn() },
    courseAllocation: {
      findMany: jest.fn(),
      createMany: jest.fn(),
      count: jest.fn(),
    },
    studentAcademicRecord: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    student: { findMany: jest.fn() },
    courseEnrollment: { updateMany: jest.fn(), count: jest.fn() },
    assessment: { count: jest.fn() },
    studentMark: { count: jest.fn() },
    studentCourseResult: { count: jest.fn() },
    studentSectionTransferHistory: { create: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction!.mockImplementation(
    (arg: ((tx: unknown) => Promise<unknown>) | Promise<unknown>[]) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
  );
  return prisma as MockPrisma;
}

function serviceWith(prisma: MockPrisma) {
  return new SectionService(
    prisma as unknown as PrismaService,
    { getValue: jest.fn().mockResolvedValue(8) } as never,
  );
}

describe('SectionService', () => {
  it('copies active allocations into a newly created section', async () => {
    const prisma = createPrismaMock();
    prisma.section.findMany.mockResolvedValue([{ name: 'A' }]);
    prisma.batch.findUnique.mockResolvedValue({ id: 'batch-1' });
    prisma.section.findFirst.mockImplementation(({ where }: { where: { id?: string } }) => {
      if (where.id === 'source-section') {
        return Promise.resolve({
          id: 'source-section',
          name: 'A',
          isActive: true,
        });
      }
      return Promise.resolve(null);
    });
    prisma.section.create.mockResolvedValue({
      id: 'new-section',
      batchId: 'batch-1',
      name: 'B',
      isActive: true,
    });
    prisma.academicSession.findFirst.mockResolvedValue({
      id: 'session-1',
      name: 'Spring 2026',
      status: 'ACTIVE',
    });
    prisma.courseAllocation.findMany.mockResolvedValue([
      {
        batchCourseAssignmentId: 'bca-1',
        facultyId: 'faculty-1',
        type: 'REGULAR',
        faculty: {
          firstName: 'Ada',
          middleName: null,
          lastName: 'Lovelace',
          status: 'active',
        },
        batchCourseAssignment: {
          batchId: 'batch-1',
          course: { code: 'CS101', status: 'active' },
        },
      },
    ]);
    prisma.courseAllocation.count.mockResolvedValue(0);
    prisma.courseAllocation.createMany.mockResolvedValue({ count: 1 });

    const result = await serviceWith(prisma).createSection(
      {
        name: 'B',
        copyAllocationsFromSectionId: 'source-section',
      },
      'batch-1',
    );

    expect(result).toMatchObject({ id: 'new-section', copiedAllocations: 1 });
    expect(prisma.courseAllocation.createMany).toHaveBeenCalledWith({
      data: [
        {
          batchCourseAssignmentId: 'bca-1',
          facultyId: 'faculty-1',
          sectionId: 'new-section',
          academicSessionId: 'session-1',
          type: 'REGULAR',
          status: 'ACTIVE',
        },
      ],
    });
  });

  it('moves enrollments to the target allocations and records transfer history', async () => {
    const prisma = createPrismaMock();
    prisma.section.findFirst.mockResolvedValue({
      id: 'section-B',
      name: 'B',
      isActive: true,
    });
    prisma.academicSession.findFirst.mockResolvedValue({
      id: 'session-1',
      name: 'Spring 2026',
      status: 'ACTIVE',
    });
    prisma.studentAcademicRecord.findMany.mockResolvedValue([
      {
        id: 'record-1',
        studentId: 'student-1',
        sectionId: 'section-A',
        semesterId: 'semester-1',
        status: 'ENROLLED',
        courseRegistrationFinalizedAt: null,
        section: { name: 'A' },
        student: { stdRegNumber: 'REG-001' },
        courseEnrollments: [
          {
            id: 'enrollment-1',
            allocationId: 'allocation-A',
            status: 'ENROLLED',
            allocation: {
              batchCourseAssignmentId: 'bca-1',
              type: 'REGULAR',
              batchCourseAssignment: { course: { code: 'CS101' } },
            },
            courseResult: null,
            studentMarks: [],
          },
        ],
      },
    ]);
    prisma.courseAllocation.findMany.mockResolvedValue([
      {
        id: 'allocation-B',
        type: 'REGULAR',
        batchCourseAssignmentId: 'bca-1',
        batchCourseAssignment: {
          semesterId: 'semester-1',
          course: { code: 'CS101' },
        },
      },
    ]);
    prisma.courseEnrollment.updateMany.mockResolvedValue({ count: 1 });
    prisma.studentAcademicRecord.updateMany.mockResolvedValue({ count: 1 });
    prisma.studentSectionTransferHistory.create.mockResolvedValue({});

    const result = await serviceWith(prisma).moveStudents(
      'batch-1',
      {
        studentIds: ['student-1'],
        targetSectionId: 'section-B',
        reason: 'Balancing sections',
      },
      'admin-user',
    );

    expect(result).toMatchObject({
      movedCount: 1,
      targetSection: { id: 'section-B', name: 'B' },
    });
    expect(prisma.courseEnrollment.updateMany).toHaveBeenCalledWith({
      where: { id: 'enrollment-1', allocationId: 'allocation-A' },
      data: { allocationId: 'allocation-B' },
    });
    expect(prisma.studentAcademicRecord.updateMany).toHaveBeenCalledWith({
      where: { id: 'record-1', sectionId: 'section-A' },
      data: { sectionId: 'section-B' },
    });
    expect(
      prisma.studentSectionTransferHistory.create,
    ).toHaveBeenCalledWith({
      data: {
        studentAcademicRecordId: 'record-1',
        previousSectionId: 'section-A',
        newSectionId: 'section-B',
        reason: 'Balancing sections',
        transferredById: 'admin-user',
        transferredAt: expect.any(Date) as Date,
      },
    });
  });

  it('blocks a transfer once any result is finalized', async () => {
    const prisma = createPrismaMock();
    prisma.section.findFirst.mockResolvedValue({
      id: 'section-B',
      name: 'B',
      isActive: true,
    });
    prisma.academicSession.findFirst.mockResolvedValue({
      id: 'session-1',
      name: 'Spring 2026',
      status: 'ACTIVE',
    });
    prisma.courseAllocation.findMany.mockResolvedValue([]);
    prisma.studentAcademicRecord.findMany.mockResolvedValue([
      {
        id: 'record-1',
        studentId: 'student-1',
        sectionId: 'section-A',
        semesterId: 'semester-1',
        status: 'ENROLLED',
        courseRegistrationFinalizedAt: null,
        section: { name: 'A' },
        student: { stdRegNumber: 'REG-001' },
        courseEnrollments: [
          {
            id: 'enrollment-1',
            allocationId: 'allocation-A',
            status: 'COMPLETED',
            allocation: {
              batchCourseAssignmentId: 'bca-1',
              type: 'REGULAR',
              batchCourseAssignment: { course: { code: 'CS101' } },
            },
            courseResult: { status: 'FINALIZED' },
            studentMarks: [],
          },
        ],
      },
    ]);

    await expect(
      serviceWith(prisma).moveStudents('batch-1', {
        studentIds: ['student-1'],
        targetSectionId: 'section-B',
      }),
    ).rejects.toThrow(/finalized course result/i);

    expect(prisma.courseEnrollment.updateMany).not.toHaveBeenCalled();
    expect(
      prisma.studentSectionTransferHistory.create,
    ).not.toHaveBeenCalled();
  });

  it('refuses to delete a section that has any dependency', async () => {
    const prisma = createPrismaMock();
    prisma.section.findFirst.mockResolvedValue({
      id: 'section-A',
      name: 'A',
      isActive: true,
    });
    prisma.section.count.mockResolvedValue(2);
    prisma.studentAcademicRecord.count.mockResolvedValue(1);
    prisma.courseAllocation.count.mockResolvedValue(0);
    prisma.courseEnrollment.count.mockResolvedValue(0);
    prisma.assessment.count.mockResolvedValue(0);
    prisma.studentMark.count.mockResolvedValue(0);
    prisma.studentCourseResult.count.mockResolvedValue(0);
    prisma.studentSectionTransferHistory.count.mockResolvedValue(0);

    await expect(
      serviceWith(prisma).deleteSection('batch-1', 'section-A'),
    ).rejects.toThrow(/Deactivate it instead/i);
    expect(prisma.section.delete).not.toHaveBeenCalled();
  });

  it('refuses to deactivate the last active section in a batch', async () => {
    const prisma = createPrismaMock();
    prisma.section.findFirst.mockResolvedValue({
      id: 'section-A',
      name: 'A',
      isActive: true,
    });
    prisma.section.count.mockResolvedValue(1);

    await expect(
      serviceWith(prisma).deactivateSection('batch-1', 'section-A'),
    ).rejects.toThrow(/at least one active section/i);
    expect(prisma.section.update).not.toHaveBeenCalled();
  });

  it('refuses auto-assignment when every section is deactivated', async () => {
    const prisma = createPrismaMock();
    prisma.section.findMany.mockResolvedValue([]);
    prisma.section.count.mockResolvedValue(1);

    await expect(
      serviceWith(prisma).suggestSection('batch-1'),
    ).rejects.toThrow(/No active section exists/i);
  });
});
