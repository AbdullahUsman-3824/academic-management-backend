/**
 * Scholarship / discount computation.
 *
 * A scholarship is granted once to a student and, when `recurring`, is applied
 * automatically to every new fee assignment while it is active. Discounts are
 * computed in integer paisa and capped so the net amount never goes below 0.
 */
import { amountToPaisa } from './money.util';

export interface FeeComponentInput {
  name: string;
  amount: number; // PKR (Decimal-ish)
  code?: string;
}

export interface ScholarshipInput {
  id: string;
  title: string;
  type: 'PERCENTAGE' | 'FIXED';
  value: number | string | { toString(): string };
  scope: 'ALL_COMPONENTS' | 'COMPONENT';
  componentCode?: string | null;
}

export interface AppliedScholarship {
  scholarshipId: string;
  title: string;
  type: string;
  scope: string;
  componentCode?: string | null;
  discountAmount: string; // PKR, 2 decimals
}

export interface DiscountResult {
  discountPaisa: number;
  netPaisa: number;
  applied: AppliedScholarship[];
}

/**
 * @param totalPaisa        the fixed plan total, in paisa
 * @param components        optional component breakdown (name + PKR amount)
 * @param scholarships      active scholarships to apply (already filtered)
 */
export function computeDiscount(
  totalPaisa: number,
  components: FeeComponentInput[] | null | undefined,
  scholarships: ScholarshipInput[],
): DiscountResult {
  let discount = 0;
  const applied: AppliedScholarship[] = [];

  // Component amounts indexed by BOTH code and lower-cased name so a
  // component-scoped scholarship matches new (code) and legacy (name)
  // snapshots.
  const componentPaisa = new Map<string, number>();
  if (Array.isArray(components)) {
    for (const c of components) {
      const paisa = amountToPaisa(c.amount);
      if (c.code) componentPaisa.set(c.code.trim().toLowerCase(), paisa);
      componentPaisa.set(c.name.trim().toLowerCase(), paisa);
    }
  }

  for (const s of scholarships) {
    let cut = 0;
    if (s.scope === 'ALL_COMPONENTS') {
      if (s.type === 'PERCENTAGE') {
        cut = Math.round((totalPaisa * Number(s.value)) / 100);
      } else {
        cut = amountToPaisa(s.value);
      }
    } else {
      // COMPONENT scope — apply to the matching component only.
      const key = (s.componentCode ?? '').trim().toLowerCase();
      const compAmount = componentPaisa.get(key);
      if (compAmount === undefined) {
        continue; // component not present on this plan → no effect
      }
      if (s.type === 'PERCENTAGE') {
        cut = Math.round((compAmount * Number(s.value)) / 100);
      } else {
        cut = Math.min(amountToPaisa(s.value), compAmount);
      }
    }

    if (cut <= 0) continue;
    // Never discount below zero overall.
    cut = Math.min(cut, totalPaisa - discount);
    if (cut <= 0) continue;

    discount += cut;
    applied.push({
      scholarshipId: s.id,
      title: s.title,
      type: s.type,
      scope: s.scope,
      componentCode: s.componentCode ?? null,
      discountAmount: (cut / 100).toFixed(2),
    });
  }

  return {
    discountPaisa: discount,
    netPaisa: Math.max(0, totalPaisa - discount),
    applied,
  };
}
