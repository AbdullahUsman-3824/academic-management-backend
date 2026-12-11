import ExcelJS from 'exceljs';
import type { Row, Worksheet } from 'exceljs';

export type BulkResultValue = 'PASS' | 'FAIL';

export interface BulkResultTemplateRow {
  courseEnrollmentId: string;
  registrationNumber: string;
  studentName: string;
  courseCode: string;
  courseName: string;
  result: BulkResultValue | null;
  finalized: boolean;
}

export interface BatchResultSheet {
  batchName: string;
  rows: BulkResultTemplateRow[];
}

const MAX_WORKSHEET_NAME_LENGTH = 31;

const HEADERS = [
  'Registration Number',
  'Student Name',
  'Course Code',
  'Course Name',
  'Result',
  'courseEnrollmentId',
] as const;

const RESULT_COLUMN = 5;
const ENROLLMENT_ID_COLUMN = 6;

const HEADER_FILL = 'FF1F4E79';
const RESULT_FILL = 'FFFFF2CC';
const FINALIZED_ROW_FILL = 'FFF2F2F2';
const FINALIZED_RESULT_FILL = 'FFE7E6E6';
const BORDER_COLOR = 'FFBFC9D9';

const MIN_COLUMN_WIDTHS = [20, 24, 12, 24];
const MAX_COLUMN_WIDTHS = [26, 36, 20, 50];

const thinBorder = {
  top: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
  left: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
  bottom: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
  right: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
};

export async function buildBulkResultsTemplate(
  sheets: BatchResultSheet[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Academic Management System';
  workbook.created = new Date();

  const usedNames = new Set<string>();
  for (const sheet of sheets) {
    await addResultsWorksheet(workbook, sheet, usedNames);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

async function addResultsWorksheet(
  workbook: ExcelJS.Workbook,
  { batchName, rows }: BatchResultSheet,
  usedNames: Set<string>,
): Promise<void> {
  const worksheet = workbook.addWorksheet(
    uniqueWorksheetName(batchName, usedNames),
    {
      views: [{ state: 'frozen', ySplit: 1 }],
    },
  );

  worksheet.addRow([...HEADERS]);
  for (const row of rows) {
    worksheet.addRow([
      row.registrationNumber,
      row.studentName,
      row.courseCode,
      row.courseName,
      row.result,
      row.courseEnrollmentId,
    ]);
  }

  const lastRow = worksheet.rowCount;
  styleHeaderRow(worksheet.getRow(1));
  for (let rowNumber = 2; rowNumber <= lastRow; rowNumber++) {
    styleDataRow(worksheet.getRow(rowNumber), rows[rowNumber - 2].finalized);
  }

  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: lastRow, column: RESULT_COLUMN },
  };

  applyColumnWidths(worksheet, rows);

  // Lock student data and identifiers; only Result cells are unlocked.
  await worksheet.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    autoFilter: true,
    sort: true,
  });
}

function styleHeaderRow(row: Row): void {
  row.height = 22;
  for (let column = 1; column <= HEADERS.length; column++) {
    const cell = row.getCell(column);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: HEADER_FILL },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: column === RESULT_COLUMN ? 'center' : 'left',
    };
    cell.border = thinBorder;
  }

  row.getCell(RESULT_COLUMN).note =
    'Yellow = editable until finalized. Gray = finalized and read-only.';
}

function styleDataRow(row: Row, finalized: boolean): void {
  for (let column = 1; column <= HEADERS.length; column++) {
    const cell = row.getCell(column);
    cell.font = { size: 11 };
    cell.alignment = {
      vertical: 'middle',
      horizontal: column === RESULT_COLUMN ? 'center' : 'left',
    };
    cell.border = thinBorder;
  }

  const resultCell = row.getCell(RESULT_COLUMN);

  if (finalized) {
    for (let column = 1; column <= ENROLLMENT_ID_COLUMN; column++) {
      row.getCell(column).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: FINALIZED_ROW_FILL },
      };
    }
    resultCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: FINALIZED_RESULT_FILL },
    };
    resultCell.font = { bold: true, size: 11, color: { argb: 'FF404040' } };
    resultCell.note = 'Finalized result - read-only.';
    return;
  }

  resultCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: RESULT_FILL },
  };
  resultCell.protection = { locked: false };
  resultCell.dataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: ['"PASS,FAIL"'],
    showErrorMessage: true,
    errorStyle: 'error',
    errorTitle: 'Invalid result',
    error: 'Select PASS or FAIL from the dropdown.',
    showInputMessage: true,
    promptTitle: 'Result',
    prompt: 'Select PASS or FAIL.',
  };
}

function applyColumnWidths(
  worksheet: Worksheet,
  rows: BulkResultTemplateRow[],
): void {
  const columns = [
    { header: HEADERS[0], values: rows.map((row) => row.registrationNumber) },
    { header: HEADERS[1], values: rows.map((row) => row.studentName) },
    { header: HEADERS[2], values: rows.map((row) => row.courseCode) },
    { header: HEADERS[3], values: rows.map((row) => row.courseName) },
  ];

  columns.forEach(({ header, values }, index) => {
    const longest = values.reduce(
      (max, value) => Math.max(max, value.length),
      header.length,
    );
    worksheet.getColumn(index + 1).width = Math.min(
      MAX_COLUMN_WIDTHS[index],
      Math.max(MIN_COLUMN_WIDTHS[index], longest + 2),
    );
  });

  worksheet.getColumn(RESULT_COLUMN).width = 14;
  worksheet.getColumn(ENROLLMENT_ID_COLUMN).width = 40;
  worksheet.getColumn(ENROLLMENT_ID_COLUMN).hidden = true;
}

function uniqueWorksheetName(
  batchName: string,
  usedNames: Set<string>,
): string {
  const base = toWorksheetName(batchName);
  let candidate = base;
  let suffix = 2;

  // Excel worksheet names are case-insensitive and limited to 31 characters.
  while (usedNames.has(candidate.toLowerCase())) {
    const marker = ` (${suffix++})`;
    candidate = `${base.slice(0, MAX_WORKSHEET_NAME_LENGTH - marker.length)}${marker}`;
  }

  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function toWorksheetName(batchName: string): string {
  const sanitized = batchName
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_WORKSHEET_NAME_LENGTH);

  return sanitized || 'Results';
}
