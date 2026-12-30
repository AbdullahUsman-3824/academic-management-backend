import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { fakeUsers } from '../../../../test/support/fake-users';
import { PrismaService } from '../../../database/prisma.service';
import { syncChallans } from '../common/challan-sync.util';
import { PaymentsService, referenceKey } from './payments.service';

// How challans follow the balance has its own tests in challan-sync.util.spec.ts.
jest.mock('../common/challan-sync.util', () => ({ syncChallans: jest.fn() }));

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
  booksClosedThrough?: string;
} = {}) {
  const rec = opts.record ?? recordFixture();
  let claimedData: Record<string, unknown> = {};
  const tx = {
    user: fakeUsers(),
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
      findMany: jest.fn(() => (opts.waiting ?? []).map((amount) => ({ amount, fineAmount: '0.00' }))),
      findUnique: jest.fn(() => opts.payment ?? null),
      update: jest.fn(),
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
    systemSetting: { findUnique: jest.fn(() => null),
      findMany: jest.fn(() =>
        opts.booksClosedThrough
          ? [
              {
                key: 'finance.booksClosedThrough',
                value: opts.booksClosedThrough,
              },
            ]
          : [],
      ),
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
  it.each(['BANK', 'CASH'] as const)('leaves a %s payment PENDING without touching balances', async (method) => {
    const { prisma, tx } = buildPrisma();
    const service = new PaymentsService(prisma);

    await service.record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 400,
        method,
        transactionRef: 'TXN-1001',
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
        transactionRef: 'TXN-1001',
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

  it('keeps an added fine on the payment until it is verified (M-04)', async () => {
    const { result, tx } = record({ amount: 1050, fineAmount: 50 });
    await expect(result).resolves.toMatchObject({ fineAmount: '50.00' });
    expect(tx.feeInstallment.update).not.toHaveBeenCalled();
    expect(tx.studentFeeRecord.update).not.toHaveBeenCalled();
  });

  it('needs a reference for everything but cash (H-02)', async () => {
    await expect(record({ transactionRef: ' -- ' }).result).rejects.toThrow(
      'transaction reference',
    );
    await expect(
      record({ method: 'CASH', transactionRef: undefined }).result,
    ).resolves.toMatchObject({ referenceKey: null });
    expect(referenceKey('TXN 77-88/99')).toBe(referenceKey('txn778899'));
  });

  it('refuses a transfer that is already recorded (H-02)', async () => {
    const { prisma, tx } = buildPrisma();
    tx.paymentRecord.create.mockImplementation(() => {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: 'test',
      });
    });
    await expect(
      new PaymentsService(prisma).record({
        studentFeeRecordId: 'rec-1',
        amount: 100,
        method: 'BANK',
        transactionRef: 'TXN-1001',
        paidAt: PAID_AT,
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('never collects more than the whole fee owes (H-05)', async () => {
    const almostPaid = { ...recordFixture(), paidAmount: '950.00' };
    await expect(
      record({ amount: 100 }, { record: almostPaid }).result,
    ).rejects.toThrow('remaining due (50.00 PKR');
  });

  const voucher = {
    id: 'v-1',
    studentFeeRecordId: 'rec-1',
    installmentId: 'inst-1',
    status: 'ISSUED',
    blocked: false,
    dueDate: new Date(Date.now() + 10 * DAY),
  };

  it('credits what the challan asks for, not another installment (H-01)', async () => {
    const ask = { voucherId: 'v-1', installmentId: 'inst-2' };
    await expect(record(ask, { voucher }).result).rejects.toThrow('challan');
    await expect(
      record({ voucherId: 'v-1', installmentId: undefined }, { voucher }).result,
    ).resolves.toMatchObject({ installmentId: 'inst-1' });
  });

  it('takes no payment on a stopped challan (SEC-AUD-04)', async () => {
    await expect(
      record({ voucherId: 'v-1' }, { voucher: { ...voucher, blocked: true } })
        .result,
    ).rejects.toThrow('stopped');
  });

  it('refuses a date in a closed period (H-08)', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await expect(
      record({}, { booksClosedThrough: today }).result,
    ).rejects.toThrow('books are closed');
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
    paidAt: new Date(PAID_AT),
  };

  it('refuses to let the recorder verify their own payment', async () => {
    const { prisma, tx } = buildPrisma({ payment: pending });
    await expect(
      new PaymentsService(prisma).verify('pay-1', 'finance-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.paymentRecord.updateMany).not.toHaveBeenCalled();
  });

  it('lets an admin verify a payment they recorded', async () => {
    const { prisma, tx } = buildPrisma({
      payment: { ...pending, receivedById: 'boss-1' },
    });
    await new PaymentsService(prisma).verify('pay-1', 'boss-1');
    expect(tx.studentFeeRecord.update).toHaveBeenCalled();
  });

  it('counts a payment recorded by an admin at once', async () => {
    const { prisma, tx } = buildPrisma({
      payment: { ...pending, receivedById: 'boss-1' },
    });
    const saved = await new PaymentsService(prisma).record(
      {
        studentFeeRecordId: 'rec-1',
        installmentId: 'inst-1',
        amount: 1000,
        method: 'CASH',
        paidAt: PAID_AT,
      } as never,
      'boss-1',
    );
    expect(saved.status).toBe('VERIFIED');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledTimes(1);
  });

  it('lets another person verify it and settles the fee', async () => {
    const { prisma, tx } = buildPrisma({ payment: pending });
    await new PaymentsService(prisma).verify('pay-1', 'finance-2');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({
        paidAmount: '1000.00',
        status: 'PAID',
      }) as unknown,
    });
    expect(syncChallans).toHaveBeenCalledWith(tx, 'rec-1', 'finance-2');
    expect(tx.paymentRecord.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { allocations: [{ installmentId: 'inst-1', amount: '1000.00' }] },
    });
  });

  it('charges the fine the payment brought along when it is verified', async () => {
    const { prisma, tx } = buildPrisma({
      payment: { ...pending, amount: 100, fineAmount: '50.00' },
    });
    await new PaymentsService(prisma).verify('pay-1', 'finance-2');
    expect(tx.feeInstallment.update).toHaveBeenCalledWith({
      where: { id: 'inst-1' },
      data: { fineAmount: '50.00', status: 'PENDING' },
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
        paidAt: new Date(PAID_AT),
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
        paidAt: new Date(PAID_AT),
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
        paidAt: new Date(PAID_AT),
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
        paidAt: new Date(PAID_AT),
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
        paidAt: new Date(PAID_AT),
      },
    });
    await new PaymentsService(prisma).verify('pay-1', 'finance-1');
    return tx;
  };

  it.each([
    [400, '0.00', '400.00', 'PARTIAL'],
    [600, '400.00', '1000.00', 'PAID'],
  ])('adds %s to %s already paid', async (amount, before, paid, status) => {
    const tx = await verifyAmount(amount, before);
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({ paidAmount: paid, status }) as unknown,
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
