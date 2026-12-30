import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  AcademicSessionStatus,
  AcademicYearStatus,
  BatchStatus,
  Prisma,
  StudentAcademicRecordStatus,
} from '../../../generated/prisma/client';
import { StudentStatus } from '../../people/students/enums/student-status.enum';
import { ROLES } from '../../../common/constants/roles';
import {
  generateTemporaryPassword,
  hashTemporaryPassword,
} from '../../../common/security/passwords';
import { SETTING_KEYS } from '../../system-settings/settings.registry';
import { SystemSettingsService } from '../../system-settings/system-settings.service';
import {
  ACADEMIC_DEFAULT_SECTION,
  ENTITY_DEFINITIONS,
  ENTITY_ORDER,
  type EntityKey,
} from '../constants/entity-definitions';
import type {
  AcademicYearEntry,
  CellValue,
  DatasetMap,
  EntityImportResult,
  ImportReport,
  ImportRowError,
} from '../types/initialization.types';
import { buildMappedRows, coerceRow } from './initialization-file.service';

const usernamePart = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s.]/g, '').trim().replace(/[\s.]+/g, '.').replace(/^\.+|\.+$/g, '');
const facultyUsernameBase = (row: PreparedRow) => [usernamePart(row.values.firstName ?? ''), usernamePart(row.values.lastName ?? '')].filter(Boolean).join('.') || usernamePart(row.values.firstName ?? 'faculty');

type Values = Record<string, CellValue>;
type PreparedRow = { values: Values; label: string };
type PreparedMap = Record<EntityKey, PreparedRow[]>;
type Tx = Prisma.TransactionClient;
type InsertOutcome = {
  status: 'created' | 'skipped';
  keys?: string[];
  credential?: ImportedCredential;
};
export interface ImportedCredential {
  name: string;
  username: string;
  temporaryPassword: string;
}

/** How long the faculty passwords of an import can still be downloaded. */
const CREDENTIALS_TTL_MS = 24 * 60 * 60_000;

const CHUNK_SIZE = 20;
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 };
const key = (value: string) => value.trim().toLowerCase();
const regKey = (value: string) => value.trim().toUpperCase();

interface AccountSettings {
  studentRoleId: string;
  studentPasswordHash: string;
  facultyRoleId: string;
  programDuration: number;
  sectionCapacity: number;
}

