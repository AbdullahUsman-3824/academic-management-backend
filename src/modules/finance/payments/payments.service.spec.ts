import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { PaymentsService } from './payments.service';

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
} = {}) {
  const rec = opts.record ?? recordFixture();
  let claimedData: Record<string, unknown> = {};
  const tx = {
    $executeRaw: jest.fn(() => 1),
    studentFeeRecord: {
      findUnique: jest.fn(() => rec),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        id: rec.id,
        ...data,
      })),
    },
    feeInstallment: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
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
  it('auto-verifies a cash payment and settles installment + record to PAID', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new PaymentsService(prisma);

    await service.record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 1000,
        method: 'CASH',
        paidAt: '2027-01-05',
      },
      'finance-1',
    );

    const createArg = tx.paymentRecord.create.mock.calls[0][0] as {
      data: { status: string };
    };
    expect(createArg.data.status).toBe('VERIFIED');
    const instArg = tx.feeInstallment.update.mock.calls[0][0] as {
      data: { status: string };
    };
    expect(instArg.data.status).toBe('PAID');
    const recArg = tx.studentFeeRecord.update.mock.calls[0][0] as {
      data: { status: string };
    };
    expect(recArg.data.status).toBe('PAID');
  });

  it('leaves a bank payment PENDING without touching balances', async () => {
    const { prisma, tx } = buildPrisma();
    const service = new PaymentsService(prisma);

    await service.record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 400,
        method: 'BANK',
        paidAt: '2027-01-05',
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
        paidAt: '2027-01-05',
        },
        'finance-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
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
        paidAt: '2026-12-01T00:00:00.000Z',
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
