import { BadRequestException } from '@nestjs/common';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import ExcelJS from 'exceljs';

const inflate = promisify(inflateRaw);

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

const MAX_ENTRIES = 1_000;
const MAX_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 500;

const unreadable = () =>
  new BadRequestException('The uploaded file is not a valid .xlsx workbook');
const tooLarge = () =>
  new BadRequestException('The workbook is too large once unpacked');

/**
 * Check that the upload is a plain ZIP and unpacks to a bounded size before
 * ExcelJS sees it. Entries are really inflated (and discarded) because the
 * sizes declared in the archive are chosen by whoever made it.
 */
async function assertSafeArchive(buffer: Buffer): Promise<void> {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== LOCAL_HEADER) {
    throw unreadable();
  }
  const end = buffer.lastIndexOf(END_OF_CENTRAL_DIRECTORY);
  if (end < 0 || end + 22 > buffer.length) throw unreadable();

  const entries = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  let cursor = buffer.readUInt32LE(end + 16);
  // Also rejects ZIP64 and archives with data hidden around the directory.
  if (cursor + directorySize !== end) throw unreadable();
  if (entries > MAX_ENTRIES) throw tooLarge();

  let remaining = MAX_UNCOMPRESSED_BYTES;
  while (cursor < end) {
    if (
      cursor + 46 > end ||
      buffer.readUInt32LE(cursor) !== CENTRAL_HEADER
    ) {
      throw unreadable();
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (name.split('/').includes('__proto__')) throw unreadable();
    cursor +=
      46 +
      nameLength +
      buffer.readUInt16LE(cursor + 30) +
      buffer.readUInt16LE(cursor + 32);

    if (
      localOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localOffset) !== LOCAL_HEADER
    ) {
      throw unreadable();
    }
    const dataStart =
      localOffset +
      30 +
      buffer.readUInt16LE(localOffset + 26) +
      buffer.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buffer.length) throw unreadable();

    if (method === 0) {
      remaining -= compressedSize;
    } else if (method === 8 && remaining > 0) {
      const data = buffer.subarray(dataStart, dataStart + compressedSize);
      try {
        const unpacked = await inflate(data, { maxOutputLength: remaining });
        remaining -= unpacked.length;
      } catch (e) {
        throw (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
          ? tooLarge()
          : unreadable();
      }
    } else if (method !== 8) {
      throw unreadable();
    }
    if (remaining <= 0) throw tooLarge();
  }
}

/** Parse an uploaded .xlsx, refusing zip bombs and absurdly large sheets. */
export async function loadWorkbook(
  input: Uint8Array,
): Promise<ExcelJS.Workbook> {
  const buffer = Buffer.from(input);
  await assertSafeArchive(buffer);

  const workbook = new ExcelJS.Workbook();
  try {
    // The type declaration only accepts the Node buffer variant loosely.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    await workbook.xlsx.load(buffer as any);
  } catch {
    throw unreadable();
  }
  // One styled cell in the last Excel row would make importers walk a million.
  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount > MAX_ROWS || sheet.columnCount > MAX_COLUMNS) {
      throw new BadRequestException(
        `Sheet "${sheet.name}" is too large: use at most ${MAX_ROWS} rows and ${MAX_COLUMNS} columns, and clear any formatting below the data`,
      );
    }
  }
  return workbook;
}
