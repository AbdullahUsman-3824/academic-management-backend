import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { CellValue as ExcelCellValue } from 'exceljs';
import {
  ENTITY_DEFINITIONS,
  INSTRUCTIONS_SHEET,
  STUDENT_SHEET_FIELD,
  sheetNameFor,
  type EntityDefinition,
  type EntityKey,
} from '../constants/entity-definitions';
import {
  ROW_NUMBER_KEY,
  ROW_SHEET_KEY,
  type CellValue,
  type DatasetStore,
  type NormalizedRow,
} from '../types/initialization.types';

export interface ParsedUpload {
  headers: string[];
  rows: Record<string, CellValue>[];
}

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const TEMPLATE_ROWS = 201;

/** Column that carries each student row's batch, filled from its sheet name. */
const STUDENT_SHEET_HEADER = 'Batch';

export function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function asText(value: ExcelCellValue | undefined): string | null {
  if (value === null || value === undefined) return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }

  if (typeof value === 'number') {
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }

  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      const text = value.richText
        .map((part) => part.text)
        .join('')
        .trim();
      return text || null;
    }
    if ('text' in value && typeof value.text === 'string') {
      const text = value.text.trim();
      return text || null;
    }
    if ('result' in value) {
      return asText(value.result);
    }
  }

  return null;
}

export function parseDateValue(input: string | null): string | null {
  if (!input) return null;
  const value = input.trim();
  if (!value) return null;

  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
      ? date.toISOString().slice(0, 10)
      : null;
  }

  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(value);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
      ? date.toISOString().slice(0, 10)
      : null;
  }

  if (/^\d{5}(\.\d+)?$/.test(value)) {
    const serial = Number(value);
    if (serial > 20000 && serial < 80000) {
      const date = new Date(Math.round((serial - 25569) * 86_400_000));
      return date.toISOString().slice(0, 10);
    }
  }

  return null;
}

