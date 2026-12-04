import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { CellValue } from 'exceljs';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '../../../generated/prisma/client';
import {
  AcademicSessionStatus,
  CourseEnrollmentStatus,
  CourseResult,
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

  async getEligibleBatchesForPreview() {
    const activeSession = await this.getActiveSession();
    const batches = await this.prisma.batch.findMany({
      where: { currentSemesterId: { not: null } },
      select: { id: true, name: true, currentSemesterId: true },
      orderBy: { name: 'asc' },
    });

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
        student: { batchId: { in: batches.map((batch) => batch.id) } },
      },
      select: {
        semesterId: true,
        student: { select: { id: true, batchId: true } },
        courseEnrollments: {
          where: { status: { not: CourseEnrollmentStatus.DROPPED } },
          select: {
            courseResult: { select: { status: true, result: true } },
          },
        },
      },
    });

    const grouped = new Map<string, typeof records>();
    for (const record of records) {
      const batch = batches.find(
        (item) =>
          item.id === record.student.batchId &&
          item.currentSemesterId === record.semesterId,
      );
      if (!batch) continue;
      grouped.set(batch.id, [...(grouped.get(batch.id) ?? []), record]);
    }

    const eligible = batches.flatMap((batch) => {
      const batchRecords = grouped.get(batch.id) ?? [];
      if (batchRecords.length === 0) return [];

      const studentIds = new Set<string>();
      let totalEnrollments = 0;
      let enteredResults = 0;
      for (const record of batchRecords) {
        studentIds.add(record.student.id);
        for (const enrollment of record.courseEnrollments) {
          totalEnrollments++;
          if (
            enrollment.courseResult?.status === ResultStatus.DRAFT &&
            (enrollment.courseResult.result === CourseResult.PASS ||
              enrollment.courseResult.result === CourseResult.FAIL)
          ) {
            enteredResults++;
          } else if (
            enrollment.courseResult?.status === ResultStatus.FINALIZED &&
            (enrollment.courseResult.result === CourseResult.PASS ||
              enrollment.courseResult.result === CourseResult.FAIL)
          ) {
            enteredResults++;
          }
        }
      }
      if (totalEnrollments === 0) return [];

      const finalizedEnrollments = batchRecords.reduce(
        (count, record) =>
          count +
          record.courseEnrollments.filter(
            (enrollment) =>
              enrollment.courseResult?.status === ResultStatus.FINALIZED,
          ).length,
        0,
      );
      if (finalizedEnrollments === totalEnrollments) return [];

      return [
        {
          id: batch.id,
          name: batch.name,
          totalStudents: studentIds.size,
          totalEnrollments,
          enteredResults,
          pendingResults: totalEnrollments - enteredResults,
        },
      ];
    });

    return { academicSession: activeSession, batches: eligible };
  }

  async previewBatchResults(batchId: string) {
    const activeSession = await this.getActiveSession();
    const context = await this.getBatchReviewContext(
      batchId,
      activeSession.id,
      false,
    );
    const records = await this.prisma.studentAcademicRecord.findMany({
      where: {
        academicSessionId: activeSession.id,
        semesterId: context.batch.currentSemesterId,
        student: { batchId },
      },
      select: {
        section: { select: { name: true } },
        student: {
          select: {
            id: true,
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
                  select: { course: { select: { code: true, name: true } } },
                },
              },
            },
          },
          orderBy: {
            allocation: {
              batchCourseAssignment: { course: { code: 'asc' } },
            },
          },
        },
      },
      orderBy: { student: { stdRegNumber: 'asc' } },
    });

    let totalEnrollments = 0;
    let enteredResults = 0;
    const students = records
      .filter((record) => record.courseEnrollments.length > 0)
      .map((record) => {
        let passCount = 0;
        let failCount = 0;
        let pendingCount = 0;
        const courses = record.courseEnrollments.map((enrollment) => {
          const course = enrollment.allocation.batchCourseAssignment.course;
          const courseResult = enrollment.courseResult;
          const result =
            courseResult?.status === ResultStatus.FINALIZED
              ? null
              : courseResult?.result ?? null;
          if (result === CourseResult.PASS) passCount++;
          else if (result === CourseResult.FAIL) failCount++;
          else pendingCount++;
          totalEnrollments++;
          if (result !== null) enteredResults++;
          return {
            courseEnrollmentId: enrollment.id,
            courseCode: course.code,
            courseName: course.name,
            result,
          };
        });
        const studentName = [
          record.student.firstName,
          record.student.middleName,
          record.student.lastName,
        ]
          .filter(Boolean)
          .join(' ');
        return {
          studentId: record.student.id,
          registrationNumber: record.student.stdRegNumber,
          name: studentName,
          section: record.section.name,
          summary: { passCount, failCount, pendingCount },
          courses,
        };
      });

    return {
      batch: { id: context.batch.id, name: context.batch.name },
      academicSession: activeSession,
      summary: {
        totalStudents: students.length,
        totalEnrollments,
        enteredResults,
        pendingResults: totalEnrollments - enteredResults,
      },
      students,
    };
  }

  async finalizeBatchResults(
    batchId: string,
    changes: Array<{ courseEnrollmentId: string; result: CourseResult }>,
    finalizedBy: string,
  ) {
    const changeIds = changes.map((change) => change.courseEnrollmentId);
    if (new Set(changeIds).size !== changeIds.length) {
      throw new BadRequestException(
        'Duplicate courseEnrollmentIds are not allowed',
      );
    }
    if (changes.some((change) => !Object.values(CourseResult).includes(change.result))) {
      throw new BadRequestException('Result must be PASS or FAIL');
    }

    const activeSession = await this.getActiveSession();

    return this.prisma.$transaction(
      async (tx) => {
        if ('$queryRaw' in tx) {
          await tx.$queryRaw`SELECT id FROM batches WHERE id = ${batchId}::uuid FOR UPDATE`;
        }

        const batch = await tx.batch.findUnique({
          where: { id: batchId },
          select: { id: true, name: true, currentSemesterId: true },
        });
        if (!batch) throw new NotFoundException('Batch not found');
        if (!batch.currentSemesterId) {
          throw new BadRequestException(
            'Batch is not assigned to a current semester',
          );
        }

        const records = await tx.studentAcademicRecord.findMany({
          where: {
            academicSessionId: activeSession.id,
            semesterId: batch.currentSemesterId,
            student: { batchId },
          },
          select: {
            student: { select: { id: true } },
            courseEnrollments: {
              where: { status: { not: CourseEnrollmentStatus.DROPPED } },
              select: {
                id: true,
                status: true,
                courseResult: { select: { id: true, status: true, result: true } },
              },
            },
          },
        });

        const enrollments = records.flatMap((record) =>
          record.courseEnrollments.map((enrollment) => ({ ...enrollment, record })),
        );
        if (enrollments.length === 0) {
          throw new BadRequestException(
            'Batch has no eligible course enrollments in the active academic session',
          );
        }
        if (
          enrollments.some(
            (enrollment) =>
              enrollment.courseResult?.status === ResultStatus.FINALIZED,
          )
        ) {
          throw new ConflictException(
            'Batch results have already been finalized for this academic session',
          );
        }

        const enrollmentById = new Map(
          enrollments.map((enrollment) => [enrollment.id, enrollment]),
        );
        for (const change of changes) {
          const enrollment = enrollmentById.get(change.courseEnrollmentId);
          if (!enrollment) {
            throw new BadRequestException(
              'Course enrollment does not belong to this batch and academic session',
            );
          }
          if (enrollment.courseResult?.status === ResultStatus.FINALIZED) {
            throw new ConflictException(
              'A finalized result cannot be edited',
            );
          }
        }

        for (const change of changes) {
          const enrollment = enrollmentById.get(change.courseEnrollmentId)!;
          if (enrollment.courseResult) {
            const correction = await tx.studentCourseResult.updateMany({
              where: { id: enrollment.courseResult.id, status: ResultStatus.DRAFT },
              data: { result: change.result },
            });
            if (correction.count === 0) {
              throw new ConflictException(
                'A result was finalized or modified concurrently',
              );
            }
          } else {
            await tx.studentCourseResult.create({
              data: {
                courseEnrollmentId: change.courseEnrollmentId,
                result: change.result,
                status: ResultStatus.DRAFT,
              },
            });
          }
        }

        const finalizedAt = new Date();
        let passCount = 0;
        let failCount = 0;
        for (const enrollment of enrollments) {
          let result = enrollment.courseResult?.result;
          const change = changes.find(
            (item) => item.courseEnrollmentId === enrollment.id,
          );
          if (change) result = change.result;
          if (result !== CourseResult.PASS && result !== CourseResult.FAIL) {
            throw new BadRequestException(
              'Batch cannot be finalized because a course result is missing or invalid',
            );
          }
          if (result === CourseResult.PASS) passCount++;
          else failCount++;

          const finalized = await tx.studentCourseResult.updateMany({
            where: {
              courseEnrollmentId: enrollment.id,
              status: ResultStatus.DRAFT,
              result: { in: [CourseResult.PASS, CourseResult.FAIL] },
            },
            data: {
              status: ResultStatus.FINALIZED,
              finalizedAt,
              finalizedBy,
            },
          });
          if (finalized.count === 0) {
            throw new ConflictException(
              'A course result changed concurrently and was not finalized',
            );
          }

          const enrollmentStatus =
            enrollment.status === CourseEnrollmentStatus.REAPPEAR
              ? result === CourseResult.PASS
                ? CourseEnrollmentStatus.COMPLETED
                : CourseEnrollmentStatus.REAPPEAR
              : result === CourseResult.PASS
                ? CourseEnrollmentStatus.COMPLETED
                : CourseEnrollmentStatus.FAILED;
          await tx.courseEnrollment.update({
            where: { id: enrollment.id },
            data: { status: enrollmentStatus },
          });
        }

        return {
          batchId,
          academicSessionId: activeSession.id,
          totalStudents: new Set(
            records.map((record) => record.student.id),
          ).size,
          totalResults: enrollments.length,
          passCount,
          failCount,
          finalizedAt: finalizedAt.toISOString(),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async getBatchResultHistory(batchId: string, academicSessionId: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');

    const academicSession = await this.prisma.academicSession.findUnique({
      where: { id: academicSessionId },
      select: { id: true, name: true },
    });
    if (!academicSession) {
      throw new NotFoundException('Academic session not found');
    }

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: {
        academicSessionId,
        student: { batchId },
      },
      select: {
        section: { select: { name: true } },
        student: {
          select: {
            id: true,
            stdRegNumber: true,
            firstName: true,
            middleName: true,
            lastName: true,
          },
        },
        courseEnrollments: {
          where: {
            status: { not: CourseEnrollmentStatus.DROPPED },
            courseResult: { status: ResultStatus.FINALIZED },
          },
          select: {
            id: true,
            courseResult: {
              select: {
                result: true,
                finalizedAt: true,
                finalizedByUser: { select: { id: true, username: true } },
              },
            },
            allocation: {
              select: {
                batchCourseAssignment: {
                  select: { course: { select: { code: true, name: true } } },
                },
              },
            },
          },
          orderBy: {
            allocation: {
              batchCourseAssignment: { course: { code: 'asc' } },
            },
          },
        },
      },
      orderBy: { student: { stdRegNumber: 'asc' } },
    });

    const studentsWithResults = records.filter(
      (record) => record.courseEnrollments.length > 0,
    );
    let totalEnrollments = 0;
    let passCount = 0;
    let failCount = 0;
    let finalizedAt: Date | null = null;
    let finalizedBy: { id: string; name: string } | null = null;

    const students = studentsWithResults.map((record) => {
      let studentPassCount = 0;
      let studentFailCount = 0;
      const courses = record.courseEnrollments.map((enrollment) => {
        const course = enrollment.allocation.batchCourseAssignment.course;
        const result = enrollment.courseResult?.result ?? null;
        if (result === CourseResult.PASS) {
          passCount++;
          studentPassCount++;
        } else if (result === CourseResult.FAIL) {
          failCount++;
          studentFailCount++;
        }
        totalEnrollments++;
        const courseFinalizedAt = enrollment.courseResult?.finalizedAt;
        if (courseFinalizedAt && (!finalizedAt || courseFinalizedAt > finalizedAt)) {
          finalizedAt = courseFinalizedAt;
        }
        const user = enrollment.courseResult?.finalizedByUser;
        if (user && !finalizedBy) {
          finalizedBy = { id: user.id, name: user.username };
        }
        return {
          courseEnrollmentId: enrollment.id,
          courseCode: course.code,
          courseName: course.name,
          result,
        };
      });
      const name = [
        record.student.firstName,
        record.student.middleName,
        record.student.lastName,
      ]
        .filter(Boolean)
        .join(' ');
      return {
        studentId: record.student.id,
        registrationNumber: record.student.stdRegNumber,
        name,
        section: record.section.name,
        summary: { passCount: studentPassCount, failCount: studentFailCount },
        courses,
      };
    });

    const finalizedAtIso =
      (finalizedAt as Date | null)?.toISOString() ?? null;

    return {
      batch,
      academicSession,
      finalizedAt: finalizedAtIso,
      finalizedBy,
      summary: {
        totalStudents: students.length,
        totalEnrollments,
        passCount,
        failCount,
      },
      students,
    };
  }

  private async getBatchReviewContext(
    batchId: string,
    academicSessionId: string,
    allowFinalized: boolean,
  ): Promise<{ batch: { id: string; name: string; currentSemesterId: string } }> {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true, currentSemesterId: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');
    if (!batch.currentSemesterId) {
      throw new BadRequestException(
        'Batch is not assigned to a current semester',
      );
    }

    const records = await this.prisma.studentAcademicRecord.findMany({
      where: {
        academicSessionId,
        semesterId: batch.currentSemesterId,
        student: { batchId },
      },
      select: {
        courseEnrollments: {
          where: { status: { not: CourseEnrollmentStatus.DROPPED } },
          select: {
            courseResult: { select: { status: true } },
          },
        },
      },
    });
    const enrollments = records.flatMap((record) => record.courseEnrollments);
    if (enrollments.length === 0) {
      throw new BadRequestException(
        'Batch has no eligible course enrollments in the active academic session',
      );
    }
    if (!allowFinalized && enrollments.every(
      (enrollment) =>
        enrollment.courseResult?.status === ResultStatus.FINALIZED,
    )) {
      throw new ConflictException(
        'Batch results have already been finalized for this academic session',
      );
    }

    return { batch: batch as { id: string; name: string; currentSemesterId: string } };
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
