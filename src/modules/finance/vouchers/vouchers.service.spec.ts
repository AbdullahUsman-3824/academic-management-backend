import { BadRequestException } from '@nestjs/common';
import { fakeUsers } from '../../../../test/support/fake-users';
import { PrismaService } from '../../../database/prisma.service';
import { VouchersService } from './vouchers.service';

// How challans follow the balance has its own tests in challan-sync.util.spec.ts.
jest.mock('../common/challan-sync.util', () => ({ syncChallans: jest.fn() }));

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2027-01-05T00:00:00.000Z'));
});
afterEach(() => jest.useRealTimers());

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    status: 'PENDING',
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    netAmount: '1000.00',
    paidAmount: '0.00',
    fineAmount: '0.00',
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
  records?: unknown[];
  voucher?: unknown;
  liveVouchers?: unknown[];
  latestVoucherNo?: string;
  waitingPayment?: unknown;
} = {}) {
  const voucherReads = {
    findUnique: jest.fn(() => ('voucher' in opts ? opts.voucher : null)),
    findUniqueOrThrow: jest.fn(() => opts.voucher),
    findFirst: jest.fn((args?: { where?: { voucherNo?: unknown } }) => {
      if (!args?.where?.voucherNo) return opts.liveVouchers?.[0] ?? null;
      return opts.latestVoucherNo ? { voucherNo: opts.latestVoucherNo } : null;
    }),
    findMany: jest.fn(() => Promise.resolve(opts.liveVouchers ?? [])),
  };
  const findRecords = jest.fn(() =>
    Promise.resolve('records' in opts ? opts.records : [makeRecord()]),
  );
  const systemSetting = {
    findUnique: jest.fn(() => null),
    findMany: jest.fn(() => [
      { key: 'finance.bankAccount', value: 'PK36-COLLEGE' },
    ]),
  };
  const tx = {
    user: fakeUsers(),
    paymentRecord: { findFirst: jest.fn(() => opts.waitingPayment ?? null) },
    feeVoucher: {
      ...voucherReads,
      createMany: jest.fn(() => Promise.resolve({ count: 0 })),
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
    $executeRaw: jest.fn(() => 1),
    systemSetting,
    studentFeeRecord: {
      findUnique: jest.fn(() =>
        'record' in opts ? opts.record : makeRecord(),
      ),
      findUniqueOrThrow: jest.fn(() => opts.record ?? makeRecord()),
      findMany: findRecords,
      update: jest.fn(({ data }: { data: unknown }) => data),
    },
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  const prisma = {
    systemSetting,
    studentFeeRecord: {
      findUnique: jest.fn(() =>
        'record' in opts ? opts.record : makeRecord(),
      ),
      findMany: findRecords,
    },
    user: fakeUsers(),
    feeVoucher: {
      ...voucherReads,
      updateMany: jest.fn(() => Promise.resolve({ count: 0 })),
    },
    $transaction: jest.fn(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
    auditLog: { create: jest.fn(({ data }: { data: unknown }) => data) },
  };

  return { prisma: prisma as unknown as PrismaService, tx };
}

describe('VouchersService.issue', () => {
  it('issues a full-balance challan with a frozen snapshot', async () => {
    const { prisma, tx } = buildPrisma({
      latestVoucherNo: 'LAW-2027-0000005',
    });
    const service = new VouchersService(prisma);

    await service.issue(
      {
        studentFeeRecordId: 'rec-1',
        dueDate: '2027-01-15',
      },
      'finance-1',
    );

    const data = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(data.amountDue).toBe('1000.00');
    expect(data.totalAmount).toBe('1000.00');
    expect(data.type).toBe('FULL');
    expect(data.status).toBe('ISSUED');
    expect(data.issuedById).toBe('finance-1');
    expect(data.voucherNo).toBe('LAW-2027-0000006');
    expect(data.dueDate).toEqual(new Date('2027-01-15'));
    // The account comes from System Settings, never from the request (H-03).
    expect(data.iban).toBe('PK36-COLLEGE');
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
        dueDate: '2027-01-15',
        fineAmount: 50,
      },
      'finance-1',
    );

    const data = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(data.installmentId).toBe('inst-1');
    expect(data.type).toBe('INSTALLMENT');
    expect(data.amountDue).toBe('500.00');
    expect(data.fineAmount).toBe('50.00');
    expect(data.totalAmount).toBe('550.00');
    // The fine must be owed on the target too, or the total cannot be paid.
    expect(tx.feeInstallment.update).toHaveBeenCalledWith({
      where: { id: 'inst-1' },
      data: { fineAmount: '50.00', status: 'PENDING' },
    });
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({ fineAmount: '50.00' }) as unknown,
    });
  });

  it.each([
    ['in the past', '2027-01-04'],
    ['more than a year', '2028-02-01'],
  ])('refuses a due date %s (L-05)', async (message, dueDate) => {
    const { prisma } = buildPrisma();
    await expect(
      new VouchersService(prisma).issue({ studentFeeRecordId: 'rec-1', dueDate }),
    ).rejects.toThrow(message);
  });

  it('refuses to leave out a fine that is owed (M-02)', async () => {
    const { prisma } = buildPrisma({ record: makeRecord({ fineAmount: '300.00' }) });
    await expect(
      new VouchersService(prisma).issue({
        studentFeeRecordId: 'rec-1',
        dueDate: '2027-01-15',
        fineAmount: 0,
      }),
    ).rejects.toThrow('waiver');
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
          dueDate: '2027-01-15',
        },
        'finance-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('VouchersService fine cap', () => {
  const capped = makeRecord({ fineCap: '100.00' });
  const voucher = {
    id: 'v-1',
    status: 'EXPIRED',
    amountDue: '1000.00',
    fineAmount: '0.00',
    lateFineCharged: '0.00',
    studentFeeRecordId: 'rec-1',
    installmentId: null,
    installment: null,
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    studentFeeRecord: capped,
  };
  const fine = (fineAmount: number) => ({ dueDate: '2027-02-15', fineAmount });

  it.each([
    [
      'issue',
      (s: VouchersService, amount: number) =>
        s.issue({ studentFeeRecordId: 'rec-1', ...fine(amount) }),
    ],
    [
      'reissue',
      (s: VouchersService, amount: number) => s.reissue('v-1', fine(amount)),
    ],
    [
      'applyFine',
      (s: VouchersService, amount: number) =>
        s.applyFine('v-1', { fineAmount: amount }),
    ],
  ])('%s refuses a typed fine above the cap', async (_name, call) => {
    const { prisma } = buildPrisma({ record: capped, voucher });
    const service = new VouchersService(prisma);
    await expect(call(service, 100.01)).rejects.toThrow('cap');
    await expect(call(service, 100)).resolves.toBeDefined();
  });
});