export function parseIntValue(input: string | null): number | null {
  if (!input) return null;
  const value = input.trim();
  if (!/^-?\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function parseBooleanValue(input: string | null): boolean | null {
  if (!input) return null;
  const value = input.trim().toLowerCase();
  if (['true', 'yes', 'y', '1', 'active'].includes(value)) return true;
  if (['false', 'no', 'n', '0', 'inactive'].includes(value)) return false;
  return null;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function uniqueHeaders(rawHeaders: string[]): string[] {
  const used = new Map<string, number>();
  return rawHeaders.map((raw) => {
    const label = raw.trim();
    const count = (used.get(label) ?? 0) + 1;
    used.set(label, count);
    return count === 1 ? label : `${label} (${count})`;
  });
}

function buildRowsFromMatrix(
  matrix: string[][],
  rowNumbers?: number[],
): ParsedUpload {
  if (matrix.length === 0) {
    throw new BadRequestException('The uploaded file has no header row');
  }

  const headerRowIndex = matrix.findIndex((row) =>
    row.some((cell) => cell && cell.trim()),
  );
  if (headerRowIndex === -1) {
    throw new BadRequestException('The uploaded file is empty');
  }

  const rawHeaders = matrix[headerRowIndex];
  const keepIndexes: number[] = [];
  const labels: string[] = [];
  rawHeaders.forEach((header, index) => {
    if (header && header.trim()) {
      keepIndexes.push(index);
      labels.push(header.trim());
    }
  });
  if (labels.length === 0) {
    throw new BadRequestException('The uploaded file has no column headers');
  }
  const headers = uniqueHeaders(labels);

  const rows: Record<string, CellValue>[] = [];
  for (let r = headerRowIndex + 1; r < matrix.length; r++) {
    const matrixRow = matrix[r];
    const row: Record<string, CellValue> = {};
    let hasValue = false;

    keepIndexes.forEach((columnIndex, position) => {
      const cell = matrixRow[columnIndex];
      const value = typeof cell === 'string' ? cell.trim() : null;
      row[headers[position]] = value ? value : null;
      if (value) hasValue = true;
    });

    if (hasValue) {
      row[ROW_NUMBER_KEY] = String(rowNumbers?.[r] ?? r + 1);
      rows.push(row);
    }
  }

  return { headers, rows };
}

function readWorksheet(worksheet: ExcelJS.Worksheet): {
  matrix: string[][];
  rowNumbers: number[];
} {
  const matrix: string[][] = [];
  const rowNumbers: number[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const values: string[] = [];
    for (let column = 1; column <= worksheet.columnCount; column++) {
      const text = asText(row.getCell(column).value);
      values.push(text ?? '');
    }
    matrix.push(values);
    rowNumbers.push(rowNumber);
  });
  return { matrix, rowNumbers };
}

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  // The type declaration only accepts the Node buffer variant loosely.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  await workbook.xlsx.load(Buffer.from(buffer) as any);
  return workbook;
}

function assertFile(file: { buffer: Buffer; size: number }) {
  if (!file?.buffer) {
    throw new BadRequestException('File is required');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new BadRequestException('File size must be less than 10 MB');
  }
}

function isXlsxFile(file: { mimetype: string; originalname: string }) {
  return (
    file.originalname.toLowerCase().endsWith('.xlsx') ||
    file.mimetype ===
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}

export async function parseUpload(file: {
  buffer: Buffer;
  size: number;
  mimetype: string;
  originalname: string;
}): Promise<ParsedUpload> {
  assertFile(file);

  const name = file.originalname.toLowerCase();
  const isXlsx = isXlsxFile(file);
  const isCsv =
    name.endsWith('.csv') ||
    file.mimetype === 'text/csv' ||
    file.mimetype === 'text/plain';

  if (!isXlsx && !isCsv) {
    throw new BadRequestException(
      'Only .xlsx and .csv files are supported',
    );
  }

  if (isCsv) {
    const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    return buildRowsFromMatrix(parseCsv(text));
  }

  const workbook = await loadWorkbook(file.buffer);
  const worksheet = workbook.worksheets.find(
    (sheet) => sheet.name !== INSTRUCTIONS_SHEET,
  );
  if (!worksheet) {
    throw new BadRequestException('Excel file contains no worksheet');
  }

  const { matrix, rowNumbers } = readWorksheet(worksheet);
  return buildRowsFromMatrix(matrix, rowNumbers);
}

/**
 * Students arrive as one worksheet per batch. The sheet name identifies the
 * batch, so every row gets a Batch value from it. Rows where only the
 * prefilled Semester cell has a value are blank template rows and are dropped.
 */
export async function parseStudentWorkbook(
  file: {
    buffer: Buffer;
    size: number;
    mimetype: string;
    originalname: string;
  },
  batchNames: string[],
): Promise<ParsedUpload> {
  assertFile(file);
  if (!isXlsxFile(file)) {
    throw new BadRequestException(
      'Students must be uploaded with the Excel (.xlsx) template: one sheet per batch.',
    );
  }

  const batchBySheet = new Map<string, string>();
  for (const batch of batchNames) {
    batchBySheet.set(normalizeKey(sheetNameFor(batch)), batch);
    batchBySheet.set(normalizeKey(batch), batch);
  }

  const definition = ENTITY_DEFINITIONS.students;
  const semesterField = definition.fields.find(
    (field) => field.key === 'semester',
  )!;
  const semesterKeys = [
    semesterField.key,
    semesterField.label,
    ...(semesterField.aliases ?? []),
  ].map(normalizeKey);

  const workbook = await loadWorkbook(file.buffer);
  const sheets = workbook.worksheets.filter(
    (sheet) => sheet.name !== INSTRUCTIONS_SHEET,
  );
  if (sheets.length === 0) {
    throw new BadRequestException('Excel file contains no batch worksheet.');
  }

  const unknown: string[] = [];
  const headers: string[] = [];
  const rows: Record<string, CellValue>[] = [];

  for (const sheet of sheets) {
    const { matrix, rowNumbers } = readWorksheet(sheet);
    if (!matrix.some((row) => row.some((cell) => cell.trim()))) continue;

    const batch = batchBySheet.get(normalizeKey(sheet.name));
    if (!batch) {
      unknown.push(sheet.name);
      continue;
    }

    const parsed = buildRowsFromMatrix(matrix, rowNumbers);
    for (const header of parsed.headers) {
      if (!headers.includes(header)) headers.push(header);
    }
    const semesterHeaders = parsed.headers.filter((header) =>
      semesterKeys.includes(normalizeKey(header)),
    );
    for (const row of parsed.rows) {
      const hasData = parsed.headers.some(
        (header) => !semesterHeaders.includes(header) && row[header],
      );
      if (!hasData) continue;
      rows.push({
        ...row,
        [STUDENT_SHEET_HEADER]: batch,
        [ROW_SHEET_KEY]: sheet.name,
      });
    }
  }

  if (unknown.length > 0) {
    throw new BadRequestException(
      `These sheets do not match a batch in the academic structure: ${unknown.join(', ')}. Name each sheet after its batch, or download a fresh template.`,
    );
  }
  if (rows.length === 0) {
    throw new BadRequestException('The workbook has no student rows.');
  }

  if (!headers.includes(STUDENT_SHEET_HEADER)) headers.push(STUDENT_SHEET_HEADER);
  return { headers, rows };
}


export function autoMap(
  definition: EntityDefinition,
  headers: string[],
): Record<string, string> {
  const mapping: Record<string, string> = {};
  const usedHeaders = new Set<string>();

  for (const field of definition.fields) {
    const candidates = [
      field.key,
      field.label,
      ...(field.aliases ?? []),
    ].map(normalizeKey);

    const match = headers.find(
      (header) =>
        !usedHeaders.has(header) &&
        candidates.includes(normalizeKey(header)),
    );
    if (match) {
      mapping[field.key] = match;
      usedHeaders.add(match);
    }
  }

  return mapping;
}

export function datasetDiagnostics(
  definition: EntityDefinition,
  store: DatasetStore | undefined,
): {
  missingMappings: string[];
  unmappedHeaders: string[];
  datasetErrors: string[];
  datasetWarnings: string[];
} {
  if (!store) {
    return {
      missingMappings: [],
      unmappedHeaders: [],
      datasetErrors: [],
      datasetWarnings: [],
    };
  }

  const hasFileRows = store.rows.length > 0;
  const mappedHeaders = new Set(Object.values(store.mapping));
  const missingMappings = hasFileRows
    ? definition.fields
        .filter((field) => field.required && !store.mapping[field.key])
        .map((field) => field.label)
    : [];
  const unmappedHeaders = store.headers.filter(
    (header) => !mappedHeaders.has(header),
  );

  const datasetErrors = missingMappings.map(
    (label) => `Required column "${label}" is missing from the file. Re-upload using the template.`,
  );
  const datasetWarnings =
    hasFileRows && unmappedHeaders.length > 0
      ? [
          `Ignored columns with no matching field: ${unmappedHeaders.join(', ')}.`,
        ]
      : [];

  return { missingMappings, unmappedHeaders, datasetErrors, datasetWarnings };
}

export function buildMappedRows(
  definition: EntityDefinition,
  store: DatasetStore | undefined,
): NormalizedRow[] {
  if (!store) return [];
  const rows: NormalizedRow[] = [];

  store.rows.forEach((raw, index) => {
    const rowNumber = raw[ROW_NUMBER_KEY] ?? String(index + 2);
    const sheet = raw[ROW_SHEET_KEY];
    const values: Record<string, CellValue> = {};
    for (const field of definition.fields) {
      const header = store.mapping[field.key];
      values[field.key] = header ? (raw[header] ?? null) : null;
    }
    rows.push({
      id: `file:${index}`,
      label: sheet ? `${sheet} · Row ${rowNumber}` : `Row ${rowNumber}`,
      values,
    });
  });

  return rows;
}

export function coerceRow(
  definition: EntityDefinition,
  values: Record<string, CellValue>,
): { values: Record<string, CellValue>; errors: string[] } {
  const coerced: Record<string, CellValue> = {};
  const errors: string[] = [];

  for (const field of definition.fields) {
    const raw = values[field.key] ?? null;
    if (!raw) {
      coerced[field.key] = null;
      if (field.required) errors.push(`${field.label} is required.`);
      continue;
    }

    switch (field.type) {
      case 'date': {
        const date = parseDateValue(raw);
        if (!date) {
          errors.push(
            `${field.label} must be a valid date (DD-MM-YYYY or YYYY-MM-DD).`,
          );
          coerced[field.key] = raw;
        } else {
          coerced[field.key] = date;
        }
        break;
      }
      case 'int': {
        const parsed = parseIntValue(raw);
        if (parsed === null) {
          errors.push(`${field.label} must be a whole number.`);
          coerced[field.key] = raw;
        } else if (
          (field.min !== undefined && parsed < field.min) ||
          (field.max !== undefined && parsed > field.max)
        ) {
          errors.push(
            `${field.label} must be between ${field.min ?? '-∞'} and ${field.max ?? '∞'}.`,
          );
          coerced[field.key] = String(parsed);
        } else {
          coerced[field.key] = String(parsed);
        }
        break;
      }
      case 'boolean': {
        const parsed = parseBooleanValue(raw);
        if (parsed === null) {
          errors.push(`${field.label} must be Yes or No.`);
          coerced[field.key] = raw;
        } else {
          coerced[field.key] = parsed ? 'true' : 'false';
        }
        break;
      }
      case 'enum': {
        const normalized =
          field.enumCase === 'lower' ? raw.toLowerCase() : raw.toUpperCase();
        if (!field.enumValues?.includes(normalized)) {
          errors.push(
            `${field.label} must be one of: ${(field.enumValues ?? []).join(', ')}.`,
          );
          coerced[field.key] = raw;
        } else {
          coerced[field.key] = normalized;
        }
        break;
      }
      default:
        coerced[field.key] = raw;
        break;
    }
  }

  return { values: coerced, errors };
}

function listValidation(
  formula: string,
  prompt: string,
): ExcelJS.DataValidation {
  return {
    type: 'list',
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: 'error',
    errorTitle: 'Invalid value',
    error: prompt,
    showInputMessage: true,
    promptTitle: 'Choose from list',
    prompt,
  };
}

function styleDataSheet(
  sheet: ExcelJS.Worksheet,
  fields: EntityDefinition['fields'],
  headers: string[],
) {
  const header = sheet.getRow(1);
  header.height = 24;
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F4E79' },
    };
    cell.alignment = { vertical: 'middle' };
  });
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: TEMPLATE_ROWS, column: headers.length },
  };
  sheet.columns = headers.map((label, index) => {
    const hintLength = fields[index]?.hint?.length ?? 0;
    return {
      header: label,
      width: Math.max(16, Math.min(34, label.length + 3, hintLength + 3)),
    };
  });
}

