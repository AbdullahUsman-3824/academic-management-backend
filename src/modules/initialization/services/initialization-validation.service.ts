import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  ACADEMIC_BATCH_STATUSES,
  ACADEMIC_DEFAULT_SECTION,
  ACADEMIC_SESSION_STATUSES,
  ACADEMIC_YEAR_STATUSES,
  ENTITY_DEFINITIONS,
  ENTITY_ORDER,
  type EntityKey,
} from '../constants/entity-definitions';
import type {
  AcademicSessionValidation,
  AcademicValidation,
  AcademicYearEntry,
  AcademicYearValidation,
  CellValue,
  DatasetMap,
  EntityValidation,
  NormalizedRow,
  RowValidation,
  ValidationSummary,
} from '../types/initialization.types';
import {
  buildMappedRows,
  coerceRow,
  datasetDiagnostics,
} from './initialization-file.service';
import { isEmail } from './initialization-rules';
import { ROLES } from '../../../common/constants/roles';
import { SETTING_KEYS } from '../../system-settings/settings.registry';
import { SystemSettingsService } from '../../system-settings/system-settings.service';

interface PreparedRow {
  row: NormalizedRow;
  values: Record<string, CellValue>;
  errors: string[];
  warnings: string[];
}

interface YearRef {
  name: string;
  startDate: string | null;
  endDate: string | null;
  status: string;
}

interface SessionRef {
  id?: string;
  name: string;
  academicYearName: string;
  startDate: string | null;
  endDate: string | null;
  status: string;
}

interface BatchRef {
  name: string;
  entryYearName: string;
  status: string;
}

interface StudentRef {
  id?: string;
  regNumber: string;
  batchName: string;
  cnic: string | null;
}

interface FacultyRef {
  id?: string;
  cnic: string | null;
}

interface UserRef {
  id: string;
  username: string;
  studentId: string | null;
  facultyId: string | null;
}

interface Context {
  yearByName: Map<string, YearRef>;
  sessionByKey: Map<string, SessionRef>;
  sessionByName: Map<string, SessionRef[]>;
  batchByName: Map<string, BatchRef>;
  sectionKeys: Set<string>;
  studentByReg: Map<string, StudentRef>;
  studentByCnic: Map<string, StudentRef>;
  facultyByCnic: Map<string, FacultyRef>;
  userByUsername: Map<string, UserRef>;
  courseCodes: Map<string, string>;
  semesterNumbers: Set<number>;
  activeSession: { name: string; yearName: string } | null;
  activeYear: string | null;
}

interface ImportedMaps {
  sessions: Map<string, SessionRef>;
  batches: Map<string, BatchRef>;
  sectionKeys: Set<string>;
  students: Map<string, StudentRef>;
}

const key = (value: string) => value.trim().toLowerCase();
const regKey = (value: string) => value.trim().toUpperCase();
const sectionKey = (batch: string, section: string) =>
  `${key(batch)}|${key(section)}`;
const sessionKey = (name: string, year: string) =>
  `${key(year)}|${key(name)}`;