describe('VouchersService fine waiver (M-02)', () => {
  const owing = (paidAmount: string) => ({
    id: 'inst-1',
    sequence: 1,
    amount: '3000.00',
    fineAmount: '300.00',
    paidAmount,
    status: 'PENDING',
  });
  const record = makeRecord({
    fineAmount: '300.00',
    installments: [owing('0.00')],
  });
  const voucher = (over: Record<string, unknown> = {}) => ({
    id: 'v-1',
    status: 'ISSUED',
    studentFeeRecordId: 'rec-1',
    installmentId: null,
    installment: null,
    lateFineCharged: '300.00',
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    studentFeeRecord: record,
    waiverFineAmount: null,
    waiverRequestedById: null,
    ...over,
  });

  it('only asks for a lower fine, and needs a reason', async () => {
    const { prisma, tx } = buildPrisma({ record, voucher: voucher() });
    const service = new VouchersService(prisma);
    await expect(
      service.applyFine('v-1', { fineAmount: 0 }, 'finance-1'),
    ).rejects.toThrow('reason');
    await service.applyFine(
      'v-1',
      { fineAmount: 0, remarks: 'hardship case' },
      'finance-1',
    );
    expect(tx.studentFeeRecord.update).not.toHaveBeenCalled();
    expect(tx.feeVoucher.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          waiverFineAmount: '0.00',
          waiverRequestedById: 'finance-1',
        }) as unknown,
      }),
    );
  });

  it('lets only another person approve exactly the amount asked for', async () => {
    const asked = voucher({
      waiverFineAmount: '0.00',
      waiverRequestedById: 'finance-1',
    });
    const { prisma } = buildPrisma({ record, voucher: asked });
    const service = new VouchersService(prisma);
    const approve = (amount: number, who: string) =>
      service.approveWaiver('v-1', { fineAmount: amount }, who);
    await expect(approve(0, 'finance-1')).rejects.toThrow('another person');
    await expect(approve(10, 'finance-2')).rejects.toThrow('changed');
    await expect(approve(0, 'finance-2')).resolves.toBeDefined();
  });

  it('lets an admin lower a fine at once, with a reason', async () => {
    const { prisma, tx } = buildPrisma({ record, voucher: voucher() });
    const service = new VouchersService(prisma);
    await expect(
      service.applyFine('v-1', { fineAmount: 0 }, 'boss-1'),
    ).rejects.toThrow('reason');
    await service.applyFine(
      'v-1',
      { fineAmount: 0, remarks: 'hardship case' },
      'boss-1',
    );
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fineAmount: '0.00' }) as unknown,
      }),
    );
  });

  it('does not waive a fine a settled installment already paid', async () => {
    const settled = makeRecord({
      netAmount: '6000.00',
      fineAmount: '300.00',
      paidAmount: '3300.00',
      installments: [
        owing('3300.00'),
        { ...owing('0.00'), id: 'inst-2', sequence: 2, fineAmount: '0.00' },
      ],
    });
    const { prisma, tx } = buildPrisma({
      record: settled,
      voucher: voucher({ studentFeeRecord: settled }),
    });
    await expect(
      new VouchersService(prisma).applyFine(
        'v-1',
        { fineAmount: 0, remarks: 'hardship case' },
        'finance-1',
      ),
    ).rejects.toThrow('already paid');
    expect(tx.feeVoucher.update).not.toHaveBeenCalled();
  });

  it('does not print a replaced or stopped challan (SEC-AUD-13)', async () => {
    for (const over of [{ status: 'REISSUED' }, { blocked: true }]) {
      const { prisma } = buildPrisma({ record, voucher: voucher(over) });
      await expect(
        new VouchersService(prisma).printHtml('v-1', 'finance-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('renders a sample challan for the template preview without storing or printing', async () => {
    const { prisma, tx } = buildPrisma();
    const html = await new VouchersService(prisma).templatePreviewHtml();

    expect(html).toContain('Ayesha Khan');
    expect(html).toContain('SAMPLE-0001');
    expect(html).toContain('PK36-COLLEGE');
    expect(html).toContain('Muhammadan Law College');
    expect(html).not.toContain('<script>');
    expect(tx.feeVoucher.create).not.toHaveBeenCalled();
    expect(tx.feeVoucher.update).not.toHaveBeenCalled();
  });
});

describe('VouchersService concurrency', () => {
  it('looks for a live challan only after locking the record', async () => {
    const { prisma, tx } = buildPrisma({
      liveVouchers: [{ voucherNo: 'LAW-2027-0000001' }],
    });
    await expect(
      new VouchersService(prisma).issue({
        studentFeeRecordId: 'rec-1',
        dueDate: '2027-01-15',
      }),
    ).rejects.toThrow('LAW-2027-0000001');
    // The other lookup only finds the last used challan number.
    const { calls, invocationCallOrder } = tx.feeVoucher.findFirst.mock;
    const liveCheck = calls.findIndex(([args]) => !args?.where?.voucherNo);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      invocationCallOrder[liveCheck],
    );
    expect(tx.feeVoucher.create).not.toHaveBeenCalled();
  });

  it('keeps a challan whose payment is waiting for approval', async () => {
    const { prisma, tx } = buildPrisma({
      voucher: { id: 'v-1', status: 'ISSUED', studentFeeRecordId: 'rec-1' },
      waitingPayment: { id: 'pay-1' },
    });
    await expect(new VouchersService(prisma).cancel('v-1')).rejects.toThrow(
      'waiting for approval',
    );
    expect(tx.feeVoucher.update).not.toHaveBeenCalled();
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
        dueDate: new Date('2027-01-10T00:00:00.000Z'),
      },
    });
    const service = new VouchersService(prisma);

    await expect(
      service.reissue(
        'v-1',
        { dueDate: '2027-02-15' },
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
        lateFineCharged: '0.00',
        dueDate: new Date('2027-01-10T00:00:00.000Z'),
        bankName: null,
        bankBranch: null,
        iban: null,
        paymentChannel: null,
      },
    });
    const service = new VouchersService(prisma);

    await service.reissue(
      'v-1',
      { dueDate: '2027-02-15' },
      'finance-1',
    );

    const created = tx.feeVoucher.create.mock.calls[0][0].data;
    expect(created.reissuedFromId).toBe('v-1');
    expect(created.status).toBe('ISSUED');
    expect(created.dueDate).toEqual(new Date('2027-02-15'));
    expect(tx.feeVoucher.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v-1' },
        data: expect.objectContaining({ status: 'REISSUED' }) as unknown,
      }),
    );
    // Closed first, or the database would see two live challans (B-01).
    expect(tx.feeVoucher.update.mock.invocationCallOrder[0]).toBeLessThan(
      tx.feeVoucher.create.mock.invocationCallOrder[0],
    );
  });
});

