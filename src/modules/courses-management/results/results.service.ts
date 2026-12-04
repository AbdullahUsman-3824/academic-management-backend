import { BadRequestException, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { CellValue } from 'exceljs';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  AcademicSessionStatus,
  CourseEnrollmentStatus,
  ResultStatus,
} from '../../../generated/prisma/enums';
import {
  BatchResultSheet,
  buildBulkResultsTemplate,
  BulkResultTemplateRow,
  BulkResultValue,
} from './bulk-results-template.builder';

const BULK_RESULTS_FILE_NAME = 'MLC_Bulk_Results.xlsx';
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ENROLLMENT_ID_HEADER = 'courseenrollmentid';
const RESULT_HEADER = 'result';

export interface BulkEntryTemplateResult {
  buffer: Buffer;
  fileName: string;
}

export interface UploadedExcelFile {
  buffer: Buffer;
  size: number;
  mimetype: string;
  originalname: string;
}

export interface BulkResultImportError {
  sheet: string;
  row: number;
  courseEnrollmentId: string | null;
  errors: string[];
}

export interface BulkResultImportSummary {
  totalRows: number;
  resultsSubmitted: number;
  created: number;
  updated: number;
  skippedBlank: number;
  skippedFinalized: number;
  rejected: number;
  errors: BulkResultImportError[];
}

@Injectable()
export class ResultsService {
  constructor(private readonly prisma: PrismaService) {}

