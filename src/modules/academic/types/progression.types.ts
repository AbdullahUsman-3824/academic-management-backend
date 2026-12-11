export type ProgressionOutcome =
  | 'PROMOTE'
  | 'REPEAT'
  | 'GRADUATE'
  | 'INELIGIBLE';

export interface ProgressionStudentPreview {
  studentId: string;
  regNumber: string;
  fullName: string;
  currentSectionId: string | null;
  currentSectionName: string | null;
  /** Planned default section for the new record (admin can override). */
  targetSectionId: string | null;
  outcome: ProgressionOutcome;
  /** Finalized FAIL courses that will be re-enrolled as reappears. */
  failedCourses: Array<{ courseId: string; code: string; name: string }>;
  /** Non-dropped enrollments whose result has not been finalized yet. */
  pendingResults: number;
  /** Why the student cannot be processed (only for INELIGIBLE). */
  reason?: string;
}

export interface ProgressionTransitionPreview {
  fromSemester: number;
  fromSemesterId: string | null;
  fromSemesterName: string | null;
  toSemester: number;
  toSemesterId: string | null;
  toSemesterName: string | null;
  /** from === to (final semester, stays same). */
  isFinal: boolean;
  /** Target semester is not seeded in the database. */
  missingTargetSemester: boolean;
  count: number;
  students: ProgressionStudentPreview[];
}

export interface ProgressionSectionOption {
  id: string;
  name: string;
}

export interface ProgressionBatchPreview {
  batchId: string;
  batchName: string;
  totalStudents: number;
  /** Active sections of this batch that may receive the new records. */
  sections: ProgressionSectionOption[];
  transitions: ProgressionTransitionPreview[];
}

export interface ProgressionPreviewResponse {
  academicSessionId: string;
  academicSessionName: string;
  totalStudents: number;
  totalBatches: number;
  /** Students who fulfill completion requirements and will pass out. */
  graduateCount: number;
  /** Final-semester students with unfinalized results — cannot graduate yet. */
  ineligibleCount: number;
  /** Students who will repeat their semester (failed final semester). */
  repeatCount: number;
  batches: ProgressionBatchPreview[];
}

export interface ProgressionIneligibleStudent {
  studentId: string;
  regNumber: string;
  fullName: string;
  reason: string;
}

export interface ImplementProgressionResponse {
  message: string;
  academicSessionId: string;
  createdCount: number;
  skippedCount: number;
  graduatedCount: number;
  repeatedCount: number;
  ineligibleCount: number;
  ineligible: ProgressionIneligibleStudent[];
  enrollmentsCreated: number;
  retakeEnrollmentsCreated: number;
  /** Batches that had no active students left after this run. */
  batchCompleted: Array<{ id: string; name: string }>;
  /** Non-fatal issues (e.g. a failed course with no offering in the target session). */
  warnings: string[];
}
