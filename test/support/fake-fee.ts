/**
 * A fee record with its installments and challans, kept in memory behind the few
 * Prisma calls the balance rules use, so tests can check the resulting money
 * instead of the calls that produced it.
 */
export interface FakeInstallment {
  id: string;
  sequence: number;
  amount: string;
  fineAmount: string;
  paidAmount: string;
  status: string;
}

export const installment = (
  sequence: number,
  amount: string,
  over: Partial<FakeInstallment> = {},
): FakeInstallment => ({
  id: `inst-${sequence}`,
  sequence,
  amount,
  fineAmount: '0.00',
  paidAmount: '0.00',
  status: 'PENDING',
  ...over,
});

type Row = Record<string, unknown> & { id: string };
type Args = {
  where: Record<string, unknown> & { id?: string | { in: string[] } };
  data: Record<string, unknown>;
};

export function fakeFee(opts: {
  installments: FakeInstallment[];
  record?: Record<string, unknown>;
  vouchers?: Row[];
}) {
  const installments = opts.installments;
  const vouchers = opts.vouchers ?? [];
  const sum = (key: 'amount' | 'fineAmount' | 'paidAmount') =>
    installments.reduce((s, i) => s + Number(i[key]), 0).toFixed(2);
  const record: Record<string, unknown> = {
    id: 'rec-1',
    studentId: 'stu-1',
    status: 'PENDING',
    netAmount: sum('amount'),
    fineAmount: sum('fineAmount'),
    paidAmount: sum('paidAmount'),
    installmentCount: installments.length,
    student: {
      firstName: 'Ali',
      middleName: null,
      lastName: 'Raza',
      stdRegNumber: 'MLC-123',
      batch: { name: 'Fall 2024', programDuration: 5 },
    },
    studentAcademicRecord: null,
    componentsSnapshot: [{ name: 'Tuition', amount: Number(sum('amount')) }],
    ...opts.record,
  };
  const ids = (where: Args['where']) =>
    typeof where.id === 'object' ? where.id.in : [where.id];
  const load = () => ({
    ...record,
    installments: [...installments]
      .sort((a, b) => a.sequence - b.sequence)
      .map((i) => ({ ...i })),
  });

  const tx = {
    $executeRaw: jest.fn(() => 1),
    studentFeeRecord: {
      findUnique: jest.fn(load),
      findUniqueOrThrow: jest.fn(load),
      update: jest.fn(({ data }: Args) => Object.assign(record, data)),
    },
    feeInstallment: {
      findMany: jest.fn(() => load().installments),
      update: jest.fn(({ where, data }: Args) =>
        Object.assign(installments.find((i) => i.id === where.id)!, data),
      ),
      create: jest.fn(({ data }: Args) => {
        const row = installment(0, '0.00', {
          id: `new-${String(data.sequence)}`,
          ...data,
        });
        installments.push(row);
        return row;
      }),
      deleteMany: jest.fn(({ where }: Args) => {
        for (const id of ids(where)) {
          installments.splice(
            installments.findIndex((i) => i.id === id),
            1,
          );
        }
      }),
    },
    feeVoucher: {
      findMany: jest.fn(() => vouchers.map((v) => ({ ...v }))),
      update: jest.fn(({ where, data }: Args) =>
        Object.assign(vouchers.find((v) => v.id === where.id)!, data),
      ),
      updateMany: jest.fn(),
    },
    paymentRecord: {
      findFirst: jest.fn((): unknown => null),
      updateMany: jest.fn(),
    },
    auditLog: { create: jest.fn() },
  };
  return { tx, record, installments, vouchers };
}
