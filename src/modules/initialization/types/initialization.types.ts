import type { EntityKey, InitializationStepKey } from '../constants/entity-definitions';

export type CellValue = string | null;

export interface DatasetStore {
  headers: string[];
  rows: Record<string, CellValue>[];
  mapping: Record<string, string>;
  /** Legacy: manual rows from earlier runs. No longer created or imported. */
  manualRows?: Record<string, CellValue>[];
  fileName?: string;
  uploadedAt?: string;
}

/** Hidden keys on stored rows that say where a row came from. */
export const ROW_SHEET_KEY = '__sheet';
export const ROW_NUMBER_KEY = '__row';

export type DatasetMap = Partial<Record<EntityKey, DatasetStore>>;

export interface AcademicSessionEntry {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
}

export interface AcademicYearEntry {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
  batch: {
    currentSemester: number;
    status: string;
  };
  sessions: AcademicSessionEntry[];
}

export interface NormalizedRow {
  id: string;
  label: string;
  values: Record<string, CellValue>;
}

export interface RowValidation {
  id: string;
  label: string;
  values: Record<string, CellValue>;
  errors: string[];
  warnings: string[];
  valid: boolean;
}

export interface EntityValidation {
  entity: EntityKey;
  label: string;
  total: number;
  valid: number;
  invalid: number;
  warningMessages: number;
  datasetErrors: string[];
  datasetWarnings: string[];
  rows: RowValidation[];
}

export interface AcademicSessionValidation {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
  errors: string[];
  warnings: string[];
}

export interface AcademicYearValidation {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
  batch: {
    currentSemester: number;
    status: string;
  };
  sessions: AcademicSessionValidation[];
  errors: string[];
  warnings: string[];
  valid: boolean;
}

export interface AcademicValidation {
  label: string;
  total: number;
  valid: number;
  invalid: number;
  warningMessages: number;
  entries: AcademicYearValidation[];
}

export interface ValidationSummary {
  generatedAt: string;
  academic: AcademicValidation;
  entities: Record<EntityKey, EntityValidation>;
  totals: {
    total: number;
    valid: number;
    invalid: number;
    warnings: number;
  };
  canCommit: boolean;
  blockingReasons: string[];
  notices: string[];
}

export interface ImportRowError {
  label: string;
  message: string;
}

export interface EntityImportResult {
  entity: string;
  label: string;
  total: number;
  created: number;
  skipped: number;
  failed: number;
  errors: ImportRowError[];
}

export interface ImportReport {
  startedAt: string;
  completedAt: string;
  success: boolean;
  academic: EntityImportResult;
  entities: Record<EntityKey, EntityImportResult>;
}

export interface StepStatus {
  key: InitializationStepKey;
  label: string;
  required: boolean;
  skipped: boolean;
  complete: boolean;
  entities: Array<{
    entity: EntityKey;
    label: string;
    rows: number;
  }>;
}

export interface InitializationStatusResponse {
  run: {
    id: string;
    status: string;
    activeStep: InitializationStepKey;
    startedAt: string;
    validatedAt: string | null;
    completedAt: string | null;
    lastError: string | null;
    skipped: string[];
    progress: Record<string, { processed: number; total: number }> | null;
  } | null;
  completed: boolean;
  academic: AcademicYearEntry[];
  steps: StepStatus[];
  validation: ValidationSummary | null;
  importResult: ImportReport | null;
  existingData: Record<string, number>;
  canStart: boolean;
  canCommit: boolean;
}

export interface EntityPreviewResponse {
  entity: EntityKey;
  label: string;
  headerLabels: Record<string, string>;
  headers: string[];
  unmappedHeaders: string[];
  fileRowCount: number;
  rowCount: number;
  datasetErrors: string[];
  datasetWarnings: string[];
  rows: RowValidation[];
}
