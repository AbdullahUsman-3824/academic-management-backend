import ExcelJS from 'exceljs';
import { crc32, deflateRawSync } from 'node:zlib';
import { loadWorkbook } from './load-workbook';

/** A one-entry ZIP whose declared uncompressed size can lie. */
function zip(content: Buffer, declaredSize = content.length): Buffer {
  const name = Buffer.from('xl/workbook.xml');
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(content), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(content), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

async function workbookWith(fill: (sheet: ExcelJS.Worksheet) => void) {
  const workbook = new ExcelJS.Workbook();
  fill(workbook.addWorksheet('Data'));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('loadWorkbook', () => {
  it('reads a normal workbook', async () => {
    const file = await workbookWith((s) => s.addRow(['Name', 'Ali']));
    const loaded = await loadWorkbook(file);
    expect(loaded.worksheets[0].getCell('B1').value).toBe('Ali');
  });

  it('rejects a file that is not a ZIP', async () => {
    await expect(
      loadWorkbook(Buffer.from('<html>not a workbook at all</html>')),
    ).rejects.toThrow('not a valid .xlsx');
  });

  it('rejects a zip bomb even when it declares a small size', async () => {
    const bomb = zip(Buffer.alloc(61 * 1024 * 1024), 100);
    expect(bomb.length).toBeLessThan(100_000);
    await expect(loadWorkbook(bomb)).rejects.toThrow('too large once unpacked');
    // Unpacks 61 MB, which takes a while on a busy machine.
  }, 30_000);

  it('rejects a sheet with a cell in a far-away row', async () => {
    const file = await workbookWith((s) => {
      s.getCell('A1048576').value = 'x';
    });
    await expect(loadWorkbook(file)).rejects.toThrow('too large');
  });

  it('keeps text that looks like a formula as text when exporting', async () => {
    const file = await workbookWith((s) => s.addRow(["=cmd|'/c calc'!A1"]));
    const cell = (await loadWorkbook(file)).worksheets[0].getCell('A1');
    expect(cell.type).toBe(ExcelJS.ValueType.String);
  });
});
