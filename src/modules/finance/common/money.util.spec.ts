import {
  amountToPaisa,
  paisaToAmount,
  splitInstallments,
  addMonths,
} from './money.util';

describe('money.util', () => {
  it('converts amounts to paisa and back exactly', () => {
    expect(amountToPaisa('1000.00')).toBe(100000);
    expect(amountToPaisa(45000)).toBe(4500000);
    expect(amountToPaisa(0)).toBe(0);
    expect(paisaToAmount(100000)).toBe('1000.00');
    expect(paisaToAmount(33334)).toBe('333.34');
    expect(paisaToAmount(5)).toBe('0.05');
  });

  it('splits into installments that sum EXACTLY, last absorbs remainder', () => {
    const three = splitInstallments(100000, 3);
    expect(three).toEqual([33333, 33333, 33334]);
    expect(three.reduce((a, b) => a + b, 0)).toBe(100000);

    expect(splitInstallments(100000, 2)).toEqual([50000, 50000]);
    expect(splitInstallments(100000, 1)).toEqual([100000]);

    const odd = splitInstallments(100001, 3);
    expect(odd.reduce((a, b) => a + b, 0)).toBe(100001);
    expect(odd[odd.length - 1]).toBe(33335);
  });

  it('rejects invalid split parameters', () => {
    expect(() => splitInstallments(100, 4)).toThrow();
    expect(() => splitInstallments(100, 0)).toThrow();
    expect(() => splitInstallments(-1, 2)).toThrow();
  });

  it('adds months, clamping to month end', () => {
    const jan31 = new Date('2027-01-31T00:00:00.000Z');
    const feb = addMonths(jan31, 1);
    expect(feb.getUTCMonth()).toBe(1); // February
    expect(feb.getUTCDate()).toBe(28); // clamped (2027 not a leap year)
  });
});