  async generateBulkEntryTemplate(): Promise<BulkEntryTemplateResult> {
    const activeSession = await this.getActiveSession();
    const batches = await this.getEligibleBatches();

    const semesterIds = [
      ...new Set(
        batches
          .map((batch) => batch.currentSemesterId)
          .filter((semesterId): semesterId is string => semesterId !== null),
      ),
    ];

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: {
        academicSessionId: activeSession.id,
        semesterId: { in: semesterIds },
      },
      select: {
        semesterId: true,
        student: {
          select: {
            batchId: true,
            stdRegNumber: true,
            firstName: true,
            middleName: true,
            lastName: true,
          },
        },
        courseEnrollments: {
          where: { status: { not: CourseEnrollmentStatus.DROPPED } },
          select: {
            id: true,
            courseResult: { select: { result: true, status: true } },
            allocation: {
              select: {
                batchCourseAssignment: {
                  select: {
                    course: { select: { code: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { student: { stdRegNumber: 'asc' } },
    });

    const currentSemesterByBatchId = new Map(
      batches.map((batch) => [batch.id, batch.currentSemesterId]),
    );
    const rowsByBatchId = new Map<string, BulkResultTemplateRow[]>();

    for (const record of records) {
      const { student } = record;
      // A batch only contributes records for its own current semester.
      if (currentSemesterByBatchId.get(student.batchId) !== record.semesterId) {
        continue;
      }

      const studentName = [
        student.firstName,
        student.middleName,
        student.lastName,
      ]
        .filter(Boolean)
        .join(' ');

      const enrollments = [...record.courseEnrollments].sort((left, right) =>
        left.allocation.batchCourseAssignment.course.code.localeCompare(
          right.allocation.batchCourseAssignment.course.code,
        ),
      );

      let rows = rowsByBatchId.get(student.batchId);
      if (!rows) {
        rows = [];
        rowsByBatchId.set(student.batchId, rows);
      }

      for (const enrollment of enrollments) {
        const course = enrollment.allocation.batchCourseAssignment.course;
        const courseResult = enrollment.courseResult;
        rows.push({
          courseEnrollmentId: enrollment.id,
          registrationNumber: student.stdRegNumber,
          studentName,
          courseCode: course.code,
          courseName: course.name,
          result: courseResult?.result ?? null,
          finalized: courseResult?.status === ResultStatus.FINALIZED,
        });
      }
    }

    const sheets: BatchResultSheet[] = batches
      .map((batch) => ({
        batchName: batch.name,
        rows: rowsByBatchId.get(batch.id) ?? [],
      }))
      .filter((sheet) => sheet.rows.length > 0);

    if (sheets.length === 0) {
      throw new BadRequestException(
        `No eligible course enrollments found in the active academic session "${activeSession.name}".`,
      );
    }

    const buffer = await buildBulkResultsTemplate(sheets);

    return { buffer, fileName: BULK_RESULTS_FILE_NAME };
  }

  async importBulkResults(
    file: UploadedExcelFile,
  ): Promise<BulkResultImportSummary> {
    this.assertValidUpload(file);

    const workbook = new ExcelJS.Workbook();
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      await workbook.xlsx.load(file.buffer as any);
    } catch {
      throw new BadRequestException('Unable to read the Excel file');
    }
    if (workbook.worksheets.length === 0) {
      throw new BadRequestException('Excel file is empty');
    }

    const activeSession = await this.getActiveSession();
    const batches = await this.getEligibleBatches();
    const eligibleBatchIds = new Set(batches.map((batch) => batch.id));
    const currentSemesterByBatchId = new Map(
      batches.map((batch) => [batch.id, batch.currentSemesterId]),
    );

    const errors: BulkResultImportError[] = [];
    const parsedRows: Array<{
      sheet: string;
      row: number;
      courseEnrollmentId: string;
      result: BulkResultValue;
    }> = [];
    const seenLocations = new Map<string, string>();
    let totalRows = 0;
    let skippedBlank = 0;

    for (const sheet of workbook.worksheets) {
      const columns: Record<string, number> = {};
      sheet.getRow(1).eachCell((cell, columnNumber) => {
        const key = this.cellToString(cell.value)?.toLowerCase();
        if (key) columns[key] = columnNumber;
      });

      const idColumn = columns[ENROLLMENT_ID_HEADER];
      const resultColumn = columns[RESULT_HEADER];
      if (!idColumn || !resultColumn) {
        errors.push({
          sheet: sheet.name,
          row: 1,
          courseEnrollmentId: null,
          errors: [
            `Missing required column(s): ${ENROLLMENT_ID_HEADER}, ${RESULT_HEADER}`,
          ],
        });
        continue;
      }

      for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
        const row = sheet.getRow(rowNumber);
        const courseEnrollmentId = this.cellToString(
          row.getCell(idColumn).value,
        );
        const rawResult = this.cellToString(row.getCell(resultColumn).value);

        if (!courseEnrollmentId && !rawResult) continue;
        totalRows++;

        if (!rawResult) {
          skippedBlank++;
          continue;
        }
        if (!courseEnrollmentId) {
          errors.push({
            sheet: sheet.name,
            row: rowNumber,
            courseEnrollmentId: null,
            errors: [
              'courseEnrollmentId is required when a result is provided',
            ],
          });
          continue;
        }

        const result = rawResult.toUpperCase();
        if (result !== 'PASS' && result !== 'FAIL') {
          errors.push({
            sheet: sheet.name,
            row: rowNumber,
            courseEnrollmentId,
            errors: ['Result must be PASS or FAIL'],
          });
          continue;
        }

        const previousLocation = seenLocations.get(courseEnrollmentId);
        if (previousLocation) {
          errors.push({
            sheet: sheet.name,
            row: rowNumber,
            courseEnrollmentId,
            errors: [
              `Duplicate courseEnrollmentId in workbook (also on ${previousLocation})`,
            ],
          });
          continue;
        }

        seenLocations.set(courseEnrollmentId, `${sheet.name}!${rowNumber}`);
        parsedRows.push({
          sheet: sheet.name,
          row: rowNumber,
          courseEnrollmentId,
          result,
        });
      }
    }

    if (totalRows === 0) {
      throw new BadRequestException(
        'No result rows found in the uploaded workbook',
      );
    }

    const summary: BulkResultImportSummary = {
      totalRows,
      resultsSubmitted: parsedRows.length,
      created: 0,
      updated: 0,
      skippedBlank,
      skippedFinalized: 0,
      rejected: 0,
      errors,
    };

    if (parsedRows.length === 0) {
      summary.rejected = errors.length;
      return summary;
    }

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: { id: { in: parsedRows.map((row) => row.courseEnrollmentId) } },
      select: {
        id: true,
        status: true,
        studentAcademicRecord: {
          select: {
            academicSessionId: true,
            semesterId: true,
            student: { select: { batchId: true } },
          },
        },
        courseResult: { select: { id: true, status: true, result: true } },
      },
    });
    const enrollmentById = new Map(
      enrollments.map((enrollment) => [enrollment.id, enrollment]),
    );

    const pending: Array<{
      sheet: string;
      row: number;
      courseEnrollmentId: string;
      result: BulkResultValue;
      existingResultId: string | null;
    }> = [];

    for (const parsed of parsedRows) {
      const enrollment = enrollmentById.get(parsed.courseEnrollmentId);
      if (!enrollment) {
        errors.push({
          sheet: parsed.sheet,
          row: parsed.row,
          courseEnrollmentId: parsed.courseEnrollmentId,
          errors: ['Course enrollment not found'],
        });
        continue;
      }
      if (enrollment.status === CourseEnrollmentStatus.DROPPED) {
        errors.push({
          sheet: parsed.sheet,
          row: parsed.row,
          courseEnrollmentId: parsed.courseEnrollmentId,
          errors: ['Course enrollment is dropped'],
        });
        continue;
      }

      const record = enrollment.studentAcademicRecord;
      if (record.academicSessionId !== activeSession.id) {
        errors.push({
          sheet: parsed.sheet,
          row: parsed.row,
          courseEnrollmentId: parsed.courseEnrollmentId,
          errors: ['Enrollment is not in the active academic session'],
        });
        continue;
      }

      const batchId = record.student.batchId;
      if (!eligibleBatchIds.has(batchId)) {
        errors.push({
          sheet: parsed.sheet,
          row: parsed.row,
          courseEnrollmentId: parsed.courseEnrollmentId,
          errors: ['Enrollment does not belong to an eligible batch'],
        });
        continue;
      }
      if (currentSemesterByBatchId.get(batchId) !== record.semesterId) {
        errors.push({
          sheet: parsed.sheet,
          row: parsed.row,
          courseEnrollmentId: parsed.courseEnrollmentId,
          errors: ['Enrollment is not in the batch current semester'],
        });
        continue;
      }

      const courseResult = enrollment.courseResult;
      if (courseResult?.status === ResultStatus.FINALIZED) {
        if (courseResult.result === parsed.result) {
          summary.skippedFinalized++;
        } else {
          errors.push({
            sheet: parsed.sheet,
            row: parsed.row,
            courseEnrollmentId: parsed.courseEnrollmentId,
            errors: ['Result is finalized and cannot be overwritten'],
          });
        }
        continue;
      }

      pending.push({
        sheet: parsed.sheet,
        row: parsed.row,
        courseEnrollmentId: parsed.courseEnrollmentId,
        result: parsed.result,
        existingResultId: courseResult?.id ?? null,
      });
    }

    if (pending.length > 0) {
      await this.prisma.$transaction(
        async (tx) => {
          for (const item of pending) {
            if (item.existingResultId) {
              const update = await tx.studentCourseResult.updateMany({
                where: {
                  id: item.existingResultId,
                  status: ResultStatus.DRAFT,
                },
                data: { result: item.result },
              });
              if (update.count === 0) {
                errors.push({
                  sheet: item.sheet,
                  row: item.row,
                  courseEnrollmentId: item.courseEnrollmentId,
                  errors: [
                    'Result was finalized while importing and was not overwritten',
                  ],
                });
              } else {
                summary.updated++;
              }
            } else {
              await tx.studentCourseResult.create({
                data: {
                  courseEnrollmentId: item.courseEnrollmentId,
                  result: item.result,
                  status: ResultStatus.DRAFT,
                },
              });
              summary.created++;
            }
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }

    summary.rejected = errors.length;
    return summary;
  }

  private async getActiveSession(): Promise<{ id: string; name: string }> {
    const activeSession = await this.prisma.academicSession.findFirst({
      where: { status: AcademicSessionStatus.ACTIVE },
      orderBy: { startDate: 'desc' },
      select: { id: true, name: true },
    });
    if (!activeSession) {
      throw new BadRequestException(
        'No active academic session found. Activate an academic session before generating the bulk results template.',
      );
    }
    return activeSession;
  }

  private async getEligibleBatches(): Promise<
    Array<{ id: string; name: string; currentSemesterId: string | null }>
  > {
    const batches = await this.prisma.batch.findMany({
      where: { currentSemesterId: { not: null } },
      select: { id: true, name: true, currentSemesterId: true },
      orderBy: { name: 'asc' },
    });
    if (batches.length === 0) {
      throw new BadRequestException(
        'No batches with a current semester were found.',
      );
    }
    return batches;
  }

  private assertValidUpload(file: UploadedExcelFile): void {
    if (!file?.buffer) {
      throw new BadRequestException('File is required');
    }

    const isXlsx =
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.originalname?.toLowerCase().endsWith('.xlsx');
    if (!isXlsx) {
      throw new BadRequestException('Only .xlsx files are supported');
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new BadRequestException('File size must be less than 5 MB');
    }
  }

  private cellToString(value: CellValue): string | null {
    if (value === null || value === undefined) return null;

    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      const text = String(value).trim();
      return text || null;
    }

    if (typeof value === 'object') {
      if ('text' in value && typeof value.text === 'string') {
        const text = value.text.trim();
        return text || null;
      }
      if ('result' in value) {
        const result = value.result;
        if (
          typeof result === 'string' ||
          typeof result === 'number' ||
          typeof result === 'boolean'
        ) {
          const text = String(result).trim();
          return text || null;
        }
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
    }

    return null;
  }
}