describe('VouchersService.findAll', () => {
  it('reports what was received and what is still payable per challan', async () => {
    const { prisma } = buildPrisma();
    const record = makeRecord({ paidAmount: '400.00', fineAmount: '50.00' });
    const base = {
      status: 'ISSUED',
      dueDate: new Date('2999-01-10T00:00:00.000Z'),
      studentFeeRecord: record,
    };
    const rows = [
      { ...base, id: 'full', installment: null, payments: [
          { amount: '400.00', status: 'VERIFIED' },
          { amount: '100.00', status: 'PENDING' },
        ] },
      {
        ...base,
        id: 'inst',
        installment: { ...record.installments[0], paidAmount: '200.00' },
        payments: [],
      },
    ];
    (prisma as unknown as { $transaction: jest.Mock }).$transaction =
      jest.fn(() => Promise.resolve([rows, 2]));
    (prisma.feeVoucher as unknown as { count: jest.Mock }).count = jest.fn();

    const { data } = await new VouchersService(prisma).findAll({});

    expect(data[0]).toMatchObject({
      receivedAmount: '400.00',
      pendingAmount: '100.00',
      remainingAmount: '650.00',
    });
    expect(data[1]).toMatchObject({
      receivedAmount: '0.00',
      remainingAmount: '300.00',
    });
    expect(data[0]).not.toHaveProperty('payments');
  });
});