function addFieldRows(
  sheet: ExcelJS.Worksheet,
  fields: EntityDefinition['fields'],
  prefill: Record<string, string | number> = {},
  lists: Record<string, string> = {},
) {
  const headers = fields.map((field) =>
    field.required ? `${field.label} *` : field.label,
  );
  sheet.addRow(headers);
  for (let row = 2; row <= TEMPLATE_ROWS; row++) {
    sheet.addRow(fields.map((field) => prefill[field.key] ?? null));
    fields.forEach((field, index) => {
      const cell = sheet.getCell(row, index + 1);
      if (field.type === 'date') cell.numFmt = '@';
      const list =
        lists[field.key] ??
        (field.type === 'enum' && field.enumValues?.length
          ? `"${field.enumValues.join(',')}"`
          : field.type === 'boolean'
            ? '"Yes,No"'
            : null);
      if (list) {
        cell.dataValidation = listValidation(list, `Select ${field.label}.`);
      }
    });
  }
  styleDataSheet(sheet, fields, headers);
}

function addInstructions(
  workbook: ExcelJS.Workbook,
  fields: EntityDefinition['fields'],
  notes: string[] = [],
) {
  const instructions = workbook.addWorksheet(INSTRUCTIONS_SHEET);
  instructions.addRow(['Field', 'Required', 'Type', 'Enum values', 'Notes']);
  instructions.getRow(1).font = { bold: true };
  for (const field of fields) {
    instructions.addRow([
      field.label,
      field.required ? 'Yes' : 'No',
      field.type,
      field.enumValues?.join(', ') ?? '',
      field.hint ?? '',
    ]);
  }
  instructions.addRow([]);
  instructions.addRow([
    'Dates',
    '',
    '',
    '',
    'Use DD-MM-YYYY or YYYY-MM-DD. Excel date cells are also accepted.',
  ]);
  for (const note of notes) instructions.addRow(['', '', '', '', note]);
  instructions.columns = [
    { width: 28 },
    { width: 10 },
    { width: 10 },
    { width: 46 },
    { width: 60 },
  ];
}

