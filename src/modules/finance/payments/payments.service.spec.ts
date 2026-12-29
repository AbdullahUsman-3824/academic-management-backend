import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { PaymentsService } from './payments.service';

const DAY = 24 * 60 * 60 * 1000;
const PAID_AT = new Date(Date.now() - DAY).toISOString();

function recordFixture() {
  return {
    id: 'rec-1',
    netAmount: '1000.00',
    fineAmount: '0.00',
    paidAmount: '0.00',
    status: 'PENDING',
    installments: [
      {
        id: 'inst-1',
        sequence: 1,
        amount: '1000.00',
        fineAmount: '0.00',
        paidAmount: '0.00',
        status: 'PENDING',
      },
    ],
  };
}

function buildPrisma(opts: {
  record?: ReturnType<typeof recordFixture>;
  payment?: Record<string, unknown> | null;
  voucher?: Record<string, unknown> | null;
  // Rows matched by the conditional status claim; 0 simulates a concurrent
  // request that already moved the payment out of its expected status.
  claimCount?: number;
  // Amounts of other payments still waiting for approval.
  waiting?: string[];
} = {}) {
  const rec = opts.record ?? recordFixture();
  let claimedData: Record<string, unknown> = {};
  const tx = {
    $executeRaw: jest.fn(() => 1),
    studentFeeRecord: {
      findUnique: jest.fn(() => rec),
      findUniqueOrThrow: jest.fn(() => rec),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        id: rec.id,
        ...data,
      })),
    },
    feeInstallment: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        rec.installments.find((i) => i.id === where.id),
      ),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) =>
        rec.installments.find((i) => i.id === where.id),
      ),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => data),
    },
    feeVoucher: {
      findUnique: jest.fn(() => opts.voucher ?? null),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => data),
    },
    paymentRecord: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        id: 'pay-1',
        ...data,
      })),
      findMany: jest.fn(() => (opts.waiting ?? []).map((amount) => ({ amount }))),
      findUnique: jest.fn(() => opts.payment ?? null),
      updateMany: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const count = opts.claimCount ?? 1;
        if (count === 1) claimedData = data;
        return { count };
      }),
      findUniqueOrThrow: jest.fn(() => ({
        ...(opts.payment ?? {}),
        ...claimedData,
      })),
    },
    systemSetting: { findUnique: jest.fn(() => null), findMany: jest.fn(() => []) },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    user: {
      findUnique: jest.fn(() => ({ username: 'finance' })),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };

  return { prisma: prisma as unknown as PrismaService, tx };
}

describe('PaymentsService.record', () => {
  it.each(['BANK', 'CASH'] as const)('leaves a %s payment PENDING without touching balances', async (method) => {
    const { prisma, tx } = buildPrisma();
    const service = new PaymentsService(prisma);

    await service.record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 400,
        method,
        paidAt: PAID_AT,
      },
      'finance-1',
    );

    const createArg = tx.paymentRecord.create.mock.calls[0][0] as {
      data: { status: string };
    };
    expect(createArg.data.status).toBe('PENDING');
    expect(tx.feeInstallment.update).not.toHaveBeenCalled();
    expect(tx.studentFeeRecord.update).not.toHaveBeenCalled();
  });

  it('rejects a payment exceeding the remaining due', async () => {
    const { prisma } = buildPrisma();
    const service = new PaymentsService(prisma);

    await expect(
      service.record(
        {
          studentFeeRecordId: 'rec-1',
          installmentId: 'inst-1',
        amount: 1500,
        method: 'CASH',
        paidAt: PAID_AT,
        },
        'finance-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PaymentsService.record rules', () => {
  const record = (
    dto: Record<string, unknown>,
    opts: Parameters<typeof buildPrisma>[0] = {},
  ) => {
    const { prisma, tx } = buildPrisma(opts);
    const result = new PaymentsService(prisma).record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 100,
        method: 'BANK',
        paidAt: PAID_AT,
        ...dto,
      } as never,
      'finance-1',
    );
    return { result, tx };
  };

  it('counts payments waiting for approval against the balance', async () => {
    await expect(
      record({ amount: 700 }, { waiting: ['400.00'] }).result,
    ).rejects.toThrow('waiting for approval');
  });

  it('refuses a fine above the cap', async () => {
    const capped = { ...recordFixture(), fineCap: '50.00' };
    const { result, tx } = record({ fineAmount: 51 }, { record: capped });
    await expect(result).rejects.toThrow('cap');
    expect(tx.paymentRecord.create).not.toHaveBeenCalled();
  });

  it('saves an added fine on the installment and the record', async () => {
    const { result, tx } = record({ amount: 1050, fineAmount: 50 });
    await result;
    expect(tx.feeInstallment.update).toHaveBeenCalledWith({
      where: { id: 'inst-1' },
      data: { fineAmount: '50.00' },
    });
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: { fineAmount: '50.00' },
    });
  });

  it.each([
    ['in the future', 2],
    ['more than a year ago', -400],
  ])('refuses a payment date %s', async (message, days) => {
    const paidAt = new Date(Date.now() + days * DAY).toISOString();
    await expect(record({ paidAt }).result).rejects.toThrow(message);
  });
});