describe('VouchersService.reissue late fine', () => {
  const expired = (overrides: Record<string, unknown> = {}) => ({
    id: 'v-1',
    status: 'EXPIRED',
    studentFeeRecordId: 'rec-1',
    installmentId: null,
    fineAmount: '0.00',
    lateFineCharged: '0.00',
    dueDate: new Date('2027-01-10T00:00:00.000Z'),
    ...overrides,
  });
  const reissue = async (
    record: Record<string, unknown>,
    voucher: Record<string, unknown> = {},
  ) => {
    const { prisma, tx } = buildPrisma({
      record: makeRecord(record),
      voucher: expired(voucher),
    });
    const service = new VouchersService(prisma);
    const preview = await service.reissuePreview('v-1');
    // Same call the finance desk makes: send back the previewed fine.
    await service.reissue('v-1', {
      dueDate: '2027-02-15',
      fineAmount: Number(preview.fineAmount),
    });
    return { tx, created: tx.feeVoucher.create.mock.calls[0][0].data };
  };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-15T00:00:00.000Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('saves the fine on the fee record', async () => {
    const { tx, created } = await reissue({});
    expect(created.totalAmount).toBe('1500.00');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({ fineAmount: '500.00' }) as unknown,
    });
  });

  it('does not charge late days that were charged before (M-03)', async () => {
    const { created } = await reissue(
      { fineAmount: '500.00' },
      { lateFineCharged: '500.00' },
    );
    expect(created.fineAmount).toBe('500.00');
  });

  it('saves an installment fine without erasing other fines', async () => {
    const { tx, created } = await reissue(
      { fineAmount: '70.00' },
      { installmentId: 'inst-1' },
    );
    expect(created.totalAmount).toBe('1000.00');
    expect(tx.feeInstallment.update).toHaveBeenCalledWith({
      where: { id: 'inst-1' },
      data: { fineAmount: '500.00', status: 'PENDING' },
    });
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({ fineAmount: '570.00' }) as unknown,
    });
  });

  it('adds to a fine already owed, up to the cap', async () => {
    const { created } = await reissue({ fineAmount: '300.00' });
    expect(created.fineAmount).toBe('800.00');
    const capped = await reissue({ fineAmount: '300.00', fineCap: '600.00' });
    expect(capped.created.fineAmount).toBe('600.00');
  });

  it('charges only the unpaid part of a partly paid fine', async () => {
    const { tx, created } = await reissue({
      paidAmount: '1100.00',
      fineAmount: '300.00',
    });
    expect(created.amountDue).toBe('0.00');
    expect(created.totalAmount).toBe('700.00');
    expect(tx.studentFeeRecord.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: expect.objectContaining({ fineAmount: '800.00' }) as unknown,
    });
  });

  it('recovers a fine that older reissues kept only on the voucher', async () => {
    const { created } = await reissue({}, { fineAmount: '200.00' });
    expect(created.fineAmount).toBe('700.00');
  });

  it('refuses when a payment changed the balance meanwhile', async () => {
    const { prisma, tx } = buildPrisma({ voucher: expired() });
    tx.studentFeeRecord.findUnique.mockReturnValueOnce(
      makeRecord({ paidAmount: '100.00' }),
    );
    await expect(
      new VouchersService(prisma).reissue('v-1', {
        dueDate: '2027-02-15',
      }),
    ).rejects.toThrow('balance just changed');
    expect(tx.feeVoucher.create).not.toHaveBeenCalled();
  });
});

