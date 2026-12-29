import type { Prisma } from '../../../generated/prisma/client';
import { fakeFee, installment } from '../../../../test/support/fake-fee';
import { syncChallans } from './challan-sync.util';

const challan = (over: Record<string, unknown> = {}) => ({
  id: 'v-1',
  voucherNo: 'LAW-2027-0000001',
  status: 'ISSUED',
  installmentId: null,
  amountDue: '100.00',
  fineAmount: '0.00',
  totalAmount: '100.00',
  dueDate: new Date('2027-01-10'),
  createdAt: new Date('2027-01-01'),
  payments: [],
  ...over,
});
const sync = async (
  row: Parameters<typeof installment>[2],
  ...vouchers: ReturnType<typeof challan>[]
) => {
  const fee = fakeFee({ installments: [installment(1, '100.00', row)], vouchers });
  await syncChallans(fee.tx as unknown as Prisma.TransactionClient, 'rec-1', 'u');
  return fee;
};

describe('syncChallans', () => {
  it('closes a challan only once everything it asks for is paid', async () => {
    const part = await sync(
      { paidAmount: '40.00' },
      challan({ payments: [{ amount: '40.00' }] }),
    );
    expect(part.vouchers[0]).toMatchObject({
      status: 'ISSUED',
      totalAmount: '100.00',
    });
    const full = await sync({ paidAmount: '100.00' }, challan());
    expect(full.vouchers[0].status).toBe('PAID');
  });

  it('lowers the amount by what was paid some other way', async () => {
    const fee = await sync({ paidAmount: '40.00' }, challan());
    expect(fee.vouchers[0]).toMatchObject({
      status: 'ISSUED',
      totalAmount: '60.00',
    });
    expect(fee.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('opens a paid challan again when its money is taken back', async () => {
    const fee = await sync({}, challan({ status: 'PAID' }));
    expect(fee.vouchers[0].status).toBe('ISSUED');
  });

  it('does not reopen it beside another open challan', async () => {
    const fee = await sync(
      {},
      challan({ id: 'v-2' }),
      challan({ status: 'PAID' }),
    );
    expect(fee.vouchers[1].status).toBe('PAID');
  });

  it('cancels a challan when a discount leaves nothing to pay', async () => {
    const fee = await sync({ amount: '0.00' }, challan());
    expect(fee.vouchers[0].status).toBe('CANCELLED');
  });
});