@Injectable()
export class InitializationValidationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SystemSettingsService,
  ) {}

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async validate(
    datasets: DatasetMap,
    academicEntries: AcademicYearEntry[],
  ): Promise<ValidationSummary> {
    const prepared = this.prepare(datasets);
    const context = await this.loadContext(prepared);
    const academicState = this.validateAcademic(academicEntries, context);
    const imported = academicState.imported;
    const validationByEntity = {} as Record<EntityKey, EntityValidation>;

    for (const entity of ENTITY_ORDER) {
      validationByEntity[entity] = {
        entity,
        label: ENTITY_DEFINITIONS[entity].label,
        total: 0,
        valid: 0,
        invalid: 0,
        warningMessages: 0,
        datasetErrors: [],
        datasetWarnings: [],
        rows: [],
      };
    }

    for (const entity of ENTITY_ORDER) {
      const diagnostics = datasetDiagnostics(
        ENTITY_DEFINITIONS[entity],
        datasets[entity],
      );
      validationByEntity[entity].datasetErrors.push(
        ...diagnostics.datasetErrors,
      );
      validationByEntity[entity].datasetWarnings.push(
        ...diagnostics.datasetWarnings,
      );
    }

    this.validateFaculty(
      prepared.faculty,
      context,
      validationByEntity.faculty,
    );
    this.validateStudents(
      prepared.students,
      context,
      imported,
      validationByEntity.students,
    );
    this.validateCourses(
      prepared.courses,
      context,
      validationByEntity.courses,
    );

    this.checkUsernamesAcrossDatasets(
      prepared.faculty,
      prepared.students,
      validationByEntity,
    );
    await this.checkAccountConfiguration(prepared, validationByEntity);

    for (const entity of ENTITY_ORDER) {
      const entry = validationByEntity[entity];
      entry.total = entry.rows.length;
      entry.valid = entry.rows.filter((row) => row.valid).length;
      entry.invalid = entry.total - entry.valid;
      entry.warningMessages = entry.rows.reduce(
        (sum, row) => sum + row.warnings.length,
        0,
      );
    }

    const blockingReasons: string[] = [];
    const notices: string[] = [];
    const required: EntityKey[] = ['faculty', 'students'];

    if (academicState.entries.length === 0) {
      blockingReasons.push(
        'Academic Structure: add at least one academic year.',
      );
    }
    if (academicState.invalid > 0) {
      blockingReasons.push(
        `Academic Structure: ${academicState.invalid} academic year(s) have errors.`,
      );
    }

    for (const entity of ENTITY_ORDER) {
      const entry = validationByEntity[entity];
      if (entry.datasetErrors.length > 0) {
        entry.datasetErrors.forEach((message) =>
          blockingReasons.push(
            `${ENTITY_DEFINITIONS[entity].label}: ${message}`,
          ),
        );
      }
      if (entry.invalid > 0) {
        blockingReasons.push(
          `${ENTITY_DEFINITIONS[entity].label}: ${entry.invalid} row(s) have errors.`,
        );
      }
    }

    for (const entity of required) {
      if (validationByEntity[entity].total === 0) {
        blockingReasons.push(
          `${ENTITY_DEFINITIONS[entity].label}: upload at least one record.`,
        );
      }
    }

    if (validationByEntity.courses.total === 0) {
      notices.push(
        'No courses were uploaded. The catalog can be populated later from Course Management.',
      );
    }
    const hasActiveSession =
      Boolean(context.activeSession) ||
      this.hasExplicitActiveSession(academicEntries);
    const enrollingStudents = prepared.students.filter((row) => {
      const batch = row.values.batch
        ? this.resolveBatch(row.values.batch, context, imported)
        : undefined;
      return batch?.status === 'ACTIVE';
    }).length;
    if (enrollingStudents > 0 && !hasActiveSession) {
      blockingReasons.push(
        `Students: ${enrollingStudents} student(s) belong to active batches, but no academic session is marked ACTIVE. Mark the current session ACTIVE in the Academic Structure step so they can be enrolled.`,
      );
    } else if (!hasActiveSession) {
      notices.push(
        'No academic session is marked ACTIVE. After initialization, activate the current session from Academic → Sessions.',
      );
    }
    const unenrolled = prepared.students.length - enrollingStudents;
    if (prepared.students.length > 0 && unenrolled > 0) {
      notices.push(
        `${unenrolled} student(s) belong to batches that are not ACTIVE. Their profiles are created without a current-session enrollment; students in COMPLETED batches are marked graduated.`,
      );
    }

    const totals = ENTITY_ORDER.reduce(
      (accumulator, entity) => {
        const entry = validationByEntity[entity];
        accumulator.total += entry.total;
        accumulator.valid += entry.valid;
        accumulator.invalid += entry.invalid;
        accumulator.warnings += entry.warningMessages;
        return accumulator;
      },
      {
        total: academicState.total,
        valid: academicState.valid,
        invalid: academicState.invalid,
        warnings: academicState.warningMessages,
      },
    );

    return {
      generatedAt: new Date().toISOString(),
      academic: academicState.validation,
      entities: validationByEntity,
      totals,
      canCommit: blockingReasons.length === 0,
      blockingReasons,
      notices,
    };
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private prepare(datasets: DatasetMap) {
    const prepared = {} as Record<EntityKey, PreparedRow[]>;
    for (const entity of ENTITY_ORDER) {
      const definition = ENTITY_DEFINITIONS[entity];
      prepared[entity] = buildMappedRows(definition, datasets[entity]).map(
        (row) => {
          const coerced = coerceRow(definition, row.values);
          return {
            row,
            values: coerced.values,
            errors: [...coerced.errors],
            warnings: [],
          };
        },
      );
    }
    return prepared;
  }

  private async loadContext(
    prepared: Record<EntityKey, PreparedRow[]>,
  ): Promise<Context> {
    const candidateUsernames = new Set<string>();
    for (const row of prepared.students) {
      const reg = row.values.regNumber;
      if (reg) candidateUsernames.add(reg.trim().toLowerCase());
    }

    const [years, sessions, batches, sections, students, faculties, courses, semesters, users] =
      await Promise.all([
        this.prisma.academicYear.findMany({
          select: {
            id: true,
            name: true,
            startDate: true,
            endDate: true,
            status: true,
          },
        }),
        this.prisma.academicSession.findMany({
          select: {
            id: true,
            name: true,
            startDate: true,
            endDate: true,
            status: true,
            academicYear: { select: { name: true } },
          },
        }),
        this.prisma.batch.findMany({
          select: {
            id: true,
            name: true,
            status: true,
            entryYear: { select: { name: true } },
          },
        }),
        this.prisma.section.findMany({
          select: {
            id: true,
            name: true,
            batch: { select: { name: true } },
          },
        }),
        this.prisma.student.findMany({
          select: {
            id: true,
            stdRegNumber: true,
            cnic: true,
            batch: { select: { name: true } },
          },
        }),
        this.prisma.faculty.findMany({
          select: { id: true, cnic: true },
        }),
        this.prisma.course.findMany({ select: { code: true } }),
        this.prisma.semester.findMany({ select: { number: true } }),
        candidateUsernames.size > 0
          ? this.prisma.user.findMany({
              where: { username: { in: [...candidateUsernames] } },
              select: {
                id: true,
                username: true,
                student: { select: { id: true } },
                faculty: { select: { id: true } },
              },
            })
          : Promise.resolve([]),
      ]);

    const yearByName = new Map<string, YearRef>();
    for (const year of years) {
      yearByName.set(key(year.name), {
        name: year.name,
        startDate: year.startDate.toISOString().slice(0, 10),
        endDate: year.endDate.toISOString().slice(0, 10),
        status: year.status,
      });
    }

    const sessionByKey = new Map<string, SessionRef>();
    const sessionByName = new Map<string, SessionRef[]>();
    for (const session of sessions) {
      const ref: SessionRef = {
        id: session.id,
        name: session.name,
        academicYearName: session.academicYear.name,
        startDate: session.startDate.toISOString().slice(0, 10),
        endDate: session.endDate.toISOString().slice(0, 10),
        status: session.status,
      };
      sessionByKey.set(sessionKey(session.name, session.academicYear.name), ref);
      const list = sessionByName.get(key(session.name)) ?? [];
      list.push(ref);
      sessionByName.set(key(session.name), list);
    }

    const batchByName = new Map<string, BatchRef>();
    for (const batch of batches) {
      batchByName.set(key(batch.name), {
        name: batch.name,
        entryYearName: batch.entryYear.name,
        status: batch.status,
      });
    }

    const sectionKeys = new Set<string>();
    for (const section of sections) {
      sectionKeys.add(sectionKey(section.batch.name, section.name));
    }

    const studentByReg = new Map<string, StudentRef>();
    const studentByCnic = new Map<string, StudentRef>();
    for (const student of students) {
      const ref: StudentRef = {
        id: student.id,
        regNumber: student.stdRegNumber,
        batchName: student.batch.name,
        cnic: student.cnic,
      };
      studentByReg.set(regKey(student.stdRegNumber), ref);
      if (student.cnic) studentByCnic.set(student.cnic, ref);
    }

    const facultyByCnic = new Map<string, FacultyRef>();
    for (const faculty of faculties) {
      const ref: FacultyRef = {
        id: faculty.id,
        cnic: faculty.cnic,
      };
      if (faculty.cnic) facultyByCnic.set(faculty.cnic, ref);
    }

    const userByUsername = new Map<string, UserRef>();
    for (const user of users) {
      userByUsername.set(key(user.username), {
        id: user.id,
        username: user.username,
        studentId: user.student?.id ?? null,
        facultyId: user.faculty?.id ?? null,
      });
    }

    const courseCodes = new Map<string, string>();
    for (const course of courses) {
      courseCodes.set(key(course.code), course.code);
    }

    const activeYear = years.find((year) => year.status === 'ACTIVE') ?? null;
    const activeSession =
      sessions.find((session) => session.status === 'ACTIVE') ?? null;

    return {
      yearByName,
      sessionByKey,
      sessionByName,
      batchByName,
      sectionKeys,
      studentByReg,
      studentByCnic,
      facultyByCnic,
      userByUsername,
      courseCodes,
      semesterNumbers: new Set(semesters.map((semester) => semester.number)),
      activeSession: activeSession
        ? {
            name: activeSession.name,
            yearName: activeSession.academicYear.name,
          }
        : null,
      activeYear: activeYear?.name ?? null,
    };
  }

  private validateAcademic(
    entries: AcademicYearEntry[],
    context: Context,
  ): {
    validation: AcademicValidation;
    entries: AcademicYearValidation[];
    imported: ImportedMaps;
    total: number;
    valid: number;
    invalid: number;
    warningMessages: number;
  } {
    const rows: AcademicYearValidation[] = [];
    const imported: ImportedMaps = {
      sessions: new Map(),
      batches: new Map(),
      sectionKeys: new Set(),
      students: new Map(),
    };
    const seenYears = new Set<string>();
    const activeSessions: Array<{
      row: AcademicYearValidation;
      session: AcademicSessionValidation;
    }> = [];

    for (const entry of entries) {
      const row: AcademicYearValidation = {
        id: entry.id,
        name: entry.name,
        startDate: entry.startDate,
        endDate: entry.endDate,
        status: entry.status,
        batch: {
          currentSemester: entry.batch?.currentSemester ?? 1,
          status: entry.batch?.status ?? 'ACTIVE',
        },
        sessions: entry.sessions.map((session) => ({
          id: session.id,
          name: session.name,
          startDate: session.startDate,
          endDate: session.endDate,
          status: session.status,
          errors: [],
          warnings: [],
        })),
        errors: [],
        warnings: [],
        valid: true,
      };

      const nameKey = key(entry.name ?? '');
      if (!entry.name?.trim()) {
        row.errors.push('Academic year name is required.');
      } else {
        if (seenYears.has(nameKey)) {
          row.errors.push(
            `Duplicate academic year "${entry.name}" in the staged data.`,
          );
        }
        seenYears.add(nameKey);
        if (context.yearByName.has(nameKey)) {
          row.warnings.push(
            `Academic year "${entry.name}" already exists and will be skipped.`,
          );
        }
      }

      if (!entry.startDate || !entry.endDate) {
        row.errors.push('Academic year start and end dates are required.');
      } else if (entry.endDate <= entry.startDate) {
        row.errors.push('Academic year end date must be after the start date.');
      }

      if (!(ACADEMIC_YEAR_STATUSES as readonly string[]).includes(entry.status)) {
        row.errors.push(
          `Academic year status must be one of: ${ACADEMIC_YEAR_STATUSES.join(', ')}.`,
        );
      }

      const sessionNames = new Set<string>();
      row.sessions.forEach((session, index) => {
        const sessionNameKey = key(session.name ?? '');
        if (!session.name?.trim()) {
          session.errors.push('Session name is required.');
        } else {
          if (sessionNames.has(sessionNameKey)) {
            session.errors.push(
              `Duplicate session "${session.name}" in this academic year.`,
            );
          }
          sessionNames.add(sessionNameKey);
          if (
            entry.name &&
            context.sessionByKey.has(
              sessionKey(session.name, entry.name),
            )
          ) {
            session.warnings.push(
              `Session "${session.name}" already exists in "${entry.name}" and will be skipped.`,
            );
          }
        }

        if (!session.startDate || !session.endDate) {
          session.errors.push('Session start and end dates are required.');
        } else {
          if (session.endDate <= session.startDate) {
            session.errors.push(
              'Session end date must be after its start date.',
            );
          }
          if (
            entry.startDate &&
            entry.endDate &&
            (session.startDate < entry.startDate ||
              session.endDate > entry.endDate)
          ) {
            session.errors.push(
              `Session dates must fall within "${entry.name}" (${entry.startDate} to ${entry.endDate}).`,
            );
          }
        }

        if (
          !(ACADEMIC_SESSION_STATUSES as readonly string[]).includes(
            session.status,
          )
        ) {
          session.errors.push(
            `Session status must be one of: ${ACADEMIC_SESSION_STATUSES.join(', ')}.`,
          );
        }

        for (let previous = 0; previous < index; previous += 1) {
          const other = row.sessions[previous];
          if (
            session.startDate &&
            session.endDate &&
            other.startDate &&
            other.endDate &&
            session.startDate < other.endDate &&
            other.startDate < session.endDate
          ) {
            session.errors.push(
              `Session "${session.name}" overlaps with "${other.name}".`,
            );
            break;
          }
        }

        if (session.status === 'ACTIVE') {
          activeSessions.push({ row, session });
        }

        if (session.name) {
          imported.sessions.set(sessionKey(session.name, entry.name), {
            name: session.name,
            academicYearName: entry.name,
            startDate: session.startDate || null,
            endDate: session.endDate || null,
            status: session.status,
          });
        }
      });

      const semesterNumber = Number(row.batch.currentSemester);
      if (!Number.isInteger(semesterNumber) || semesterNumber < 1) {
        row.errors.push('Batch current semester must be a whole number.');
      } else if (!context.semesterNumbers.has(semesterNumber)) {
        row.errors.push(
          `Semester ${semesterNumber} is not configured in the system.`,
        );
      }
      if (
        !(ACADEMIC_BATCH_STATUSES as readonly string[]).includes(
          row.batch.status,
        )
      ) {
        row.errors.push(
          `Batch status must be one of: ${ACADEMIC_BATCH_STATUSES.join(', ')}.`,
        );
      }

      if (entry.name) {
        imported.batches.set(nameKey, {
          name: entry.name,
          entryYearName: entry.name,
          status: context.batchByName.get(nameKey)?.status ?? row.batch.status,
        });
        if (context.batchByName.has(nameKey)) {
          row.warnings.push(
            `Batch "${entry.name}" already exists and will be skipped; its current semester and status are left unchanged.`,
          );
        } else {
          imported.sectionKeys.add(
            sectionKey(entry.name, ACADEMIC_DEFAULT_SECTION),
          );
        }
      }

      row.valid =
        row.errors.length === 0 &&
        row.sessions.every((session) => session.errors.length === 0);
      rows.push(row);
    }

    const activeYears = rows.filter((row) => row.status === 'ACTIVE');
    if (activeYears.length > 1) {
      activeYears.forEach((row) =>
        row.errors.push(
          'More than one academic year is marked ACTIVE in the staged data.',
        ),
      );
    } else if (
      activeYears.length === 1 &&
      context.activeYear &&
      key(context.activeYear) !== key(activeYears[0].name)
    ) {
      activeYears[0].warnings.push(
        `Academic year "${context.activeYear}" is already ACTIVE; verify year statuses after initialization.`,
      );
    }

    if (activeSessions.length > 1) {
      activeSessions.forEach(({ row, session }) => {
        session.errors.push(
          'More than one academic session is marked ACTIVE in the staged data. Only one session can be active.',
        );
        row.valid = false;
      });
    } else if (activeSessions.length === 1 && context.activeSession) {
      const { row, session } = activeSessions[0];
      const sameExisting =
        key(session.name) === key(context.activeSession.name) &&
        key(row.name) === key(context.activeSession.yearName);
      if (!sameExisting) {
        session.errors.push(
          `Another academic session is already ACTIVE ("${context.activeSession.name}"). Only one session can be active.`,
        );
        row.valid = false;
      }
    }

    rows.forEach((row) => {
      if (row.errors.length > 0) row.valid = false;
    });

    const valid = rows.filter((row) => row.valid).length;
    const warningMessages = rows.reduce(
      (sum, row) =>
        sum +
        row.warnings.length +
        row.sessions.reduce(
          (sessionSum, session) => sessionSum + session.warnings.length,
          0,
        ),
      0,
    );

    return {
      validation: {
        label: 'Academic Structure',
        total: rows.length,
        valid,
        invalid: rows.length - valid,
        warningMessages,
        entries: rows,
      },
      entries: rows,
      imported,
      total: rows.length,
      valid,
      invalid: rows.length - valid,
      warningMessages,
    };
  }

  private resolveBatch(
    name: string,
    context: Context,
    imported: ImportedMaps,
  ): BatchRef | undefined {
    return (
      imported.batches.get(key(name)) ?? context.batchByName.get(key(name))
    );
  }

  private rowValidation(prepared: PreparedRow): RowValidation {
    return {
      id: prepared.row.id,
      label: prepared.row.label,
      values: prepared.values,
      errors: prepared.errors,
      warnings: prepared.warnings,
      valid: prepared.errors.length === 0,
    };
  }

  private finish(
    entry: EntityValidation,
    prepared: PreparedRow[],
  ): void {
    entry.rows = prepared.map((row) => this.rowValidation(row));
  }

  private validateFaculty(
    rows: PreparedRow[],
    context: Context,
    entry: EntityValidation,
  ): void {
    const seenCnic = new Set<string>();

    for (const row of rows) {
      const cnic = row.values.cnic;
      const email = row.values.email;

      if (cnic) {
        if (seenCnic.has(cnic)) {
          row.errors.push(`Duplicate CNIC "${cnic}" in this upload.`);
        }
        seenCnic.add(cnic);
        const existing = context.facultyByCnic.get(cnic);
        if (existing) {
          row.errors.push(
            `CNIC "${cnic}" is already registered to another faculty member.`,
          );
        }
      }

      if (email && !isEmail(email)) {
        row.errors.push('Email address is not valid.');
      }
    }
    this.finish(entry, rows);
  }

  private validateStudents(
    rows: PreparedRow[],
    context: Context,
    imported: ImportedMaps,
    entry: EntityValidation,
  ): void {
    const seenRegs = new Set<string>();
    const seenCnic = new Set<string>();

    for (const row of rows) {
      const regNumber = row.values.regNumber;
      const cnic = row.values.cnic;
      const batchName = row.values.batch;
      const email = row.values.email;

      if (regNumber) {
        const reg = regKey(regNumber);
        if (seenRegs.has(reg)) {
          row.errors.push(
            `Duplicate registration number "${regNumber}" in this upload.`,
          );
        }
        seenRegs.add(reg);

        const existing = context.studentByReg.get(reg);
        if (existing) {
          row.warnings.push(
            `Student "${regNumber}" already exists and will be skipped.`,
          );
        }
        const user = context.userByUsername.get(reg.toLowerCase());
        if (user && user.studentId !== existing?.id) {
          row.errors.push(
            `Username "${regNumber.toLowerCase()}" is already in use by another account.`,
          );
        }
      }

      if (cnic) {
        if (seenCnic.has(cnic)) {
          row.errors.push(`Duplicate CNIC "${cnic}" in this upload.`);
        }
        seenCnic.add(cnic);
        const existing = context.studentByCnic.get(cnic);
        if (existing && regKey(existing.regNumber) !== regKey(regNumber ?? '')) {
          row.errors.push(
            `CNIC "${cnic}" is already registered to student ${existing.regNumber}.`,
          );
        }
      }

      if (batchName && !this.resolveBatch(batchName, context, imported)) {
        row.errors.push(
          `Batch "${batchName}" was not found in the academic structure or existing data.`,
        );
      }

      const semester = row.values.semester;
      if (semester && !context.semesterNumbers.has(Number(semester))) {
        row.errors.push(`Semester ${semester} is not configured in the system.`);
      }

      if (email && !isEmail(email)) {
        row.errors.push('Email address is not valid.');
      }
    }
    this.finish(entry, rows);
  }

  private validateCourses(
    rows: PreparedRow[],
    context: Context,
    entry: EntityValidation,
  ): void {
    const seen = new Set<string>();
    for (const row of rows) {
      const code = row.values.code;
      if (!code) continue;
      const codeKey = key(code);
      if (seen.has(codeKey)) {
        row.errors.push(`Duplicate course code "${code}" in this upload.`);
      }
      seen.add(codeKey);
      if (context.courseCodes.has(codeKey)) {
        row.warnings.push(
          `Course "${code}" already exists and will be skipped.`,
        );
      }
    }
    this.finish(entry, rows);
  }

  private checkUsernamesAcrossDatasets(
    facultyRows: PreparedRow[],
    studentRows: PreparedRow[],
    validation: Record<EntityKey, EntityValidation>,
  ): void {
    const owners = new Map<string, PreparedRow[]>();
    const register = (username: string | null, row: PreparedRow) => {
      if (!username) return;
      const usernameKey = key(username);
      const list = owners.get(usernameKey) ?? [];
      list.push(row);
      owners.set(usernameKey, list);
    };
    studentRows.forEach((row) => register(row.values.regNumber?.toLowerCase() ?? null, row));

    for (const [username, rows] of owners) {
      if (rows.length <= 1) continue;
      for (const row of rows) {
        const message = `Username "${username}" is used by more than one person in this upload.`;
        if (!row.errors.includes(message)) row.errors.push(message);
      }
    }

    // Duplicates were detected after finish() built the row snapshots.
    this.refreshEntitySnapshot(
      validation.faculty,
      facultyRows,
    );
    this.refreshEntitySnapshot(validation.students, studentRows);
  }

  private refreshEntitySnapshot(
    entry: EntityValidation,
    rows: PreparedRow[],
  ): void {
    entry.rows = rows.map((row) => this.rowValidation(row));
  }

  private hasExplicitActiveSession(
    entries: AcademicYearEntry[],
  ): boolean {
    return entries.some((entry) =>
      entry.sessions.some((session) => session.status === 'ACTIVE'),
    );
  }

  private async checkAccountConfiguration(
    prepared: Record<EntityKey, PreparedRow[]>,
    validation: Record<EntityKey, EntityValidation>,
  ): Promise<void> {
    const [studentPassword, facultyPassword, passwordLength, studentRole, facultyRole] =
      await Promise.all([
        this.settings.getValue<string>(SETTING_KEYS.studentPassword),
        this.settings.getValue<string>(SETTING_KEYS.facultyPassword),
        this.settings.getValue<number>(SETTING_KEYS.passwordLength),
        this.prisma.role.findUnique({
          where: { name: ROLES.STUDENT },
          select: { id: true },
        }),
        this.prisma.role.findUnique({
          where: { name: ROLES.FACULTY },
          select: { id: true },
        }),
      ]);

    if (prepared.students.length > 0) {
      if (!studentRole) {
        validation.students.datasetErrors.push(
          'The student role is missing; run the database seed before initializing.',
        );
      }
      if (!studentPassword) {
        validation.students.datasetErrors.push(
          'Configure the default student password in System Settings before importing students.',
        );
      } else if (studentPassword.length < passwordLength) {
        validation.students.datasetErrors.push(
          `The default student password must be at least ${passwordLength} characters long.`,
        );
      }
    }

    if (prepared.faculty.length > 0) {
      if (!facultyRole) {
        validation.faculty.datasetErrors.push(
          'The faculty role is missing; run the database seed before initializing.',
        );
      }
      if (!facultyPassword) {
        validation.faculty.datasetErrors.push(
          'Configure the default faculty password in System Settings before importing faculty.',
        );
      } else if (facultyPassword.length < passwordLength) {
        validation.faculty.datasetErrors.push(
          `The default faculty password must be at least ${passwordLength} characters long.`,
        );
      }
    }
  }
}
