import {
  AcademicSessionStatus,
  AcademicYearStatus,
} from '../../../generated/prisma/client';

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function deriveYearStatus(
  endDate: string | null,
  explicitStatus: string | null,
): AcademicYearStatus {
  if (explicitStatus) {
    return explicitStatus as AcademicYearStatus;
  }
  if (endDate && endDate < todayIso()) {
    return AcademicYearStatus.COMPLETED;
  }
  return AcademicYearStatus.INACTIVE;
}

export function deriveSessionStatus(
  startDate: string | null,
  endDate: string | null,
  explicitStatus: string | null,
): AcademicSessionStatus {
  if (explicitStatus) {
    return explicitStatus as AcademicSessionStatus;
  }
  if (endDate && endDate < todayIso()) {
    return AcademicSessionStatus.COMPLETED;
  }
  if (startDate && startDate > todayIso()) {
    return AcademicSessionStatus.UPCOMING;
  }
  return AcademicSessionStatus.INACTIVE;
}

export function toDate(value: string | null): Date | null {
  if (!value) return null;
  return new Date(`${value}T00:00:00.000Z`);
}

export function normalizeEmail(value: string | null): string | null {
  if (!value) return null;
  return value.trim().toLowerCase();
}

export function isEmail(value: string | null): boolean {
  return !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function upperOrNull(value: string | null): string | null {
  return value ? value.toUpperCase() : null;
}

export function lowerOrNull(value: string | null): string | null {
  return value ? value.toLowerCase() : null;
}