@Injectable()
export class InitializationImportService {
  private readonly logger = new Logger(InitializationImportService.name);
  // Only in memory: the database never holds a readable password.
  private credentials: ImportedCredential[] = [];
  private credentialsExpireAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SystemSettingsService,
  ) {}

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  /** Faculty passwords of the last import, until they expire or the app restarts. */
  importedCredentials(): ImportedCredential[] {
    if (Date.now() > this.credentialsExpireAt) this.credentials = [];
    return this.credentials;
  }

  async run(
    runId: string,
    datasets: DatasetMap,
    academic: AcademicYearEntry[],
  ): Promise<ImportReport> {
    const report: ImportReport = {
      startedAt: new Date().toISOString(),
      completedAt: '',
      success: false,
      academic: {
        entity: 'academic',
        label: 'Academic Structure',
        total: academic.length,
        created: 0,
        skipped: 0,
        failed: 0,
        errors: [],
      },
      entities: this.emptyReport(),
    };

    await this.prisma.initializationRun.update({
      where: { id: runId },
      data: { status: 'RUNNING', lastError: null, progress: {} },
    });

    try {
      const prepared = this.prepare(datasets);
      const accounts = await this.loadAccountSettings(prepared);
      const progress: Record<string, { processed: number; total: number }> = {};

      report.academic = await this.importAcademic(academic, accounts);
      progress.academic = {
        processed: report.academic.created + report.academic.skipped,
        total: report.academic.total,
      };
      await this.prisma.initializationRun.update({
        where: { id: runId },
        data: { progress: progress },
      });

      const reservedStudentUsernames = new Set(
        prepared.students
          .map((row) => row.values.regNumber?.trim().toLowerCase())
          .filter((value): value is string => Boolean(value)),
      );
      for (const entity of ENTITY_ORDER) {
        const rows = prepared[entity];
        const result = await this.importEntity(entity, rows, accounts, reservedStudentUsernames);
        report.entities[entity] = result;
        progress[entity] = {
          processed: result.created + result.skipped,
          total: result.total,
        };
        await this.prisma.initializationRun.update({
          where: { id: runId },
          data: { progress: progress },
        });
      }

      const failed =
        report.academic.failed +
        ENTITY_ORDER.reduce(
          (sum, entity) => sum + report.entities[entity].failed,
          0,
        );
      report.completedAt = new Date().toISOString();
      report.success = failed === 0;

      await this.prisma.initializationRun.update({
        where: { id: runId },
        data: {
          status: failed === 0 ? 'COMPLETED' : 'FAILED',
          completedAt: new Date(),
          lastError:
            failed === 0
              ? null
              : `${failed} record(s) could not be imported. Review the report, correct the source data, and retry — records that already exist are skipped automatically.`,
          importResult: report as unknown as Prisma.InputJsonValue,
        },
      });

      return report;
    } catch (error) {
      this.logger.error(
        `Initialization run ${runId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.prisma.initializationRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          lastError:
            error instanceof Error ? error.message : 'Initialization failed',
        },
      });
      throw error;
    }
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private emptyReport(): Record<EntityKey, EntityImportResult> {
    const report = {} as Record<EntityKey, EntityImportResult>;
    for (const entity of ENTITY_ORDER) {
      report[entity] = {
        entity,
        label: ENTITY_DEFINITIONS[entity].label,
        total: 0,
        created: 0,
        skipped: 0,
        failed: 0,
        errors: [],
      };
    }
    return report;
  }

  private prepare(datasets: DatasetMap): PreparedMap {
    const prepared = {} as PreparedMap;
    for (const entity of ENTITY_ORDER) {
      const definition = ENTITY_DEFINITIONS[entity];
      prepared[entity] = buildMappedRows(definition, datasets[entity]).map(
        (row) => {
          const coerced = coerceRow(definition, row.values);
          if (coerced.errors.length > 0) {
            throw new BadRequestException(
              `${definition.label}: ${row.label} still has errors (${coerced.errors.join(' ')}). Re-validate before committing.`,
            );
          }
          return { values: coerced.values, label: row.label };
        },
      );
    }
    return prepared;
  }

  private async loadAccountSettings(
    prepared: PreparedMap,
  ): Promise<AccountSettings> {
    const needsStudent = prepared.students.length > 0;
    const needsFaculty = prepared.faculty.length > 0;

    const [
      studentRole,
      facultyRole,
      programDuration,
      sectionCapacity,
    ] = await Promise.all([
      needsStudent
        ? this.prisma.role.findUnique({ where: { name: ROLES.STUDENT } })
        : Promise.resolve(null),
      needsFaculty
        ? this.prisma.role.findUnique({ where: { name: ROLES.FACULTY } })
        : Promise.resolve(null),
      this.settings.getValue<number>(SETTING_KEYS.programDuration),
      this.settings.getValue<number>(SETTING_KEYS.sectionCapacity),
    ]);

    if (needsStudent && !studentRole) {
      throw new BadRequestException(
        'The student role is missing; run the database seed first.',
      );
    }
    if (needsFaculty && !facultyRole) {
      throw new BadRequestException(
        'The faculty role is missing; run the database seed first.',
      );
    }

    return {
      studentRoleId: studentRole?.id ?? '',
      studentPasswordHash: needsStudent
        ? await this.settings.studentPasswordHash()
        : '',
      facultyRoleId: facultyRole?.id ?? '',
      programDuration,
      sectionCapacity,
    };
  }

  /**
   * Academic structure: each entry creates its academic year, its sessions,
   * the admission batch for that year (named after the year) and a default
   * section so student academic records have a home. The batch program
   * duration and section capacity come from System Settings.
   */
  private async importAcademic(
    entries: AcademicYearEntry[],
    accounts: AccountSettings,
  ): Promise<EntityImportResult> {
    const result: EntityImportResult = {
      entity: 'academic',
      label: 'Academic Structure',
      total: entries.length,
      created: 0,
      skipped: 0,
      failed: 0,
      errors: [],
    };
    if (entries.length === 0) return result;

    const [years, sessions, batches, sections, semesters] = await Promise.all([
      this.prisma.academicYear.findMany({
        select: { id: true, name: true },
      }),
      this.prisma.academicSession.findMany({
        select: { name: true, academicYearId: true },
      }),
      this.prisma.batch.findMany({ select: { id: true, name: true } }),
      this.prisma.section.findMany({
        select: { name: true, batchId: true },
      }),
      this.prisma.semester.findMany({ select: { id: true, number: true } }),
    ]);
    const yearByName = new Map(years.map((year) => [key(year.name), year]));
    const sessionKeys = new Set(
      sessions.map(
        (session) => `${session.academicYearId}|${key(session.name)}`,
      ),
    );
    const batchByName = new Map(
      batches.map((batch) => [key(batch.name), batch]),
    );
    const sectionKeys = new Set(
      sections.map((section) => `${section.batchId}|${key(section.name)}`),
    );
    const semesterByNumber = new Map(
      semesters.map((semester) => [semester.number, semester]),
    );

    for (const entry of entries) {
      const label = entry.name || 'Academic year';
      try {
        const semester = semesterByNumber.get(entry.batch.currentSemester);
        if (!semester) {
          throw new Error(
            `Semester ${entry.batch.currentSemester} is not configured.`,
          );
        }

        let created = 0;
        await this.prisma.$transaction(async (tx) => {
          const yearKey = key(entry.name);
          const existingYear = yearByName.get(yearKey);
          const yearRecord =
            existingYear ??
            (await tx.academicYear.create({
              data: {
                name: entry.name,
                startDate: new Date(entry.startDate),
                endDate: new Date(entry.endDate),
                status: entry.status as AcademicYearStatus,
              },
              select: { id: true, name: true },
            }));
          if (!existingYear) {
            yearByName.set(yearKey, yearRecord);
            created += 1;
          }

          for (const session of entry.sessions) {
            const sessionKey = `${yearRecord.id}|${key(session.name)}`;
            if (sessionKeys.has(sessionKey)) continue;
            await tx.academicSession.create({
              data: {
                name: session.name,
                academicYearId: yearRecord.id,
                startDate: new Date(session.startDate),
                endDate: new Date(session.endDate),
                status: session.status as AcademicSessionStatus,
              },
            });
            sessionKeys.add(sessionKey);
            created += 1;
          }

          let batch = batchByName.get(yearKey);
          if (!batch) {
            batch = await tx.batch.create({
              data: {
                name: entry.name,
                entryYearId: yearRecord.id,
                currentSemesterId: semester.id,
                programDuration: accounts.programDuration,
                sectionCapacity: accounts.sectionCapacity,
                status: entry.batch.status as BatchStatus,
              },
              select: { id: true, name: true },
            });
            batchByName.set(yearKey, batch);
            created += 1;

            const sectionKey = `${batch.id}|${key(ACADEMIC_DEFAULT_SECTION)}`;
            if (!sectionKeys.has(sectionKey)) {
              await tx.section.create({
                data: {
                  batchId: batch.id,
                  name: ACADEMIC_DEFAULT_SECTION,
                  isActive: true,
                },
              });
              sectionKeys.add(sectionKey);
              created += 1;
            }
          }
        }, TX_OPTIONS);

        if (created > 0) result.created += 1;
        else result.skipped += 1;
      } catch (error) {
        result.failed += 1;
        result.errors.push({
          label,
          message: this.describeError(error),
        });
      }
    }

    return result;
  }

  private async importEntity(
    entity: EntityKey,
    rows: PreparedRow[],
    accounts: AccountSettings,
    reservedStudentUsernames: Set<string>,
  ): Promise<EntityImportResult> {
    const result: EntityImportResult = {
      entity,
      label: ENTITY_DEFINITIONS[entity].label,
      total: rows.length,
      created: 0,
      skipped: 0,
      failed: 0,
      errors: [],
    };
    if (rows.length === 0) return result;

    const handlers: Record<
      EntityKey,
      (rows: PreparedRow[]) => Promise<{
        created: number;
        skipped: number;
        errors: ImportRowError[];
      }>
    > = {
      faculty: (batch) => this.importFaculty(batch, accounts, reservedStudentUsernames),
      courses: (batch) => this.importCourses(batch),
      students: (batch) => this.importStudents(batch, accounts),
    };

    const outcome = await handlers[entity](rows);
    result.created = outcome.created;
    result.skipped = outcome.skipped;
    result.errors = outcome.errors;
    result.failed = outcome.errors.length;
    return result;
  }

  private async importFaculty(rows: PreparedRow[], accounts: AccountSettings, reservedStudentUsernames: Set<string>) {
    const [faculties, users] = await Promise.all([
      this.prisma.faculty.findMany({ select: { cnic: true } }),
      this.prisma.user.findMany({ select: { username: true } }),
    ]);
    const seen = new Set<string>([
      ...faculties.filter((faculty) => faculty.cnic).map((faculty) => `faculty-cnic|${faculty.cnic}`),
      ...users.map((user) => `user|${user.username}`),
      ...[...reservedStudentUsernames].map((username) => `user|${username}`),
    ]);

    return this.insertChunks(
      rows,
      async (tx, row) => {
        const cnic = row.values.cnic?.trim() || undefined;
        const seenKey = cnic ? `faculty-cnic|${cnic}` : undefined;
        if (seenKey && seen.has(seenKey)) return { status: 'skipped' };
        const base = facultyUsernameBase(row);
        let username = base;
        let suffix = 2;
        while (seen.has(`user|${username}`)) username = `${base}.${suffix++}`;
        const usernameKey = `user|${username}`;
        const { user, credential } = await this.createFacultyLogin(
          tx,
          row,
          username,
          accounts.facultyRoleId,
        );
        await tx.faculty.create({
          data: {
            userId: user.id,
            firstName: row.values.firstName!.trim(),
            middleName: row.values.middleName?.trim() || undefined,
            lastName: row.values.lastName?.trim() || undefined,
            email: row.values.email?.trim().toLowerCase() || undefined,
            dateOfBirth: row.values.dateOfBirth
              ? new Date(row.values.dateOfBirth)
              : undefined,
            gender: row.values.gender || undefined,
            cnic,
            phone: row.values.phone?.trim() || undefined,
            address: row.values.address?.trim() || undefined,
            city: row.values.city?.trim() || undefined,
            designation: row.values.designation?.trim() || undefined,
            qualification: row.values.qualification?.trim() || undefined,
            joiningDate: row.values.joiningDate
              ? new Date(row.values.joiningDate)
              : undefined,
            status: row.values.status || 'active',
          },
        });
        return {
          status: 'created',
          keys: [...(seenKey ? [seenKey] : []), usernameKey],
          credential,
        };
      },
      seen,
    );
  }

  private async importCourses(rows: PreparedRow[]) {
    const existing = await this.prisma.course.findMany({
      select: { code: true },
    });
    const seen = new Set(existing.map((course) => `course|${key(course.code)}`));

    return this.insertChunks(
      rows,
      async (tx, row) => {
        const code = row.values.code!.trim();
        const seenKey = `course|${key(code)}`;
        if (seen.has(seenKey)) return { status: 'skipped' };
        await tx.course.create({
          data: {
            code,
            name: row.values.name!.trim(),
            description: row.values.description?.trim() || undefined,
            creditHours: Number(row.values.creditHours),
            status: row.values.status || 'active',
          },
        });
        return { status: 'created', keys: [seenKey] };
      },
      seen,
    );
  }

  /**
   * Creates each student's account and profile. Students of ACTIVE batches
   * are also enrolled in the current (ACTIVE) session at the semester from
   * their row; sections fill one at a time up to the batch's capacity, and a
   * new section is opened when the last one is full.
   */
  private async importStudents(rows: PreparedRow[], accounts: AccountSettings) {
    const [students, users, batches, activeSession, semesters] =
      await Promise.all([
        this.prisma.student.findMany({
          select: { stdRegNumber: true, cnic: true },
        }),
        this.prisma.user.findMany({ select: { username: true } }),
        this.prisma.batch.findMany({
          select: { id: true, name: true, status: true, sectionCapacity: true },
        }),
        this.prisma.academicSession.findFirst({
          where: { status: AcademicSessionStatus.ACTIVE },
          orderBy: { startDate: 'desc' },
          select: { id: true },
        }),
        this.prisma.semester.findMany({ select: { id: true, number: true } }),
      ]);
    const seen = new Set<string>([
      ...students.map((student) => `student|${regKey(student.stdRegNumber)}`),
      ...students
        .filter((student) => student.cnic)
        .map((student) => `cnic|${student.cnic}`),
      ...users.map((user) => `user|${user.username}`),
    ]);
    const batchByName = new Map(
      batches.map((batch) => [key(batch.name), batch]),
    );
    const semesterByNumber = new Map(
      semesters.map((semester) => [semester.number, semester]),
    );

    return this.insertChunks(
      rows,
      async (tx, row) => {
        const regNumber = row.values.regNumber!.trim();
        const seenKey = `student|${regKey(regNumber)}`;
        if (seen.has(seenKey)) return { status: 'skipped' };
        const username = regNumber.toLowerCase();
        const usernameKey = `user|${username}`;
        if (seen.has(usernameKey)) {
          throw new Error(
            `Username "${username}" is already in use by another account.`,
          );
        }
        const cnic = row.values.cnic?.trim() || null;
        const cnicKey = cnic ? `cnic|${cnic}` : null;
        if (cnicKey && seen.has(cnicKey)) {
          throw new Error(
            `CNIC "${cnic}" is already registered to another student.`,
          );
        }
        const batch = batchByName.get(key(row.values.batch!));
        if (!batch) {
          throw new Error(`Batch "${row.values.batch}" was not found.`);
        }
        const enroll = batch.status === BatchStatus.ACTIVE;
        const semester = semesterByNumber.get(Number(row.values.semester));
        if (enroll && !semester) {
          throw new Error(`Semester ${row.values.semester} is not configured.`);
        }
        if (enroll && !activeSession) {
          throw new Error(
            'No academic session is ACTIVE, so the student cannot be enrolled.',
          );
        }

        const user = await tx.user.create({
          data: {
            username,
            roleId: accounts.studentRoleId,
            passwordHash: accounts.studentPasswordHash,
            mustChangePassword: true,
          },
          select: { id: true },
        });
        const student = await tx.student.create({
          data: {
            userId: user.id,
            batchId: batch.id,
            stdRegNumber: regNumber.toLowerCase(),
            firstName: row.values.firstName!.trim(),
            middleName: row.values.middleName?.trim() || undefined,
            lastName: row.values.lastName?.trim() || undefined,
            email: row.values.email?.trim().toLowerCase() || undefined,
            dateOfBirth: row.values.dateOfBirth
              ? new Date(row.values.dateOfBirth)
              : undefined,
            gender: row.values.gender || undefined,
            cnic: cnic || undefined,
            phone: row.values.phone?.trim() || undefined,
            address: row.values.address?.trim() || undefined,
            city: row.values.city?.trim() || undefined,
            guardianName: row.values.guardianName?.trim() || undefined,
            guardianRelation: row.values.guardianRelation?.trim() || undefined,
            guardianPhone: row.values.guardianPhone?.trim() || undefined,
            guardianCnic: row.values.guardianCnic?.trim() || undefined,
            admissionDate: row.values.admissionDate
              ? new Date(row.values.admissionDate)
              : undefined,
            status:
              batch.status === BatchStatus.COMPLETED
                ? StudentStatus.GRADUATED
                : batch.status === BatchStatus.CANCELLED
                  ? StudentStatus.INACTIVE
                  : StudentStatus.ACTIVE,
          },
        });

        if (enroll && activeSession && semester) {
          const section = await this.nextSection(
            tx,
            batch.id,
            activeSession.id,
            batch.sectionCapacity,
          );
          await tx.studentAcademicRecord.create({
            data: {
              studentId: student.id,
              academicSessionId: activeSession.id,
              semesterId: semester.id,
              sectionId: section.id,
              status: StudentAcademicRecordStatus.ENROLLED,
            },
          });
        }
        return {
          status: 'created',
          keys: [seenKey, usernameKey, ...(cnicKey ? [cnicKey] : [])],
        };
      },
      seen,
    );
  }

  /**
   * The first active section of the batch (by name) that still has room in
   * this session; when every section is full, the next one is created
   * (A, B, C, ...). Without a capacity everyone goes into the first section.
   * Counts are read inside the transaction, so a rolled-back chunk never
   * leaves a stale count behind.
   */
  private async nextSection(
    tx: Tx,
    batchId: string,
    sessionId: string,
    capacity: number | null,
  ): Promise<{ id: string }> {
    const sections = await tx.section.findMany({
      where: { batchId },
      select: { id: true, name: true, isActive: true },
      orderBy: { name: 'asc' },
    });
    for (const section of sections) {
      if (!section.isActive) continue;
      if (capacity === null) return section;
      const enrolled = await tx.studentAcademicRecord.count({
        where: { sectionId: section.id, academicSessionId: sessionId },
      });
      if (enrolled < capacity) return section;
    }
    const taken = new Set(sections.map((section) => key(section.name)));
    let name = ACADEMIC_DEFAULT_SECTION;
    for (let code = 65; code <= 90 && taken.has(key(name)); code++) {
      name = String.fromCharCode(code);
    }
    for (let suffix = 2; taken.has(key(name)); suffix++) {
      name = `${ACADEMIC_DEFAULT_SECTION}${suffix}`;
    }
    return tx.section.create({
      data: { batchId, name, isActive: true },
      select: { id: true },
    });
  }

  /**
   * Runs rows in chunked transactions. If a chunk fails, each row in it is
   * retried alone so one conflict does not discard its neighbours; failures
   * are reported per row and the rest of the dataset continues. Dedupe keys
   * are recorded only after the owning transaction commits, so a rollback
   * never makes a record look imported.
   */
  private async insertChunks(
    rows: PreparedRow[],
    insert: (tx: Tx, row: PreparedRow) => Promise<InsertOutcome>,
    seen: Set<string>,
  ): Promise<{ created: number; skipped: number; errors: ImportRowError[] }> {
    let created = 0;
    let skipped = 0;
    const errors: ImportRowError[] = [];

    for (let offset = 0; offset < rows.length; offset += CHUNK_SIZE) {
      const chunk = rows.slice(offset, offset + CHUNK_SIZE);
      try {
        const outcomes = await this.prisma.$transaction(async (tx) => {
          const results: InsertOutcome[] = [];
          for (const row of chunk) results.push(await insert(tx, row));
          return results;
        }, TX_OPTIONS);
        for (const outcome of outcomes) {
          if (outcome.status === 'created') {
            created += 1;
            this.remember(outcome);
            outcome.keys?.forEach((seenKey) => seen.add(seenKey));
          } else {
            skipped += 1;
          }
        }
      } catch {
        for (const row of chunk) {
          try {
            const outcome = await this.prisma.$transaction(
              (tx) => insert(tx, row),
              TX_OPTIONS,
            );
            if (outcome.status === 'created') {
              created += 1;
              this.remember(outcome);
              outcome.keys?.forEach((seenKey) => seen.add(seenKey));
            } else {
              skipped += 1;
            }
          } catch (error) {
            errors.push({
              label: row.label,
              message: this.describeError(error),
            });
          }
        }
      }
    }

    return { created, skipped, errors };
  }

  /** A login with its own random password that must be changed at first use. */
  private async createFacultyLogin(
    tx: Tx,
    row: PreparedRow,
    username: string,
    roleId: string,
  ) {
    const temporaryPassword = generateTemporaryPassword();
    const user = await tx.user.create({
      data: {
        username,
        passwordHash: await hashTemporaryPassword(temporaryPassword),
        roleId,
        mustChangePassword: true,
      },
    });
    const name = [row.values.firstName, row.values.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ');
    const credential = { name, username, temporaryPassword };
    return { user, credential };
  }

  /** Keep a first password for download once its account is committed. */
  private remember(outcome: InsertOutcome) {
    if (!outcome.credential) return;
    this.credentials.push(outcome.credential);
    this.credentialsExpireAt = Date.now() + CREDENTIALS_TTL_MS;
  }

  private describeError(error: unknown): string {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        const target = (error.meta?.target as string[] | undefined)?.join(
          ', ',
        );
        return target
          ? `A record with this ${target} already exists.`
          : 'A conflicting record already exists.';
      }
      return error.message.split('\n').slice(-1)[0] || error.message;
    }
    return error instanceof Error ? error.message : 'Unknown error';
  }
}
