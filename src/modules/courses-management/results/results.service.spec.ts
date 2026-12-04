import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import ExcelJS from 'exceljs';
import { ResultsService } from './results.service';
import { PrismaService } from '../../../database/prisma.service';

describe('ResultsService', () => {
  let service: ResultsService;

  const prismaMock = {
    batch: { findMany: jest.fn() },
    academicSession: { findFirst: jest.fn() },
    studentAcademicRecord: { findMany: jest.fn() },
    courseEnrollment: { findMany: jest.fn() },
    studentCourseResult: { updateMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn(),
  };

  const enrollment = (
    id: string,
    code: string,
    name: string,
    courseResult: { result: 'PASS' | 'FAIL' | null; status: string } | null = null,
  ) => ({
    id,
    courseResult,
    allocation: { batchCourseAssignment: { course: { code, name } } },
  });

  const activeSession = { id: 'session-1', name: '2025-2026' };
  const batch = { id: 'b1', name: 'SP23', currentSemesterId: 'sem-1' };

  beforeEach(async () => {
    jest.resetAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (client: typeof prismaMock) => Promise<void>) =>
        callback(prismaMock),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResultsService,
        { provide: PrismaService, useValue: prismaMock },
      ],
    }).compile();

    service = module.get<ResultsService>(ResultsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateBulkEntryTemplate', () => {
    it('throws when there is no active academic session', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(null);

      await expect(service.generateBulkEntryTemplate()).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws when no batch has a current semester', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([]);

      await expect(service.generateBulkEntryTemplate()).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws when no enrollment is eligible', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([batch]);
      prismaMock.studentAcademicRecord.findMany.mockResolvedValue([]);

      await expect(service.generateBulkEntryTemplate()).rejects.toThrow(
        BadRequestException,
      );
    });

    it('populates results and distinguishes finalized from editable rows', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([
        batch,
        { id: 'b2', name: 'SP24', currentSemesterId: 'sem-1' },
      ]);
      prismaMock.studentAcademicRecord.findMany.mockResolvedValue([
        {
          semesterId: 'sem-1',
          student: {
            batchId: 'b1',
            stdRegNumber: 'SP23-001',
            firstName: 'Ali',
            middleName: null,
            lastName: 'Ahmed',
          },
          courseEnrollments: [
            enrollment('e1', 'CS102', 'Database', {
              result: 'FAIL',
              status: 'DRAFT',
            }),
            enrollment('e2', 'CS101', 'Programming', {
              result: 'PASS',
              status: 'FINALIZED',
            }),
            enrollment('e3', 'PHY201', 'Physics'),
          ],
        },
        {
          semesterId: 'sem-1',
          student: {
            batchId: 'b2',
            stdRegNumber: 'SP24-001',
            firstName: 'Ahmed',
            middleName: null,
            lastName: 'Khan',
          },
          courseEnrollments: [enrollment('e4', 'MTH101', 'Mathematics')],
        },
      ]);

      const result = await service.generateBulkEntryTemplate();
      expect(result.fileName).toBe('MLC_Bulk_Results.xlsx');

      const workbook = new ExcelJS.Workbook();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      await workbook.xlsx.load(result.buffer as any);

      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
        'SP23',
        'SP24',
      ]);

      const sp23 = workbook.getWorksheet('SP23');
      expect(sp23?.rowCount).toBe(4); // header + 3 enrollments
      expect(sp23?.getCell('C2').value).toBe('CS101');
      expect(sp23?.getCell('E2').value).toBe('PASS');
      expect(sp23?.getCell('E2').fill).toMatchObject({
        fgColor: { argb: 'FFE7E6E6' },
      });
      expect(sp23?.getCell('E2').dataValidation).toBeUndefined();
      expect(sp23?.getCell('E3').value).toBe('FAIL');
      expect(sp23?.getCell('E3').fill).toMatchObject({
        fgColor: { argb: 'FFFFF2CC' },
      });
      expect(sp23?.getCell('E3').protection.locked).toBe(false);
      expect(sp23?.getCell('E3').dataValidation.formulae).toEqual([
        '"PASS,FAIL"',
      ]);
      expect(sp23?.getCell('E4').value).toBeNull();
      expect(sp23?.getCell('F2').value).toBe('e2');
      expect(sp23?.getColumn(6).hidden).toBe(true);
    });

    it('keeps worksheet names unique when sanitized names collide', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([
        { id: 'b1', name: 'SP23/A', currentSemesterId: 'sem-1' },
        { id: 'b2', name: 'SP23?A', currentSemesterId: 'sem-1' },
      ]);
      prismaMock.studentAcademicRecord.findMany.mockResolvedValue([
        {
          semesterId: 'sem-1',
          student: {
            batchId: 'b1',
            stdRegNumber: 'SP23-001',
            firstName: 'Ali',
            middleName: null,
            lastName: 'Ahmed',
          },
          courseEnrollments: [enrollment('e1', 'CS101', 'Programming')],
        },
        {
          semesterId: 'sem-1',
          student: {
            batchId: 'b2',
            stdRegNumber: 'SP23-002',
            firstName: 'Sara',
            middleName: null,
            lastName: 'Khan',
          },
          courseEnrollments: [enrollment('e2', 'CS102', 'Database')],
        },
      ]);

      const result = await service.generateBulkEntryTemplate();

      const workbook = new ExcelJS.Workbook();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      await workbook.xlsx.load(result.buffer as any);

      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
        'SP23 A',
        'SP23 A (2)',
      ]);
    });
  });

  describe('importBulkResults', () => {
    const buildWorkbook = async (
      rows: Array<[string | null, string | null]>,
    ): Promise<Buffer> => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('SP23');
      sheet.addRow([
        'Registration Number',
        'Student Name',
        'Course Code',
        'Course Name',
        'Result',
        'courseEnrollmentId',
      ]);
      for (const [result, courseEnrollmentId] of rows) {
        sheet.addRow([
          'SP23-001',
          'Ali Ahmed',
          'CS101',
          'Programming',
          result,
          courseEnrollmentId,
        ]);
      }
      return Buffer.from(await workbook.xlsx.writeBuffer());
    };

    const context = {
      status: 'enrolled',
      studentAcademicRecord: {
        academicSessionId: 'session-1',
        semesterId: 'sem-1',
        student: { batchId: 'b1' },
      },
    };

    it('creates drafts, updates existing drafts, skips finalized and blank rows', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([batch]);
      prismaMock.courseEnrollment.findMany.mockResolvedValue([
        { id: 'e1', ...context, courseResult: null },
        {
          id: 'e2',
          ...context,
          courseResult: { id: 'r2', status: 'DRAFT', result: 'FAIL' },
        },
        {
          id: 'e3',
          ...context,
          courseResult: { id: 'r3', status: 'FINALIZED', result: 'PASS' },
        },
        {
          id: 'e4',
          ...context,
          courseResult: { id: 'r4', status: 'FINALIZED', result: 'PASS' },
        },
        { id: 'e5', ...context, courseResult: null },
        { id: 'e6', ...context, courseResult: null },
      ]);
      prismaMock.studentCourseResult.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.studentCourseResult.create.mockResolvedValue({});

      const buffer = await buildWorkbook([
        ['PASS', 'e1'],
        ['fail', 'e2'],
        ['PASS', 'e3'],
        ['FAIL', 'e4'],
        ['PASS', 'missing-enrollment'],
        ['MAYBE', 'e6'],
        [null, 'e5'],
      ]);

      const summary = await service.importBulkResults({
        buffer,
        size: buffer.length,
        mimetype:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        originalname: 'MLC_Bulk_Results.xlsx',
      });

      expect(summary.totalRows).toBe(7);
      expect(summary.created).toBe(1);
      expect(summary.updated).toBe(1);
      expect(summary.skippedBlank).toBe(1);
      expect(summary.skippedFinalized).toBe(1);
      expect(summary.rejected).toBe(3);
      expect(summary.errors.map((error) => error.courseEnrollmentId)).toEqual(
        expect.arrayContaining(['missing-enrollment', 'e4', 'e6']),
      );

      expect(prismaMock.studentCourseResult.create).toHaveBeenCalledWith({
        data: {
          courseEnrollmentId: 'e1',
          result: 'PASS',
          status: 'DRAFT',
        },
      });
      expect(prismaMock.studentCourseResult.updateMany).toHaveBeenCalledWith({
        where: { id: 'r2', status: 'DRAFT' },
        data: { result: 'FAIL' },
      });
    });

    it('does not overwrite or update finalized results', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([batch]);
      prismaMock.courseEnrollment.findMany.mockResolvedValue([
        {
          id: 'e1',
          ...context,
          courseResult: { id: 'r1', status: 'FINALIZED', result: 'PASS' },
        },
      ]);

      const buffer = await buildWorkbook([['FAIL', 'e1']]);

      const summary = await service.importBulkResults({
        buffer,
        size: buffer.length,
        mimetype:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        originalname: 'MLC_Bulk_Results.xlsx',
      });

      expect(summary.rejected).toBe(1);
      expect(summary.created).toBe(0);
      expect(summary.updated).toBe(0);
      expect(prismaMock.studentCourseResult.create).not.toHaveBeenCalled();
      expect(prismaMock.studentCourseResult.updateMany).not.toHaveBeenCalled();
    });

    it('rejects rows whose enrollment is outside the active academic context', async () => {
      prismaMock.academicSession.findFirst.mockResolvedValue(activeSession);
      prismaMock.batch.findMany.mockResolvedValue([batch]);
      prismaMock.courseEnrollment.findMany.mockResolvedValue([
        {
          id: 'e1',
          status: 'enrolled',
          studentAcademicRecord: {
            academicSessionId: 'other-session',
            semesterId: 'sem-1',
            student: { batchId: 'b1' },
          },
          courseResult: null,
        },
      ]);

      const buffer = await buildWorkbook([['PASS', 'e1']]);

      const summary = await service.importBulkResults({
        buffer,
        size: buffer.length,
        mimetype:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        originalname: 'MLC_Bulk_Results.xlsx',
      });

      expect(summary.created).toBe(0);
      expect(summary.rejected).toBe(1);
      expect(summary.errors[0].errors).toEqual([
        'Enrollment is not in the active academic session',
      ]);
    });

    it('rejects non-xlsx uploads', async () => {
      const buffer = Buffer.from('not excel');

      await expect(
        service.importBulkResults({
          buffer,
          size: buffer.length,
          mimetype: 'text/plain',
          originalname: 'results.csv',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
