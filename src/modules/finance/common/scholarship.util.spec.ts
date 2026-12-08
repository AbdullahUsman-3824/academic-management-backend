import { computeDiscount, type ScholarshipInput } from './scholarship.util';

const s = (o: Partial<ScholarshipInput>): ScholarshipInput => ({
  id: o.id ?? 'sch-1',
  title: o.title ?? 'Merit',
  type: o.type ?? 'PERCENTAGE',
  value: o.value ?? 0,
  scope: o.scope ?? 'ALL_COMPONENTS',
  componentCode: o.componentCode ?? null,
});

describe('scholarship.util computeDiscount', () => {
  it('applies a percentage discount across all components', () => {
    const r = computeDiscount(100000, null, [s({ type: 'PERCENTAGE', value: 10 })]);
    expect(r.discountPaisa).toBe(10000);
    expect(r.netPaisa).toBe(90000);
    expect(r.applied).toHaveLength(1);
  });

  it('applies a fixed discount', () => {
    const r = computeDiscount(100000, null, [s({ type: 'FIXED', value: 500 })]);
    expect(r.discountPaisa).toBe(50000);
    expect(r.netPaisa).toBe(50000);
  });

  it('applies a component-scoped discount only to that component', () => {
    const components = [
      { code: 'tuition', name: 'Tuition', amount: 800 },
      { code: 'library', name: 'Library', amount: 200 },
    ];
    const r = computeDiscount(
      100000,
      components,
      [s({ type: 'FIXED', value: 100, scope: 'COMPONENT', componentCode: 'library' })],
    );
    expect(r.discountPaisa).toBe(10000);
    expect(r.netPaisa).toBe(90000);
  });

  it('ignores a component-scoped scholarship when the component is absent', () => {
    const r = computeDiscount(
      100000,
      [{ code: 'tuition', name: 'Tuition', amount: 1000 }],
      [s({ type: 'FIXED', value: 100, scope: 'COMPONENT', componentCode: 'lab' })],
    );
    expect(r.discountPaisa).toBe(0);
    expect(r.netPaisa).toBe(100000);
  });

  it('caps total discount so net never goes below zero', () => {
    const r = computeDiscount(100000, null, [
      s({ type: 'FIXED', value: 1500 }),
      s({ id: 'sch-2', type: 'PERCENTAGE', value: 50 }),
    ]);
    expect(r.discountPaisa).toBe(100000);
    expect(r.netPaisa).toBe(0);
  });

  it('stacks multiple scholarships', () => {
    const r = computeDiscount(100000, null, [
      s({ type: 'PERCENTAGE', value: 10 }),
      s({ id: 'sch-2', type: 'FIXED', value: 100 }),
    ]);
    expect(r.discountPaisa).toBe(20000);
    expect(r.netPaisa).toBe(80000);
  });
});