describe('VouchersService.issueForRecords', () => {
  it('issues only the current installment and numbers it after the highest used number', async () => {
    const { prisma, tx } = buildPrisma({
      records: [
        makeRecord({
          studentId: 'stu-1',
          installmentCount: 2,
          fineAmount: '0.00',
        }),
      ],
      latestVoucherNo: 'LAW-2027-0000121',
    });
    const service = new VouchersService(prisma);

    const res = await service.issueForRecords(['rec-1'], new Date('2027-01-15'), 'finance-1');

    expect(res.issued).toBe(1);
    const { createMany } = tx.feeVoucher;
    // Locked before looking for live challans, or two runs could both issue.
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.feeVoucher.findMany.mock.invocationCallOrder[0],
    );
    const [{ data: rows }] = createMany.mock.calls[0] as unknown as [{ data: Array<{
      installmentId: string | null;
      voucherNo: string;
      dueDate: Date;
    }> }];
    expect(rows).toHaveLength(1);
    expect(rows[0].installmentId).toBe('inst-1');
    expect(rows[0].dueDate).toEqual(new Date('2027-01-15'));
    expect(rows[0].voucherNo.replace(/^LAW-\d{4}-/, '')).toBe('0000122');
  });

  it('skips the record when the current installment already has a live challan', async () => {
    const { prisma } = buildPrisma({
      records: [
        makeRecord({
          studentId: 'stu-1',
          installmentCount: 2,
          fineAmount: '0.00',
        }),
      ],
      liveVouchers: [{ studentFeeRecordId: 'rec-1', installmentId: 'inst-1' }],
    });
    const service = new VouchersService(prisma);

    const res = await service.issueForRecords(['rec-1'], new Date('2027-01-15'), 'finance-1');

    expect(res.issued).toBe(0);
    expect(res.skipped).toBe(1);
  });
});