describe('PaymentsService maker-checker', () => {
  const pending = {
    id: 'pay-1',
    studentFeeRecordId: 'rec-1',
    installmentId: 'inst-1',
    voucherId: null,
    amount: 1000,
    status: 'PENDING',
    receivedById: 'finance-1',
  };

  it('refuses to let the recorder verify their own payment', async () => {
    const { prisma, tx } = buildPrisma({ payment: pending });
    await expect(
      new PaymentsService(prisma).verify('pay-1', 'finance-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.paymentRecord.updateMany).not.toHaveBeenCalled();
  });

  it('lets another person verify it and settles the fee', async () => {
    const { prisma, tx } = buildPrisma({ payment: pending });
    await new PaymentsService(prisma).verify('pay-1', 'finance-2');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: { paidAmount: '1000.00', status: 'PAID' },
    });
  });

  it('refuses to verify more than is still owed', async () => {
    const record = recordFixture();
    record.installments[0].paidAmount = '600.00';
    const { prisma, tx } = buildPrisma({ payment: pending, record });
    await expect(
      new PaymentsService(prisma).verify('pay-1', 'finance-2'),
    ).rejects.toThrow('still due');
    expect(tx.studentFeeRecord.update).not.toHaveBeenCalled();
  });
});

describe('PaymentsService transitions', () => {
  it('rolls back balances on reverse', async () => {
    const paid = recordFixture();
    paid.paidAmount = '1000.00';
    paid.status = 'PAID';
    paid.installments[0].paidAmount = '1000.00';
    paid.installments[0].status = 'PAID';

    const { prisma, tx } = buildPrisma({
      record: paid,
      payment: {
        id: 'pay-1',
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        voucherId: null,
        amount: 1000,
        status: 'VERIFIED',
      },
    });
    const service = new PaymentsService(prisma);

    await service.reverse('pay-1', 'admin-1');

    const payArg = tx.paymentRecord.updateMany.mock.calls[0][0] as {
      where: { id: string; status: string };
      data: { status: string };
    };
    expect(payArg.where).toEqual({ id: 'pay-1', status: 'VERIFIED' });
    expect(payArg.data.status).toBe('REVERSED');
    const instArg = tx.feeInstallment.update.mock.calls[0][0] as {
      data: { status: string; paidAmount: string };
    };
    expect(instArg.data.status).toBe('PENDING');
    expect(instArg.data.paidAmount).toBe('0.00');
  });

  it('refuses to verify a payment that is not PENDING', async () => {
    const { prisma } = buildPrisma({
      payment: {
        id: 'pay-1',
        studentFeeRecordId: 'rec-1',
        installmentId: null,
        voucherId: null,
        amount: 1000,
        status: 'VERIFIED',
      },
    });
    const service = new PaymentsService(prisma);

    await expect(service.verify('pay-1', 'finance-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('does not settle twice when a concurrent request already verified the payment', async () => {
    // Both requests read PENDING; the second loses the conditional claim.
    const { prisma, tx } = buildPrisma({
      payment: {
        id: 'pay-1',
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        voucherId: null,
        amount: 1000,
        status: 'PENDING',
      },
      claimCount: 0,
    });
    const service = new PaymentsService(prisma);

    await expect(service.verify('pay-1', 'finance-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.paymentRecord.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pay-1', status: 'PENDING' } }),
    );
    expect(tx.feeInstallment.update).not.toHaveBeenCalled();
    expect(tx.studentFeeRecord.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('locks the fee record before claiming the payment transition', async () => {
    const { prisma, tx } = buildPrisma({
      payment: {
        id: 'pay-1',
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        voucherId: null,
        amount: 1000,
        status: 'PENDING',
      },
    });
    const service = new PaymentsService(prisma);

    await service.verify('pay-1', 'finance-1');

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [sql, id] = tx.$executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string,
    ];
    expect(sql.join('?')).toMatch(/FROM "student_fee_records".*FOR UPDATE/);
    expect(id).toBe('rec-1');
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.paymentRecord.updateMany.mock.invocationCallOrder[0],
    );
  });
});

describe('PaymentsService partial payments', () => {
  const verifyAmount = async (amount: number, alreadyPaid: string) => {
    const record = recordFixture();
    record.paidAmount = alreadyPaid;
    record.installments[0].paidAmount = alreadyPaid;
    const { prisma, tx } = buildPrisma({
      record,
      voucher: { id: 'v-1', status: 'ISSUED' },
      payment: {
        id: 'pay-1',
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        voucherId: 'v-1',
        amount,
        status: 'PENDING',
      },
    });
    await new PaymentsService(prisma).verify('pay-1', 'finance-1');
    return tx;
  };

  it('keeps the challan open and marks the fee PARTIAL', async () => {
    const tx = await verifyAmount(400, '0.00');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: { paidAmount: '400.00', status: 'PARTIAL' },
    });
    expect(tx.feeVoucher.update).not.toHaveBeenCalled();
  });

  it('marks the challan PAID once the remaining amount arrives', async () => {
    const tx = await verifyAmount(600, '400.00');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: { paidAmount: '1000.00', status: 'PAID' },
    });
    expect(tx.feeVoucher.update).toHaveBeenCalledWith({
      where: { id: 'v-1' },
      data: { status: 'PAID' },
    });
  });
});

describe('PaymentsService.record concurrency', () => {
  it('locks the fee record before reading its balance', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new PaymentsService(prisma);

    await service.record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 500,
        method: 'CASH',
        paidAt: PAID_AT,
      } as never,
      'finance-1',
    );

    const [, id] = tx.$executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string,
    ];
    expect(id).toBe('rec-1');
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.studentFeeRecord.findUnique.mock.invocationCallOrder[0],
    );
  });
});
