import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { AcademicProgressionService } from './academic-progression.service';

type MockPrisma = {
  academicSession: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
  semester: { findMany: jest.Mock };
  student: { findMany: jest.Mock; updateMany: jest.Mock; count: jest.Mock };
  studentAcademicRecord: {
    updateMany: jest.Mock;
    createManyAndReturn: jest.Mock;
  };
  courseAllocation: { findMany: jest.Mock };
  courseEnrollment: { findMany: jest.Mock; createMany: jest.Mock };
  batch: { updateMany: jest.Mock };
  $transaction: jest.Mock;
};

function createPrismaMock(): MockPrisma {
  const prisma: Partial<MockPrisma> = {
    academicSession: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(() => Promise.resolve({})),
    },
    semester: { findMany: jest.fn() },
    student: {
      findMany: jest.fn(),
      updateMany: jest.fn(() => Promise.resolve({ count: 0 })),
      count: jest.fn(() => Promise.resolve(0)),
    },
    studentAcademicRecord: {
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
      createManyAndReturn: jest.fn(
        ({ data }: { data: Array<Record<string, unknown>> }) =>
          Promise.resolve(
            data.map((row, index) => ({
              id: `new-rec-${index + 1}`,
              ...row,
            })),
          ),
      ),
    },
    courseAllocation: { findMany: jest.fn(() => Promise.resolve([])) },
    courseEnrollment: {
      findMany: jest.fn(() => Promise.resolve([])),
      createMany: jest.fn(
        ({ data }: { data: Array<Record<string, unknown>> }) =>
          Promise.resolve({ count: data.length }),
      ),
    },
    batch: { updateMany: jest.fn(() => Promise.resolve({ count: 1 })) },
    $transaction: jest.fn(),
  };
  prisma.$transaction!.mockImplementation(
    (arg: (tx: unknown) => Promise<unknown>) => arg(prisma),
  );
  return prisma as MockPrisma;
}

function serviceWith(prisma: MockPrisma) {
  return new AcademicProgressionService(prisma as unknown as PrismaService);
}

const session = { id: 'session-2', name: 'Fall 2026', status: 'ACTIVE' };

const semesters = Array.from({ length: 8 }, (_, index) => ({
  id: `sem-${index + 1}`,
  number: index + 1,
  maxCredits: 21,
}));

function enrollment(options: {
  status?: string;
  finalized?: boolean;
  result?: 'PASS' | 'FAIL' | null;
  courseId?: string;
  code?: string;
  creditHours?: number;
  attemptNumber?: number;
}) {
  return {
    status: options.status ?? 'ENROLLED',
    attemptNumber: options.attemptNumber ?? 1,
    courseResult:
      options.finalized === false
        ? null
        : {
            status: 'FINALIZED',
            result: options.result ?? 'PASS',
          },
    allocation: {
      batchCourseAssignment: {
        courseId: options.courseId ?? 'course-1',
        course: {
          code: options.code ?? 'CS101',
          name: `${options.code ?? 'CS101'} Course`,
          creditHours: options.creditHours ?? 3,
        },
      },
    },
  };
}

function student(options: {
  id?: string;
  reg?: string;
  semester?: number;
  batchId?: string;
  batchName?: string;
  programDuration?: number;
  sectionId?: string;
  sections?: Array<{ id: string; name: string }>;
  enrollments?: ReturnType<typeof enrollment>[];
}) {
  const id = options.id ?? 'student-1';
  const semesterNumber = options.semester ?? 1;
  const sections = options.sections ?? [
    { id: 'sec-1', name: 'A' },
    { id: 'sec-2', name: 'B' },
  ];
  const sectionId = options.sectionId ?? 'sec-1';
  return {
    id,
    stdRegNumber: options.reg ?? 'REG-1',
    firstName: 'Ali',
    middleName: null,
    lastName: 'Khan',
    batchId: options.batchId ?? 'batch-1',
    batch: {
      id: options.batchId ?? 'batch-1',
      name: options.batchName ?? 'BSCS 2024',
      programDuration: options.programDuration ?? 4,
      sections,
    },
    academicRecords: [
      {
        id: `rec-${id}`,
        status: 'ENROLLED',
        semesterId: `sem-${semesterNumber}`,
        semester: {
          id: `sem-${semesterNumber}`,
          number: semesterNumber,
          maxCredits: 21,
        },
        sectionId,
        section: { name: sections.find((s) => s.id === sectionId)?.name ?? 'A' },
        courseEnrollments: options.enrollments ?? [],
      },
    ],
  };
}

function regularAllocation(
  id: string,
  sectionId: string,
  semesterId: string,
  courseId: string,
  code: string,
  creditHours = 3,
  isCompulsory = true,
) {
  return {
    id,
    sectionId,
    type: 'REGULAR',
    batchCourseAssignment: {
      courseId,
      semesterId,
      displayOrder: 0,
      isCompulsory,
      course: { code, creditHours },
    },
  };
}

