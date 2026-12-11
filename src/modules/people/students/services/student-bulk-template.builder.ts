import ExcelJS from 'exceljs';

export interface StudentBulkTemplateOptions {
  batches: Array<{ id: string; name: string }>;
  sessions: Array<{ id: string; name: string }>;
  defaultBatchId?: string;
  activeSessionId?: string;
}

const HEADERS = [
  'Registration Number *',
  'First Name *',
  'Middle Name',
  'Last Name',
  'Batch *',
  'Academic Session *',
  'Semester',
  'Email',
  'Date of Birth (DD-MM-YY)',
  'Gender',
  'CNIC',
  'Phone',
  'Address',
  'City',
  'Guardian Name',
  'Guardian Relation',
  'Guardian Phone',
  'Guardian CNIC',
  'Admission Date (DD-MM-YY)',
  'batchId',
  'academicSessionId',
];
const ROWS = 201;

export async function buildStudentBulkTemplate(
  options: StudentBulkTemplateOptions,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Academic Management System';
  const sheet = workbook.addWorksheet('Students', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const lookups = workbook.addWorksheet('Options');
  lookups.state = 'veryHidden';

  lookups.addRow([
    'Batch',
    'Batch ID',
    'Academic Session',
    'Academic Session ID',
  ]);
  options.batches.forEach((batch, index) => {
    lookups.getCell(index + 2, 1).value = batch.name;
    lookups.getCell(index + 2, 2).value = batch.id;
  });
  options.sessions.forEach((session, index) => {
    lookups.getCell(index + 2, 3).value = session.name;
    lookups.getCell(index + 2, 4).value = session.id;
  });
  if (options.batches.length) {
    workbook.definedNames.add(
      `'Options'!$A$2:$A$${options.batches.length + 1}`,
      'BatchOptions',
    );
  }
  if (options.sessions.length) {
    workbook.definedNames.add(
      `'Options'!$C$2:$C$${options.sessions.length + 1}`,
      'SessionOptions',
    );
  }

  sheet.addRow([...HEADERS]);
  const defaultBatch = options.batches.find(
    (item) => item.id === options.defaultBatchId,
  );
  const activeSession = options.sessions.find(
    (item) => item.id === options.activeSessionId,
  );
  for (let row = 2; row <= ROWS; row++) {
    sheet.addRow([
      null,
      null,
      null,
      null,
      defaultBatch?.name ?? null,
      activeSession?.name ?? null,
      1,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      defaultBatch
        ? { formula: `IFERROR(VLOOKUP(E${row},Options!$A:$B,2,FALSE),"")` }
        : null,
      activeSession
        ? { formula: `IFERROR(VLOOKUP(F${row},Options!$C:$D,2,FALSE),"")` }
        : null,
    ]);

    for (const column of [5, 6, 7, 10]) {
      sheet.getCell(row, column).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFF2CC' },
      };
    }
    // Excel does not provide a built-in date picker through data validation.
    // Keep these cells as text and show the expected format in the headers.
    sheet.getCell(row, 9).numFmt = '@';
    sheet.getCell(row, 19).numFmt = '@';
    sheet.getCell(row, 7).dataValidation = {
      type: 'whole',
      operator: 'between',
      formulae: [1, 12],
      allowBlank: false,
      showErrorMessage: true,
      errorTitle: 'Invalid semester',
      error: 'Enter a semester from 1 to 12.',
    };
    sheet.getCell(row, 10).dataValidation = listValidation(
      '"male,female,other"',
      'Select a gender.',
    );
    if (options.batches.length)
      sheet.getCell(row, 5).dataValidation = listValidation(
        'BatchOptions',
        'Select a batch.',
      );
    if (options.sessions.length)
      sheet.getCell(row, 6).dataValidation = listValidation(
        'SessionOptions',
        'Select an academic session.',
      );
  }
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
    to: { row: ROWS, column: 19 },
  };
  sheet.columns = HEADERS.map((header, index) => ({
    header,
    width:
      index === 12
        ? 32
        : index >= 19
          ? 38
          : Math.max(15, Math.min(25, header.length + 3)),
  }));
  sheet.getColumn(20).hidden = true;
  sheet.getColumn(21).hidden = true;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function listValidation(formula: string, prompt: string) {
  return {
    type: 'list' as const,
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: 'error' as const,
    errorTitle: 'Invalid value',
    error: prompt,
    showInputMessage: true,
    promptTitle: 'Choose from list',
    prompt,
  };
}
