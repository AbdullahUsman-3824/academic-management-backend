import { StudentStatus } from '../enums/student-status.enum';
import type {
  CourseEnrollmentStatus,
  ResultStatus,
  StudentAcademicRecordStatus,
} from '../../../../generated/prisma/enums';

export interface StudentBatchSummary {
  id: string;
  name: string;
}

export interface StudentListItem {
  id: string;
  stdRegNumber: string;

  fullName: string;
  email?: string | null;
  phone?: string | null;

  batchName: string | null;
  currentSemester: number | null;
  currentSection: string | null;

  status: StudentStatus;
  admissionDate: Date | null;
}

export interface StudentDetail extends StudentListItem {
  // Personal information
  gender?: string | null;
  dateOfBirth?: Date | string | null;
  cnic?: string | null;
  profileImageUrl?: string | null;

  // Contact information
  address?: string | null;
  city?: string | null;

  // Guardian information
  guardianName?: string | null;
  guardianRelation?: string | null;
  guardianPhone?: string | null;
  guardianCnic?: string | null;

  // Account information
  userId: string;
  username: string;
  accountStatus?: string | null;
  lastLoginAt?: Date | string | null;

  // Current academic placement
  currentAcademicSession?: string | null;

  // Audit information
  createdAt: Date | string;
  updatedAt: Date | string | null;
}

export interface PaginatedStudents {
  data: StudentListItem[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface BulkEnrollResult {
  totalRows: number;
  successCount: number;
  failedCount: number;
  errors: Array<{
    row: number;
    stdRegNumber: string | null;
    errors: string[];
  }>;
}

export interface StudentCourseOption {
  id: string;
  code: string;
  name: string;
}

export interface StudentCourseDetails extends StudentCourseOption {
  creditHours: number;
  facultyName: string | null;
}

export interface StudentResultCourse {
  enrollmentId: string;
  courseCode: string;
  courseName: string;
  creditHours: number;
  result: 'PASS' | 'FAIL';
  finalizedAt: Date | null;
}

export interface StudentSemesterResult {
  semesterNumber: number;
  sessionName: string;
  finalizedAt: Date | null;
  courses: StudentResultCourse[];
  summary: {
    totalCourses: number;
    passed: number;
    failed: number;
    creditHours: number;
  };
}

// ── Admin academic history (all semesters, not just the current record) ─────

export interface AcademicHistoryCourse {
  enrollmentId: string;
  courseCode: string;
  courseName: string;
  attemptNumber: number;
  enrollmentStatus: CourseEnrollmentStatus;
  result: 'PASS' | 'FAIL' | null;
  resultStatus: ResultStatus | null;
}

export interface AcademicHistorySemester {
  academicRecordId: string;
  academicSession: string;
  semesterNumber: number;
  section: string;
  recordStatus: StudentAcademicRecordStatus;
  courses: AcademicHistoryCourse[];
  summary: {
    totalCourses: number;
    completed: number;
    failed: number;
    reappeared: number;
    dropped: number;
    inProgress: number;
  };
}

export interface StudentAcademicHistory {
  student: {
    id: string;
    stdRegNumber: string;
    fullName: string;
    batchName: string | null;
  };
  /** Reverse chronological: latest session first, then highest semester. */
  semesters: AcademicHistorySemester[];
}