export async function buildEntityTemplate(
  entity: Exclude<EntityKey, 'students'>,
): Promise<Buffer> {
  const definition = ENTITY_DEFINITIONS[entity];
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Academic Management System';
  const sheet = workbook.addWorksheet(definition.label.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  addFieldRows(sheet, definition.fields);
  addInstructions(workbook, definition.fields);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * One sheet per batch, named after it. The Semester column is prefilled with
 * the batch's current semester and stays editable per student.
 */
export async function buildStudentTemplate(
  batches: Array<{ name: string; currentSemester: number }>,
  semesterNumbers: number[],
): Promise<Buffer> {
  const fields = ENTITY_DEFINITIONS.students.fields.filter(
    (field) => field.key !== STUDENT_SHEET_FIELD,
  );
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Academic Management System';
  const used = new Set<string>();
  for (const batch of batches) {
    let name = sheetNameFor(batch.name);
    for (let suffix = 2; used.has(name.toLowerCase()); suffix++) {
      name = `${sheetNameFor(batch.name).slice(0, 27)} (${suffix})`;
    }
    used.add(name.toLowerCase());
    const sheet = workbook.addWorksheet(name, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    addFieldRows(
      sheet,
      fields,
      { semester: batch.currentSemester },
      semesterNumbers.length
        ? { semester: `"${semesterNumbers.join(',')}"` }
        : {},
    );
  }
  addInstructions(workbook, fields, [
    'Fill one sheet per batch. Do not rename the sheets: the sheet name tells the system which batch the students belong to.',
    'Students are enrolled in the current (ACTIVE) session. Sections are created automatically and filled up to the section capacity in System Settings.',
    'Rows where only the Semester cell is filled are ignored.',
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
