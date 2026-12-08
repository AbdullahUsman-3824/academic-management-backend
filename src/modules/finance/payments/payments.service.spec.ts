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
} = {}) {
  const rec = opts.record ?? recordFixture();
  const tx = {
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
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        ...(opts.payment ?? {}),
        ...data,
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

    const payArg = tx.paymentRecord.update.mock.calls[0][0] as {
      data: { status: string };
    };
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
});
