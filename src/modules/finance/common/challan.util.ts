import type { Prisma } from '../../../generated/prisma/client';
import { amountToPaisa, paisaToAmount } from './money.util';
import type { ChallanSnapshot } from '../vouchers/challan.html';

/** Everything about a fee record a challan prints or is checked against. */
export const CHALLAN_RECORD_INCLUDE = {
  student: {
    include: {
      batch: { select: { name: true, programDuration: true } },
    },
  },
  batchFeePlan: {
    select: { id: true, name: true },
  },
  // The semester + session of a fee record live on its academic record now
  // that the fee structure itself is degree-wide.
  studentAcademicRecord: {
    select: {
      semester: { select: { number: true } },
      academicSession: { select: { name: true } },
      section: { select: { name: true } },
    },
  },
  installments: { orderBy: { sequence: 'asc' as const } },
} satisfies Prisma.StudentFeeRecordInclude;

/**
 * The structural slice of a fee record a challan snapshot is built from.
 * Keeping it minimal lets both the class-voucher service and the student
 * voucher workspace build identical printable challans without duplicating the
 * proration / session-range rules.
 */
export interface ChallanRecord {
  student: {
    firstName: string;
    middleName?: string | null;
    lastName?: string | null;
    stdRegNumber: string;
    guardianName?: string | null;
    phone?: string | null;
    guardianPhone?: string | null;
    batch?: { name: string; programDuration: number } | null;
  };
  studentAcademicRecord?:
    | {
        semester?: { number: number } | null;
        academicSession?: { name: string } | null;
        section?: { name: string } | null;
      }
    | null;
  componentsSnapshot: unknown;
}

export interface ChallanSnapshotParams {
  voucherNo: string;
  amountDue: string;
  fine: string;
  total: string;
  /** Payment deadline stored on this challan. */
  dueDate: Date;
  bank: {
    name?: string | null;
    branch?: string | null;
    iban?: string | null;
    channel?: string | null;
  };
}

const fullName = (s: ChallanRecord['student']) =>
  [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

const sessionRange = (s: ChallanRecord['student']): string => {
  const name = s.batch?.name ?? '';
  const start = Number(name.replace(/\D/g, ''));
  const years = s.batch?.programDuration ?? 0;
  if (!start || !years) return '';
  return `${start}-${start + years}`;
};

/**
 * The challan's DESCRIPTION rows. Components are prorated to what this
 * challan collects, with leftover paisa spread over the last rows so the parts
 * always add up to the amount due. Fine and Arrears rows are appended by the
 * system.
 */
const challanRows = (
  amountDuePaisa: number,
  components: Array<{ name: string; amount: string }>,
  fine: string,
): Array<{ label: string; amount: string }> => {
  const finePaisa = amountToPaisa(fine ?? '0');
  const withSystemRows = (
    rows: Array<{ label: string; amount: string }>,
  ): Array<{ label: string; amount: string }> => {
    const hasFine = rows.some((r) => /fine/i.test(r.label));
    const hasArrears = rows.some((r) => /arrear/i.test(r.label));
    return [
      ...rows,
      ...(hasFine
        ? []
        : [{ label: 'Fine', amount: finePaisa ? paisaToAmount(finePaisa) : '' }]),
      ...(hasArrears ? [] : [{ label: 'Arrears (any)', amount: '' }]),
    ];
  };

  const rows = components
    .map((c) => ({ name: c.name, paisa: amountToPaisa(c.amount) }))
    .filter((c) => c.paisa > 0);

  if (rows.length === 0) {
    return withSystemRows([
      { label: 'Semester Fee', amount: paisaToAmount(amountDuePaisa) },
    ]);
  }

  const basePaisa = rows.reduce((sum, c) => sum + c.paisa, 0);
  const shares = rows.map((c) =>
    Math.floor((c.paisa * amountDuePaisa) / basePaisa),
  );
  let leftoverPaisa = amountDuePaisa - shares.reduce((a, b) => a + b, 0);
  for (let i = shares.length - 1; i >= 0 && leftoverPaisa > 0; i--) {
    shares[i] += 1;
    leftoverPaisa -= 1;
  }

  return withSystemRows(
    rows.map((c, i) => ({
      label: c.name,
      amount: paisaToAmount(shares[i]),
    })),
  );
};

export function buildChallanSnapshot(
  record: ChallanRecord,
  installment: { sequence: number } | null,
  params: ChallanSnapshotParams,
): ChallanSnapshot {
  const components = Array.isArray(record.componentsSnapshot)
    ? (record.componentsSnapshot as Array<{ name: string; amount: number }>).map(
        (c) => ({ name: c.name, amount: String(c.amount) }),
      )
    : [];

  return {
    voucherNo: params.voucherNo,
    issuedAt: new Date().toISOString(),
    student: {
      name: fullName(record.student),
      regNo: record.student.stdRegNumber,
    },
    batch: record.student.batch?.name ?? '—',
    session: record.studentAcademicRecord?.academicSession?.name ?? '—',
    semesterNumber: record.studentAcademicRecord?.semester?.number ?? null,
    installment: installment ? { sequence: installment.sequence } : null,
    components,
    amountDue: params.amountDue,
    fineAmount: params.fine,
    totalAmount: params.total,
    bank: params.bank,
    fatherName: record.student.guardianName ?? '',
    mobile: record.student.phone ?? record.student.guardianPhone ?? '',
    section: record.studentAcademicRecord?.section?.name ?? '',
    sessionRange: sessionRange(record.student),
    dueDate: params.dueDate.toISOString(),
    accountNumber: params.bank.iban ?? '',
    lines: challanRows(amountToPaisa(params.amountDue), components, params.fine),
  };
}
