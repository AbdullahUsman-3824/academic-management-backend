import { PrismaService } from '../../../database/prisma.service';
import { AcademicSessionsService } from './academic-sessions.service';

type MockPrisma = {
  academicSession: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
    count: jest.Mock;
    delete: jest.Mock;
  };
  academicYear: { update: jest.Mock; count: jest.Mock };
  courseEnrollment: { count: jest.Mock };
  assessment: { count: jest.Mock };
  studentAcademicRecord: { count: jest.Mock };
  courseAllocation: { count: jest.Mock };
  $transaction: jest.Mock;
};

function createPrismaMock(): MockPrisma {
  const prisma: Partial<MockPrisma> = {
    academicSession: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    },
    academicYear: { update: jest.fn(), count: jest.fn() },
    courseEnrollment: { count: jest.fn() },
    assessment: { count: jest.fn() },
    studentAcademicRecord: { count: jest.fn() },
    courseAllocation: { count: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction!.mockImplementation(
    (arg: ((tx: unknown) => Promise<unknown>) | Promise<unknown>[]) =>
      typeof arg === 'function' ? arg(prisma as MockPrisma) : Promise.all(arg),
  );
  return prisma as MockPrisma;
}

function serviceWith(prisma: MockPrisma) {
  return new AcademicSessionsService(prisma as unknown as PrismaService);
}

const activeSession = {
  id: 'session-1',
  name: 'Spring 2026',
  status: 'ACTIVE',
  academicYearId: 'year-1',
  startDate: new Date('2026-01-01'),
  endDate: new Date('2026-06-30'),
  academicYear: { id: 'year-1', name: '2026', status: 'ACTIVE' },
};

describe('AcademicSessionsService lifecycle', () => {
  it('completes a session even when results and assessments are pending', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue(activeSession);
    prisma.academicSession.update.mockResolvedValue({
      ...activeSession,
      status: 'COMPLETED',
    });
    prisma.academicSession.findFirst.mockResolvedValue(null);
    prisma.academicSession.count.mockResolvedValue(1);
    prisma.academicYear.update.mockResolvedValue({});

    await serviceWith(prisma).complete('session-1');

    // Result finalization must never be consulted as a completion prerequisite.
    expect(prisma.courseEnrollment.count).not.toHaveBeenCalled();
    expect(prisma.assessment.count).not.toHaveBeenCalled();
    expect(prisma.academicSession.update).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      data: { status: 'COMPLETED' },
    });
  });

  it('completes session and year when no next session is open', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue(activeSession);
    prisma.courseEnrollment.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);
    prisma.assessment.count.mockResolvedValue(0);
    prisma.academicSession.update.mockResolvedValue({
      ...activeSession,
      status: 'COMPLETED',
    });
    prisma.academicSession.findFirst.mockResolvedValue(null);
    prisma.academicSession.count.mockResolvedValue(0);
    prisma.academicYear.update.mockResolvedValue({});

    await serviceWith(prisma).complete('session-1');

    expect(prisma.academicYear.update).toHaveBeenCalledWith({
      where: { id: 'year-1' },
      data: { status: 'COMPLETED' },
    });
  });

  it('completes the previous active session regardless of pending results', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue({
      ...activeSession,
      status: 'UPCOMING',
      academicYear: { id: 'year-2', name: '2027', status: 'ACTIVE' },
    });
    prisma.academicSession.findMany.mockResolvedValue([
      { id: 'old-session', name: 'Fall 2025', academicYearId: 'year-1' },
    ]);
    prisma.academicSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.academicSession.count.mockResolvedValue(1);
    prisma.academicSession.update.mockResolvedValue({
      ...activeSession,
      status: 'ACTIVE',
    });
    prisma.academicSession.findFirst.mockResolvedValue(null);
    prisma.academicYear.update.mockResolvedValue({});

    await serviceWith(prisma).activate('session-1');

    expect(prisma.courseEnrollment.count).not.toHaveBeenCalled();
    expect(prisma.assessment.count).not.toHaveBeenCalled();
    expect(prisma.academicSession.updateMany).toHaveBeenCalledWith({
      where: {
        status: 'ACTIVE',
        id: { not: 'session-1' },
      },
      data: { status: 'COMPLETED' },
    });
  });

  it('completes the previous year when activation closes its last session', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue({
      ...activeSession,
      status: 'UPCOMING',
      academicYearId: 'year-2',
      academicYear: { id: 'year-2', name: '2027', status: 'INACTIVE' },
    });
    prisma.academicSession.findMany.mockResolvedValue([
      { id: 'old-session', name: 'Fall 2025', academicYearId: 'year-1' },
    ]);
    prisma.courseEnrollment.count.mockResolvedValue(0);
    prisma.assessment.count.mockResolvedValue(0);
    prisma.academicSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.academicSession.count.mockResolvedValue(0);
    prisma.academicSession.update.mockResolvedValue({
      ...activeSession,
      status: 'ACTIVE',
    });
    prisma.academicSession.findFirst.mockResolvedValue(null);
    prisma.academicYear.update.mockResolvedValue({});

    await serviceWith(prisma).activate('session-1');

    expect(prisma.academicYear.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'year-1' },
      data: { status: 'COMPLETED' },
    });
    expect(prisma.academicYear.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'year-2' },
      data: { status: 'ACTIVE' },
    });
  });

  it('refuses to activate a session in a completed year', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue({
      ...activeSession,
      status: 'UPCOMING',
      academicYear: { id: 'year-1', name: '2026', status: 'COMPLETED' },
    });

    await expect(serviceWith(prisma).activate('session-1')).rejects.toThrow(
      /completed academic year/i,
    );
  });

  it('refuses to delete a session that owns allocations', async () => {
    const prisma = createPrismaMock();
    prisma.academicSession.findUnique.mockResolvedValue(activeSession);
    prisma.studentAcademicRecord.count.mockResolvedValue(0);
    prisma.courseAllocation.count.mockResolvedValue(2);

    await expect(serviceWith(prisma).remove('session-1')).rejects.toThrow(
      /course allocation\(s\) depend on it/i,
    );
    expect(prisma.academicSession.delete).not.toHaveBeenCalled();
  });
});
