import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { VouchersService } from './vouchers.service';

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    status: 'PENDING',
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    netAmount: '1000.00',
    paidAmount: '0.00',
    graceDays: 0,
    dailyFineAmount: '100.00',
    fineCap: null,
    componentsSnapshot: [
      { name: 'Tuition', amount: 800 },
      { name: 'Exam', amount: 200 },
    ],
    student: {
      firstName: 'Ali',
      middleName: null,
      lastName: 'Raza',
      stdRegNumber: 'MLC-123',
      batch: { name: 'Fall 2024' },
    },
    batchFeePlan: {
      id: 'plan-1',
      name: null,
      semester: { number: 3 },
      academicSession: { name: 'Fall 2027' },
    },
    installments: [
      {
        id: 'inst-1',
        sequence: 1,
        amount: '500.00',
        paidAmount: '0.00',
        status: 'PENDING',
        dueDate: new Date('2027-01-10T00:00:00.000Z'),
        fineAmount: '0.00',
      },
      {
        id: 'inst-2',
        sequence: 2,
        amount: '500.00',
        paidAmount: '0.00',
        status: 'PENDING',
        dueDate: new Date('2027-02-10T00:00:00.000Z'),
        fineAmount: '0.00',
      },
    ],
    ...overrides,
  };
}

function buildPrisma(opts: {
  record?: unknown;
  voucher?: unknown;
  count?: number;
} = {}) {
  const tx = {
    feeVoucher: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        id: 'v-1',
        ...data,
      })),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        id: 'v-1',
        ...data,
      })),
    },
    feeInstallment: {
      update: jest.fn(({ data }: { data: unknown }) => data),
    },
    studentFeeRecord: {
      update: jest.fn(({ data }: { data: unknown }) => data),
    },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    studentFeeRecord: {
      findUnique: jest.fn(() =>
        'record' in opts ? opts.record : makeRecord(),
      ),
    },
    feeVoucher: {
      findUnique: jest.fn(() => ('voucher' in opts ? opts.voucher : null)),
      count: jest.fn(() => Promise.resolve(opts.count ?? 5)),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  return { prisma: prisma as unknown as PrismaService, tx };
}

describe('VouchersService.issue', () => {
  it('issues a full-balance challan with a frozen snapshot', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new VouchersService(prisma);

    await service.issue(
      {
        studentFeeRecordId: 'rec-1',
        validFrom: '2027-01-01',
        validUntil: '2027-01-15',
      },
      'finance-1',
    );

    const data = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(data.amountDue).toBe('1000.00');
    expect(data.totalAmount).toBe('1000.00');
    expect(data.status).toBe('ISSUED');
    expect(data.issuedById).toBe('finance-1');
    expect(data.voucherNo).toBe('LAW-2027-0000006');
    expect(
      (data.snapshotJson as { components: unknown[] }).components,
    ).toHaveLength(2);
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it('issues an installment challan for the remaining amount', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new VouchersService(prisma);

    await service.issue(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        validFrom: '2027-01-01',
        validUntil: '2027-01-15',
        fineAmount: 50,
      },
      'finance-1',
    );

    const data = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(data.installmentId).toBe('inst-1');
    expect(data.amountDue).toBe('500.00');
    expect(data.fineAmount).toBe('50.00');
    expect(data.totalAmount).toBe('550.00');
  });

  it('rejects when nothing is due', async () => {
    const { prisma } = buildPrisma({
      record: makeRecord({ netAmount: '1000.00', paidAmount: '1000.00' }),
    });
    const service = new VouchersService(prisma);

    await expect(
      service.issue(
        {
          studentFeeRecordId: 'rec-1',
          validFrom: '2027-01-01',
          validUntil: '2027-01-15',
        },
        'finance-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('VouchersService.reissue', () => {
  it('refuses to reissue a PAID challan', async () => {
    const { prisma } = buildPrisma({
      voucher: {
        id: 'v-1',
        status: 'PAID',
        studentFeeRecordId: 'rec-1',
        installmentId: null,
        fineAmount: '0.00',
      },
    });
    const service = new VouchersService(prisma);

    await expect(
      service.reissue(
        'v-1',
        { validFrom: '2027-02-01', validUntil: '2027-02-15' },
        'finance-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates a chained voucher and marks the original REISSUED', async () => {
    const { prisma, tx } = buildPrisma({
      voucher: {
        id: 'v-1',
        status: 'EXPIRED',
        studentFeeRecordId: 'rec-1',
        installmentId: null,
        fineAmount: '0.00',
        bankName: null,
        bankBranch: null,
        iban: null,
        paymentChannel: null,
      },
    });
    const service = new VouchersService(prisma);

    await service.reissue(
      'v-1',
      { validFrom: '2027-02-01', validUntil: '2027-02-15', includeFine: false },
      'finance-1',
    );

    const created = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(created.reissuedFromId).toBe('v-1');
    expect(created.status).toBe('ISSUED');
    expect(tx.feeVoucher.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v-1' },
        data: { status: 'REISSUED' },
      }),
    );
  });
});
