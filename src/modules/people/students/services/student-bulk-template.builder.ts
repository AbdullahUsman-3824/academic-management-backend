import ExcelJS from 'exceljs';

const HEADERS = [
  'Registration Number *',
  'First Name *',
  'Middle Name',
  'Last Name',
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
];
const ROWS = 201;

export async function buildStudentBulkTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Academic Management System';
  const sheet = workbook.addWorksheet('Students', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.addRow([...HEADERS]);
  for (let row = 2; row <= ROWS; row++) {
    sheet.addRow(new Array(HEADERS.length).fill(null));
    // Excel does not provide a built-in date picker through data validation.
    // Keep these cells as text and show the expected format in the headers.
    sheet.getCell(row, 6).numFmt = '@';
    sheet.getCell(row, 16).numFmt = '@';
    sheet.getCell(row, 7).dataValidation = listValidation(
      '"male,female,other"',
      'Select a gender.',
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
    to: { row: ROWS, column: HEADERS.length },
  };
  sheet.columns = HEADERS.map((header, index) => ({
    header,
    width:
      index === 9
        ? 32
        : Math.max(15, Math.min(25, header.length + 3)),
  }));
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
