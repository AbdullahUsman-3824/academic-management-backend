import { generateVoucherNo, computeFinePaisa } from './voucher.util';

describe('voucher.util', () => {
  it('formats the challan number', () => {
    expect(generateVoucherNo(2027, 42)).toBe('LAW-2027-0000042');
    expect(generateVoucherNo(2027, 1)).toBe('LAW-2027-0000001');
  });

  it('accrues a daily fine after due + grace', () => {
    const fine = computeFinePaisa({
      dueDate: new Date('2027-01-10T00:00:00.000Z'),
      graceDays: 0,
      dailyFineAmount: 100,
      asOf: new Date('2027-01-20T00:00:00.000Z'),
    });
    expect(fine).toBe(100000); // 10 days * 100 * 100 paisa
  });

  it('respects grace days', () => {
    const fine = computeFinePaisa({
      dueDate: new Date('2027-01-10T00:00:00.000Z'),
      graceDays: 5,
      dailyFineAmount: 100,
      asOf: new Date('2027-01-20T00:00:00.000Z'),
    });
    expect(fine).toBe(50000); // 5 days past (due + grace)
  });

  it('is zero before the deadline', () => {
    const fine = computeFinePaisa({
      dueDate: new Date('2027-01-10T00:00:00.000Z'),
      graceDays: 0,
      dailyFineAmount: 100,
      asOf: new Date('2027-01-05T00:00:00.000Z'),
    });
    expect(fine).toBe(0);
  });

  it('caps the fine', () => {
    const fine = computeFinePaisa({
      dueDate: new Date('2027-01-10T00:00:00.000Z'),
      graceDays: 0,
      dailyFineAmount: 100,
      fineCap: 500,
      asOf: new Date('2027-03-10T00:00:00.000Z'),
    });
    expect(fine).toBe(50000); // capped at 500.00
  });
});
