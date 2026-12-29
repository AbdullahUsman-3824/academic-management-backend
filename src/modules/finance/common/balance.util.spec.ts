import type { Prisma } from '../../../generated/prisma/client';
import { fakeFee, installment } from '../../../../test/support/fake-fee';
import {
  changeFine,
  changeNet,
  creditPayment,
  debitPayment,
  paidFeePaisa,
  planCustomInstallment,
  repriceInstallments,
  unpaidFinePaisa,
} from './balance.util';

const run = (fee: ReturnType<typeof fakeFee>) =>
  fee.tx as unknown as Prisma.TransactionClient;
const column = (
  fee: ReturnType<typeof fakeFee>,
  key: 'amount' | 'fineAmount' | 'paidAmount' | 'status',
) => fee.installments.map((i) => i[key]);
const three = (over: Parameters<typeof installment>[2][] = []) =>
  fakeFee({
    installments: [1, 2, 3].map((n) => installment(n, '100.00', over[n - 1])),
  });

describe('creditPayment and debitPayment', () => {
  it('spreads a whole-fee payment oldest first and remembers where it went', async () => {
    const fee = three();
    const allocations = await creditPayment(run(fee), 'rec-1', null, 15_000);
    expect(allocations).toEqual([
      { installmentId: 'inst-1', amount: '100.00' },
      { installmentId: 'inst-2', amount: '50.00' },
    ]);
    expect(column(fee, 'status')).toEqual(['PAID', 'PARTIAL', 'PENDING']);
    expect(fee.record).toMatchObject({ paidAmount: '150.00', status: 'PARTIAL' });
  });

  it('takes a reversed payment back from exactly the same installments (M-01)', async () => {
    const fee = three();
    const allocations = await creditPayment(run(fee), 'rec-1', null, 15_000);
    await creditPayment(run(fee), 'rec-1', 'inst-3', 10_000);
    await debitPayment(run(fee), {
      studentFeeRecordId: 'rec-1',
      installmentId: null,
      amount: '150.00',
      allocations: allocations as never,
    });
    expect(column(fee, 'paidAmount')).toEqual(['0.00', '0.00', '100.00']);
    expect(fee.record).toMatchObject({ paidAmount: '100.00', status: 'PARTIAL' });
  });
});

describe('planCustomInstallment', () => {
  const plan = async (
    fee: ReturnType<typeof fakeFee>,
    id: string,
    duePaisa: number,
  ) => {
    await planCustomInstallment(
      run(fee),
      { id: 'rec-1', installments: fee.installments },
      id,
      duePaisa,
    );
    return column(fee, 'amount');
  };

  it('moves what the student cannot pay now to the next installment', async () => {
    const fee = three();
    expect(await plan(fee, 'inst-1', 4_000)).toEqual(['40.00', '160.00', '100.00']);
  });

  it('adds an installment when none is left to take the rest', async () => {
    const fee = three();
    expect(await plan(fee, 'inst-3', 4_000)).toEqual([
      '100.00',
      '100.00',
      '40.00',
      '60.00',
    ]);
    expect(fee.record.installmentCount).toBe(4);
  });

  it('keeps what was already paid on a part-paid installment', async () => {
    const fee = three([{ paidAmount: '30.00', status: 'PARTIAL' }]);
    expect(await plan(fee, 'inst-1', 2_000)).toEqual(['50.00', '150.00', '100.00']);
    expect(column(fee, 'paidAmount')).toEqual(['30.00', '0.00', '0.00']);
  });

  it('keeps the fine with the challan and moves it only when it must', async () => {
    const fee = three([{ fineAmount: '30.00' }]);
    expect(await plan(fee, 'inst-1', 5_000)).toEqual(['20.00', '180.00', '100.00']);
    expect(column(fee, 'fineAmount')).toEqual(['30.00', '0.00', '0.00']);

    const small = three([{ fineAmount: '30.00' }]);
    expect(await plan(small, 'inst-1', 1_000)).toEqual(['0.00', '200.00', '100.00']);
    expect(column(small, 'fineAmount')).toEqual(['10.00', '20.00', '0.00']);
  });

  it('takes a larger amount from the installments that follow', async () => {
    const fee = three();
    expect(await plan(fee, 'inst-1', 25_000)).toEqual(['250.00', '0.00', '50.00']);
  });
});

describe('changeFine', () => {
  it('keeps record and installments equal when a fee-wide fine is charged', async () => {
    const fee = three([{ paidAmount: '100.00', status: 'PAID' }]);
    await changeFine(run(fee), 'rec-1', null, 2_500);
    expect(column(fee, 'fineAmount')).toEqual(['0.00', '25.00', '0.00']);
    expect(fee.record.fineAmount).toBe('25.00');
  });

  it('never erases the fine of another installment (SEC-AUD-06)', async () => {
    const fee = three([{ fineAmount: '30.00' }]);
    await changeFine(run(fee), 'rec-1', 'inst-2', 2_000);
    expect(column(fee, 'fineAmount')).toEqual(['30.00', '20.00', '0.00']);
    expect(fee.record.fineAmount).toBe('50.00');
  });

  it('refuses to take away a fine a settled installment already paid', async () => {
    const fee = three([
      { fineAmount: '30.00', paidAmount: '130.00', status: 'PAID' },
      { fineAmount: '20.00' },
    ]);
    expect(unpaidFinePaisa(fee.installments)).toBe(2_000);
    await expect(changeFine(run(fee), 'rec-1', null, -4_000)).rejects.toThrow(
      /already paid/,
    );
    expect(fee.record.fineAmount).toBe('50.00');
  });

  it('takes an unpaid fine off both the record and its installment', async () => {
    const fee = three([{ fineAmount: '30.00' }]);
    await changeFine(run(fee), 'rec-1', null, -3_000);
    expect(column(fee, 'fineAmount')).toEqual(['0.00', '0.00', '0.00']);
    expect(fee.record.fineAmount).toBe('0.00');
  });
});

describe('changeNet', () => {
  it('re-prices a part-paid installment too (H-06)', async () => {
    const fee = three([
      { paidAmount: '100.00', status: 'PAID' },
      { paidAmount: '40.00', status: 'PARTIAL' },
    ]);
    await changeNet(run(fee), 'rec-1', 20_000);
    expect(column(fee, 'amount')).toEqual(['100.00', '62.50', '37.50']);
    expect(fee.record).toMatchObject({ netAmount: '200.00', status: 'PARTIAL' });
  });

  it('counts a fully covered fee as PAID and reopens it when the cover ends', async () => {
    const fee = three();
    await changeNet(run(fee), 'rec-1', 0);
    expect(fee.record.status).toBe('PAID');
    await changeNet(run(fee), 'rec-1', 30_000);
    expect(fee.record.status).toBe('PENDING');
    const total = column(fee, 'amount').reduce((s, a) => s + Number(a), 0);
    expect(total).toBe(300);
  });

  it('never goes below fee money already received', () => {
    const paid = installment(1, '100.00', { paidAmount: '80.00' });
    expect(() => repriceInstallments([paid], 7_999)).toThrow('already paid');
    expect(
      paidFeePaisa({ fineAmount: '0', paidAmount: '80', installments: [paid] }),
    ).toBe(8_000);
  });
});