function retakeAllocation(
  id: string,
  courseId: string,
  code: string,
  sectionId = 'sec-1',
) {
  return {
    id,
    type: 'RETAKE',
    sectionId,
    batchCourseAssignment: {
      batchId: 'batch-1',
      courseId,
      course: { code, creditHours: 3 },
    },
  };
}

function primeSession(prisma: MockPrisma, status = 'ACTIVE') {
  prisma.academicSession.findFirst.mockResolvedValue({ ...session, status });
  prisma.academicSession.findUnique.mockResolvedValue({ ...session, status });
  prisma.semester.findMany.mockResolvedValue(semesters);
}

describe('AcademicProgressionService', () => {
  describe('getPreview', () => {
    it('classifies graduate, promote, repeat and ineligible students', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          id: 's-promote',
          reg: 'REG-1',
          semester: 1,
          enrollments: [enrollment({ result: 'PASS' })],
        }),
        student({
          id: 's-graduate',
          reg: 'REG-2',
          semester: 8,
          enrollments: [enrollment({ result: 'PASS', courseId: 'c-8' })],
        }),
        student({
          id: 's-repeat',
          reg: 'REG-3',
          semester: 8,
          enrollments: [
            enrollment({ courseId: 'c-9', code: 'CS999', result: 'FAIL' }),
          ],
        }),
        student({
          id: 's-pending',
          reg: 'REG-4',
          semester: 8,
          enrollments: [enrollment({ finalized: false })],
        }),
      ]);

      const preview = await serviceWith(prisma).getPreview('session-2');

      expect(preview.totalStudents).toBe(4);
      expect(preview.graduateCount).toBe(1);
      expect(preview.repeatCount).toBe(1);
      expect(preview.ineligibleCount).toBe(1);

      const allStudents = preview.batches[0].transitions.flatMap(
        (transition) => transition.students,
      );
      const byId = new Map(allStudents.map((s) => [s.studentId, s]));
      expect(byId.get('s-promote')?.outcome).toBe('PROMOTE');
      expect(byId.get('s-graduate')?.outcome).toBe('GRADUATE');
      expect(byId.get('s-repeat')?.outcome).toBe('REPEAT');
      expect(byId.get('s-repeat')?.failedCourses).toEqual([
        { courseId: 'c-9', code: 'CS999', name: 'CS999 Course' },
      ]);
      expect(byId.get('s-pending')?.outcome).toBe('INELIGIBLE');
      expect(byId.get('s-pending')?.reason).toContain('not finalized');

      // Both final-semester groups render as a single 8→8 transition.
      const finalTransition = preview.batches[0].transitions.find(
        (transition) => transition.fromSemester === 8,
      );
      expect(finalTransition?.isFinal).toBe(true);
      expect(finalTransition?.count).toBe(3);
    });

    it('exposes the batch active sections for target assignment', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([student({})]);

      const preview = await serviceWith(prisma).getPreview();

      expect(preview.batches[0].sections).toEqual([
        { id: 'sec-1', name: 'A' },
        { id: 'sec-2', name: 'B' },
      ]);
    });

    it('rejects progression into a non-active session', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma, 'COMPLETED');

      await expect(serviceWith(prisma).getPreview()).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('implement', () => {
    it('promotes a student, creates the next record and auto-enrolls in active allocations', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({ enrollments: [enrollment({ result: 'PASS' })] }),
      ]);
      prisma.courseAllocation.findMany.mockResolvedValue([
        regularAllocation('alloc-1', 'sec-1', 'sem-2', 'course-2', 'CS102'),
        regularAllocation('alloc-2', 'sec-1', 'sem-2', 'course-3', 'CS103'),
      ]);
      prisma.student.count.mockResolvedValue(12);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
        sectionAssignments: [
          { studentId: 'student-1', targetSectionId: 'sec-1' },
        ],
      });

      expect(
        prisma.studentAcademicRecord.createManyAndReturn,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            {
              studentId: 'student-1',
              academicSessionId: 'session-2',
              semesterId: 'sem-2',
              sectionId: 'sec-1',
              status: 'ENROLLED',
            },
          ],
        }),
      );
      expect(prisma.studentAcademicRecord.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['rec-student-1'] },
          status: { in: ['ENROLLED', 'REPEATED'] },
        },
        data: { status: 'PROMOTED' },
      });
      expect(prisma.courseEnrollment.createMany).toHaveBeenCalledWith({
        data: [
          {
            studentAcademicRecordId: 'new-rec-1',
            allocationId: 'alloc-1',
            status: 'ENROLLED',
            isExtra: false,
          },
          {
            studentAcademicRecordId: 'new-rec-1',
            allocationId: 'alloc-2',
            status: 'ENROLLED',
            isExtra: false,
          },
        ],
        skipDuplicates: true,
      });
      expect(prisma.batch.updateMany).toHaveBeenCalledWith({
        where: { id: 'batch-1', status: 'ACTIVE' },
        data: { currentSemesterId: 'sem-2' },
      });
      expect(prisma.academicSession.update).toHaveBeenCalledWith({
        where: { id: 'session-2' },
        data: { progressed: true },
      });

      expect(result.createdCount).toBe(1);
      expect(result.enrollmentsCreated).toBe(2);
      expect(result.retakeEnrollmentsCreated).toBe(0);
      expect(result.batchCompleted).toEqual([]);
    });

    it('repeats a failed final semester and re-enrolls the failed course as a reappear', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          semester: 8,
          enrollments: [
            enrollment({ courseId: 'c-fail', code: 'CS999', result: 'FAIL' }),
          ],
        }),
      ]);
      prisma.courseAllocation.findMany.mockImplementation(
        ({ where }: { where: { batchCourseAssignment?: { courseId?: string } } }) =>
          Promise.resolve(
            where?.batchCourseAssignment?.courseId
              ? [retakeAllocation('alloc-retake', 'c-fail', 'CS999')]
              : [],
          ),
      );
      prisma.courseEnrollment.findMany.mockResolvedValue([
        {
          attemptNumber: 1,
          studentAcademicRecord: { studentId: 'student-1' },
          allocation: {
            batchCourseAssignment: { courseId: 'c-fail' },
          },
        },
      ]);
      prisma.student.count.mockResolvedValue(5);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      expect(
        prisma.studentAcademicRecord.createManyAndReturn,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            expect.objectContaining({
              semesterId: 'sem-8',
              status: 'REPEATED',
            }),
          ],
        }),
      );
      expect(prisma.courseEnrollment.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            allocationId: 'alloc-retake',
            status: 'REAPPEAR',
            attemptNumber: 2,
          }),
        ],
        skipDuplicates: true,
      });
      expect(result.repeatedCount).toBe(1);
      expect(result.retakeEnrollmentsCreated).toBe(1);
    });

    it('passes out graduates and completes a batch with no active students', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          semester: 8,
          enrollments: [enrollment({ result: 'PASS' })],
        }),
      ]);
      prisma.student.count.mockResolvedValue(0);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      expect(prisma.student.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['student-1'] },
          status: { equals: 'active', mode: 'insensitive' },
        },
        data: { status: 'graduated' },
      });
      expect(prisma.studentAcademicRecord.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['rec-student-1'] },
          status: { not: 'GRADUATED' },
        },
        data: { status: 'GRADUATED' },
      });
      expect(
        prisma.studentAcademicRecord.createManyAndReturn,
      ).not.toHaveBeenCalled();
      expect(prisma.batch.updateMany).toHaveBeenCalledWith({
        where: { id: 'batch-1', status: 'ACTIVE' },
        data: { status: 'COMPLETED' },
      });
      expect(result.graduatedCount).toBe(1);
      expect(result.batchCompleted).toEqual([
        { id: 'batch-1', name: 'BSCS 2024' },
      ]);
    });

    it('never progresses a final-semester student with unfinalized results', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          semester: 8,
          enrollments: [enrollment({ finalized: false })],
        }),
      ]);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(result.createdCount).toBe(0);
      expect(result.ineligibleCount).toBe(1);
      expect(result.ineligible[0].reason).toContain('not finalized');
    });

    it('allows re-running progression after late result finalization', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          semester: 8,
          enrollments: [enrollment({ result: 'PASS' })],
        }),
      ]);
      prisma.student.count.mockResolvedValue(0);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      expect(result.graduatedCount).toBe(1);
    });

    it('skips excluded groups and reports the skipped count', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({
          id: 's-excluded',
          reg: 'REG-1',
          enrollments: [enrollment({ result: 'PASS' })],
        }),
        student({
          id: 's-kept',
          reg: 'REG-2',
          semester: 2,
          enrollments: [enrollment({ courseId: 'c-2', result: 'PASS' })],
        }),
      ]);
      prisma.student.count.mockResolvedValue(9);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
        excludedGroups: [
          { batchId: 'batch-1', fromSemester: 1, toSemester: 2 },
        ],
      });

      expect(result.skippedCount).toBe(1);
      expect(result.createdCount).toBe(1);
      expect(
        prisma.studentAcademicRecord.createManyAndReturn,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [expect.objectContaining({ studentId: 's-kept' })],
        }),
      );
    });

    it('rejects adjustments for students who are not eligible', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([student({})]);

      await expect(
        serviceWith(prisma).implement({
          academicSessionId: 'session-2',
          adjustments: [{ studentId: 'unknown', targetSemester: 2 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('warns instead of failing when no allocations exist for the target semester', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({ enrollments: [enrollment({ result: 'PASS' })] }),
      ]);
      prisma.student.count.mockResolvedValue(9);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      expect(result.createdCount).toBe(1);
      expect(result.enrollmentsCreated).toBe(0);
      expect(result.warnings.join(' ')).toContain(
        'no active course allocations',
      );
    });

    it('never completes a batch while any ACTIVE student remains', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([
        student({ enrollments: [enrollment({ result: 'PASS' })] }),
      ]);
      // One student of the batch stays ACTIVE outside this run (e.g. no
      // academic record yet), so the cohort is not over.
      prisma.student.count.mockResolvedValue(1);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      // Only the literal ACTIVE status matches: INACTIVE, FROZEN, DROPPED and
      // PASSED_OUT rows can never block or cause completion.
      expect(prisma.student.count).toHaveBeenCalledWith({
        where: {
          batchId: 'batch-1',
          status: { equals: 'active', mode: 'insensitive' },
        },
      });
      expect(prisma.batch.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'COMPLETED' } }),
      );
      expect(prisma.batch.updateMany).toHaveBeenCalledWith({
        where: { id: 'batch-1', status: 'ACTIVE' },
        data: { currentSemesterId: 'sem-2' },
      });
      expect(result.batchCompleted).toEqual([]);
    });

    it('only queries ACTIVE students for progression eligibility', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.student.findMany.mockResolvedValue([]);

      await serviceWith(prisma).getPreview('session-2');

      expect(prisma.student.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { equals: 'active', mode: 'insensitive' },
          }) as unknown,
        }),
      );
    });

    it('keeps compulsory courses enrolled past the cap and trims electives', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.semester.findMany.mockResolvedValue(
        semesters.map((semester) => ({ ...semester, maxCredits: 6 })),
      );
      prisma.student.findMany.mockResolvedValue([
        student({ enrollments: [enrollment({ result: 'PASS' })] }),
      ]);
      prisma.courseAllocation.findMany.mockResolvedValue([
        regularAllocation('alloc-1', 'sec-1', 'sem-2', 'course-2', 'CS102', 4),
        regularAllocation('alloc-2', 'sec-1', 'sem-2', 'course-3', 'CS103', 4),
        regularAllocation(
          'alloc-3',
          'sec-1',
          'sem-2',
          'course-4',
          'CS104',
          4,
          false,
        ),
      ]);
      prisma.student.count.mockResolvedValue(9);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      const [{ data: rows }] = prisma.courseEnrollment.createMany.mock
        .calls[0] as [{ data: Array<{ allocationId: string }> }];
      expect(rows.map((row) => row.allocationId)).toEqual([
        'alloc-1',
        'alloc-2',
      ]);
      expect(result.warnings.join(' ')).toContain('CS104 was not auto-enrolled');
      expect(result.enrollmentsCreated).toBe(2);
    });

    it('enrolls reappear backlogs even when the credit cap is already full', async () => {
      const prisma = createPrismaMock();
      primeSession(prisma);
      prisma.semester.findMany.mockResolvedValue(
        semesters.map((semester) => ({ ...semester, maxCredits: 6 })),
      );
      prisma.student.findMany.mockResolvedValue([
        student({
          semester: 8,
          enrollments: [
            enrollment({ courseId: 'c-fail', code: 'CS999', result: 'FAIL' }),
          ],
        }),
      ]);
      prisma.courseAllocation.findMany.mockImplementation(
        ({ where }: { where: { batchCourseAssignment?: { courseId?: string } } }) =>
          Promise.resolve(
            where?.batchCourseAssignment?.courseId
              ? [retakeAllocation('alloc-retake', 'c-fail', 'CS999')]
              : [
                  regularAllocation(
                    'alloc-full',
                    'sec-1',
                    'sem-8',
                    'course-8',
                    'CS108',
                    6,
                  ),
                ],
          ),
      );
      prisma.student.count.mockResolvedValue(4);

      const result = await serviceWith(prisma).implement({
        academicSessionId: 'session-2',
      });

      const [{ data: rows }] = prisma.courseEnrollment.createMany.mock
        .calls[0] as [{ data: Array<{ allocationId: string }> }];
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            allocationId: 'alloc-full',
            status: 'ENROLLED',
          }),
          expect.objectContaining({
            allocationId: 'alloc-retake',
            status: 'REAPPEAR',
            attemptNumber: 2,
          }),
        ]),
      );
      expect(result.retakeEnrollmentsCreated).toBe(1);
      expect(result.warnings.join(' ')).not.toContain(
        'reappear CS999 was not auto-enrolled',
      );
    });
  });
});
