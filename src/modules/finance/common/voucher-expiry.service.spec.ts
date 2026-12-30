import { VoucherStatus } from '../../../generated/prisma/enums';
import { VoucherExpiryService } from './voucher-expiry.service';
import { startOfInstitutionDay } from '../../system-settings/institution-config.util';

function serviceWith(updateMany: jest.Mock) {
  return new VoucherExpiryService({
    feeVoucher: { updateMany },
  } as never);
}

describe('VoucherExpiryService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // Late afternoon on Dec 9, 2026 in Karachi, the default institution timezone.
    jest.setSystemTime(new Date('2026-12-09T15:30:00+05:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("anchors today's institution calendar date at UTC midnight", async () => {
    const today = await serviceWith(jest.fn()).startOfToday();

    expect(today.toISOString()).toBe('2026-12-09T00:00:00.000Z');
  });

  it('uses the configured timezone when choosing the due-date processing day', async () => {
    const prisma = {
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([
          { key: 'institution.timezone', value: 'America/Los_Angeles' },
        ]),
      },
    } as never;
    const day = await startOfInstitutionDay(prisma, new Date('2026-12-10T01:00:00.000Z'));
    expect(day.toISOString()).toBe('2026-12-09T00:00:00.000Z');
  });

  it('leaves a challan due today payable and sweeps with a strict boundary', async () => {
    const updateMany = jest.fn(() => Promise.resolve({ count: 0 }));
    const service = serviceWith(updateMany);
    const today = await service.startOfToday();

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

  it('expires a challan due yesterday but never touches terminal statuses', async () => {
    const service = serviceWith(jest.fn());
    const today = await service.startOfToday();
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

  it('advances the boundary only at the next institution midnight', async () => {
    const service = serviceWith(jest.fn());
    const dueToday = await service.startOfToday();

    jest.setSystemTime(new Date('2026-12-09T23:59:59+05:00'));
    expect((await service.startOfToday()).toISOString()).toBe(
      '2026-12-09T00:00:00.000Z',
    );
    expect(
      service.effectiveStatus({
        status: VoucherStatus.ISSUED,
        dueDate: dueToday,
      }, await service.startOfToday()),
    ).toBe(VoucherStatus.ISSUED);

    jest.setSystemTime(new Date('2026-12-10T00:00:01+05:00'));
    const tomorrow = await service.startOfToday();
    expect(tomorrow.toISOString()).toBe(
      '2026-12-10T00:00:00.000Z',
    );
    expect(
      service.effectiveStatus({
        status: VoucherStatus.ISSUED,
        dueDate: dueToday,
      }, tomorrow),
    ).toBe(VoucherStatus.EXPIRED);
  });
});