describe('VouchersService.expireOverdueVouchers', () => {
  it('persists EXPIRED for ISSUED challans whose window has passed', async () => {
    const { prisma } = buildPrisma();
    const updateMany = (
      prisma.feeVoucher as unknown as { updateMany: jest.Mock }
    ).updateMany;
    updateMany.mockResolvedValueOnce({ count: 2 });
    const service = new VouchersService(prisma);

    const count = await service.expireOverdueVouchers();

    expect(count).toBe(2);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        status: 'ISSUED',
        dueDate: { lt: expect.any(Date) as Date },
      },
      data: { status: 'EXPIRED' },
    });
  });
});

describe('VouchersService.issueCustom', () => {
  const dto = { studentFeeRecordId: 'rec-1', amount: 200, dueDate: '2027-01-15' };

  it.each([
    ['more than is owed', { amount: 1000.01 }, {}, 'outstanding dues (1000.00'],
    ['a deadline in the past', { dueDate: '2027-01-04' }, {}, 'in the past'],
    ['an unknown installment', { installmentId: 'x' }, {}, 'does not belong'],
    ['a waiting payment', {}, { waitingPayment: { id: 'p' } }, 'waiting'],
    ['a cancelled fee', {}, { record: makeRecord({ status: 'CANCELLED' }) }, 'cancelled'],
  ])('refuses %s', async (_name, over, opts, message) => {
    const { prisma, tx } = buildPrisma(opts);
    await expect(
      new VouchersService(prisma).issueCustom({ ...dto, ...over }, 'finance-1'),
    ).rejects.toThrow(message);
    expect(tx.feeVoucher.create).not.toHaveBeenCalled();
    expect(tx.feeInstallment.update).not.toHaveBeenCalled();
  });
});

describe('VouchersService.reissuePreview', () => {
  // 02:00 in Karachi on the 13th is still the 12th in UTC.
  it.each(['2027-01-12T21:00:00.000Z', '2027-01-13T12:00:00.000Z'])(
    'charges 300 for three days at 100 a day (%s)',
    async (now) => {
      jest.setSystemTime(new Date(now));
      const { prisma } = buildPrisma({
        voucher: {
          id: 'v-1',
          status: 'EXPIRED',
          studentFeeRecordId: 'rec-1',
          installmentId: null,
          fineAmount: '0.00',
          lateFineCharged: '0.00',
          dueDate: new Date('2027-01-10T00:00:00.000Z'),
        },
      });
      const res = await new VouchersService(prisma).reissuePreview('v-1');
      expect(res.fineAmount).toBe('300.00');
    },
  );

  it('returns the outstanding amount, accrued fine and new total', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-16T00:00:00.000Z'));
    try {
      const { prisma } = buildPrisma({
        voucher: {
          id: 'v-1',
          status: 'EXPIRED',
          studentFeeRecordId: 'rec-1',
          installmentId: null,
          fineAmount: '0.00',
          lateFineCharged: '0.00',
          dueDate: new Date('2027-01-10T00:00:00.000Z'),
        },
        record: makeRecord({
          paidAmount: '400.00',
          graceDays: 0,
          dailyFineAmount: '100.00',
        }),
      });
      const service = new VouchersService(prisma);

      const res = await service.reissuePreview('v-1');

      // Already-paid money is never charged again; the fine accrues from the
      // expired challan's own due date.
      expect(res.amountDue).toBe('600.00');
      expect(res.fineAmount).toBe('600.00');
      expect(res.totalAmount).toBe('1200.00');
    } finally {
      jest.useRealTimers();
    }
  });
});
