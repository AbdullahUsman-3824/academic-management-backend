import { FeeComponentType } from '../../../generated/prisma/enums';
import { amountToPaisa } from './money.util';

/**
 * Degree-wide batch fee structure helpers.
 *
 * A structure is a flat list of components. RECURRING components apply every
 * semester; ONE_TIME components are added on the batch's first semester only.
 * Each component has a stable `code` (used by component-scoped scholarships and
 * as the unique key within the plan).
 */
export interface FeeComponent {
  code: string;
  name: string;
  type: FeeComponentType;
  amount: number;
}

export interface ComponentRow {
  code: string;
  name: string;
  type: FeeComponentType;
  amount: number | string | { toString(): string };
  displayOrder?: number;
}

/** Coerce a request payload into well-formed components. */
export function normalizeComponents(value: unknown): FeeComponent[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw) => {
      const c = raw as Partial<FeeComponent>;
      return {
        code: String(c?.code ?? '').trim(),
        name: String(c?.name ?? '').trim(),
        type:
          c?.type === FeeComponentType.ONE_TIME
            ? FeeComponentType.ONE_TIME
            : FeeComponentType.RECURRING,
        amount: Number(c?.amount ?? 0),
      };
    })
    .filter((c) => c.name.length > 0);
}

/** Plan component rows (from the DB) as plain components. */
export function resolveComponents(rows: ComponentRow[]): FeeComponent[] {
  return [...rows]
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
    .map((r) => ({
      code: r.code,
      name: r.name,
      type: r.type,
      amount: Number(r.amount.toString()),
    }));
}

export function recurringPaisa(components: FeeComponent[]): number {
  return components
    .filter((c) => c.type === FeeComponentType.RECURRING)
    .reduce((sum, c) => sum + amountToPaisa(c.amount), 0);
}

export function oneTimePaisa(components: FeeComponent[]): number {
  return components
    .filter((c) => c.type === FeeComponentType.ONE_TIME)
    .reduce((sum, c) => sum + amountToPaisa(c.amount), 0);
}

/** Components that apply on a given semester number (one-time only on sem 1). */
export function componentsForSemester(
  components: FeeComponent[],
  semesterNumber: number,
): FeeComponent[] {
  return components.filter(
    (c) =>
      c.type === FeeComponentType.RECURRING ||
      (c.type === FeeComponentType.ONE_TIME && semesterNumber === 1),
  );
}

export function componentsTotalPaisa(components: FeeComponent[]): number {
  return components.reduce((sum, c) => sum + amountToPaisa(c.amount), 0);
}

/** The immutable per-record breakdown saved on assignment. */
export function snapshotComponents(
  components: FeeComponent[],
): Array<{ code: string; name: string; type: FeeComponentType; amount: number }> {
  return components.map((c) => ({
    code: c.code,
    name: c.name,
    type: c.type,
    amount: c.amount,
  }));
}

/** The challan's description rows: one line per component. */
export function challanRows(
  components: FeeComponent[],
): Array<{ name: string; amount: number }> {
  return components.map((c) => ({ name: c.name, amount: c.amount }));
}
