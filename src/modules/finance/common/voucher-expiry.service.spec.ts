import { VoucherStatus } from '../../../generated/prisma/enums';
import { VoucherExpiryService } from './voucher-expiry.service';

function serviceWith(updateMany: jest.Mock) {
  return new VoucherExpiryService({
    feeVoucher: { updateMany },
  } as never);
}

describe('VoucherExpiryService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // Late afternoon on Dec 9, 2026 in the process timezone.
    jest.setSystemTime(new Date(2026, 11, 9, 15, 30));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("anchors today's calendar date at UTC midnight", () => {
    const today = serviceWith(jest.fn()).startOfToday();

    expect(today.toISOString()).toBe('2026-12-09T00:00:00.000Z');
  });

  it('leaves a challan due today payable and sweeps with a strict boundary', async () => {
    const updateMany = jest.fn(() => Promise.resolve({ count: 0 }));
    const service = serviceWith(updateMany);
    const today = service.startOfToday();

    await service.expireOverdueVouchers();

    expect(
      service.effectiveStatus(
        { status: VoucherStatus.ISSUED, dueDate: today },
        today,
      ),
    ).toBe(VoucherStatus.ISSUED);
    expect(updateMany).toHaveBeenCalledWith({
      where: { status: VoucherStatus.ISSUED, dueDate: { lt: today } },
      data: { status: VoucherStatus.EXPIRED },
    });
  });

  it('expires a challan due yesterday but never touches terminal statuses', () => {
    const service = serviceWith(jest.fn());
    const today = service.startOfToday();
    const yesterday = new Date(Date.UTC(2026, 11, 8));

    expect(
      service.effectiveStatus(
        { status: VoucherStatus.ISSUED, dueDate: yesterday },
        today,
      ),
    ).toBe(VoucherStatus.EXPIRED);
    expect(
      service.effectiveStatus(
        { status: VoucherStatus.PAID, dueDate: yesterday },
        today,
      ),
    ).toBe(VoucherStatus.PAID);
    expect(
      service.effectiveStatus(
        { status: VoucherStatus.CANCELLED, dueDate: yesterday },
        today,
      ),
    ).toBe(VoucherStatus.CANCELLED);
  });

  it('advances the boundary only at the next local midnight', () => {
    const service = serviceWith(jest.fn());
    const dueToday = service.startOfToday();

    jest.setSystemTime(new Date(2026, 11, 9, 23, 59, 59));
    expect(service.startOfToday().toISOString()).toBe(
      '2026-12-09T00:00:00.000Z',
    );
    expect(
      service.effectiveStatus({
        status: VoucherStatus.ISSUED,
        dueDate: dueToday,
      }),
    ).toBe(VoucherStatus.ISSUED);

    jest.setSystemTime(new Date(2026, 11, 10, 0, 0, 1));
    expect(service.startOfToday().toISOString()).toBe(
      '2026-12-10T00:00:00.000Z',
    );
    expect(
      service.effectiveStatus({
        status: VoucherStatus.ISSUED,
        dueDate: dueToday,
      }),
    ).toBe(VoucherStatus.EXPIRED);
  });
});
