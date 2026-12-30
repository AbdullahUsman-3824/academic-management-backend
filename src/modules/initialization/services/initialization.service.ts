import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InitializationStatus, Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import {
  ENTITY_DEFINITIONS,
  STEP_ENTITIES,
  STEP_LABELS,
  type EntityKey,
  type InitializationStepKey,
} from '../constants/entity-definitions';
import type {
  AcademicYearEntry,
  DatasetMap,
  DatasetStore,
  EntityPreviewResponse,
  InitializationStatusResponse,
  RowValidation,
  StepStatus,
  ValidationSummary,
} from '../types/initialization.types';
import { InitializationImportService } from './initialization-import.service';
import { InitializationValidationService } from './initialization-validation.service';
import {
  buildEntityTemplate,
  buildMappedRows,
  buildStudentTemplate,
  coerceRow,
  datasetDiagnostics,
  parseStudentWorkbook,
  parseUpload,
} from './initialization-file.service';
import type { AcademicYearDto } from '../dto/initialization.dto';

const STEP_ORDER: InitializationStepKey[] = ['academic', 'people', 'courses'];
const REQUIRED_STEPS: Record<InitializationStepKey, boolean> = {
  academic: true,
  people: true,
  courses: false,
};
const MAX_FILE_ROWS = 10_000;
const EDITABLE = ['IN_PROGRESS', 'READY', 'FAILED'];
const REQUIRED_ENTITY_BY_STEP: Record<InitializationStepKey, EntityKey[]> = {
  academic: [],
  people: ['faculty', 'students'],
  courses: [],
};

type RunRow = {
  id: string;
  status: InitializationStatus;
  activeStep: string;
  datasets: unknown;
  validation: unknown;
  importResult: unknown;
  progress: unknown;
  academic: unknown;
  skipped: string[];
  startedById: string | null;
  lastError: string | null;
  startedAt: Date;
  validatedAt: Date | null;
  completedAt: Date | null;
};

@Injectable()
export class InitializationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly validation: InitializationValidationService,
    private readonly importer: InitializationImportService,
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /initialization/status
  // POST /initialization/start
  async getStatus(): Promise<InitializationStatusResponse> {
    const [run, existingData] = await Promise.all([
      this.prisma.initializationRun.findFirst({
        orderBy: { startedAt: 'desc' },
      }) as Promise<RunRow | null>,
      this.countExistingData(),
    ]);

    const datasets = this.datasetsOf(run);
    const academic = this.academicOf(run);
    const validation = this.jsonOf<ValidationSummary>(run?.validation);
    const importResult = this.jsonOf<InitializationStatusResponse['importResult']>(
      run?.importResult,
    );
    const progress =
      this.jsonOf<Record<string, { processed: number; total: number }>>(
        run?.progress,
      ) ?? null;
    const completed = run?.status === 'COMPLETED';
    const running = run?.status === 'RUNNING';

    return {
      run: run
        ? {
            id: run.id,
            status: run.status,
            activeStep: run.activeStep as InitializationStepKey,
            startedAt: run.startedAt.toISOString(),
            validatedAt: run.validatedAt?.toISOString() ?? null,
            completedAt: run.completedAt?.toISOString() ?? null,
            lastError: run.lastError,
            skipped: run.skipped,
            progress,
          }
        : null,
      completed,
      academic,
      steps: this.buildSteps(run, datasets, academic),
      validation,
      importResult,
      existingData,
      canStart: !completed && !running,
      canCommit:
        Boolean(validation?.canCommit) &&
        !!run &&
        EDITABLE.includes(run.status),
    };
  }

  // POST /initialization/start
  async start(actorId?: string) {
    const latest = (await this.prisma.initializationRun.findFirst({
      orderBy: { startedAt: 'desc' },
    })) as RunRow | null;

    if (latest?.status === 'COMPLETED') {
      throw new ConflictException(
        'Initialization has already been completed. Further changes use the normal academic workflows.',
      );
    }
    if (latest?.status === 'RUNNING') {
      throw new ConflictException(
        'An initialization run is already in progress.',
      );
    }
    if (latest) return this.getStatus();

    await this.prisma.initializationRun.create({
      data: {
        status: 'IN_PROGRESS',
        activeStep: 'academic',
        datasets: {} as unknown as never,
        skipped: [],
        startedById: actorId,
      },
    });
    return this.getStatus();
  }

  // POST /initialization/academic
  async addAcademicYear(dto: AcademicYearDto) {
    const run = await this.currentEditableRun();
    const entries = this.academicOf(run);
    const entry = this.buildAcademicEntry(dto, randomUUID());
    this.assertAcademicEntry(entry, entries);
    await this.saveAcademic(run, [...entries, entry]);
    return this.getStatus();
  }

  // PATCH /initialization/academic/:id
  async updateAcademicYear(id: string, dto: AcademicYearDto) {
    const run = await this.currentEditableRun();
    const entries = this.academicOf(run);
    const index = entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      throw new NotFoundException('Academic year not found in the staged data.');
    }
    const entry = this.buildAcademicEntry(dto, id);
    this.assertAcademicEntry(entry, entries, id);
    const next = [...entries];
    next[index] = entry;
    await this.saveAcademic(run, next);
    return this.getStatus();
  }

  // DELETE /initialization/academic/:id
  async deleteAcademicYear(id: string) {
    const run = await this.currentEditableRun();
    const entries = this.academicOf(run);
    if (!entries.some((entry) => entry.id === id)) {
      throw new NotFoundException('Academic year not found in the staged data.');
    }
    await this.saveAcademic(
      run,
      entries.filter((entry) => entry.id !== id),
    );
    return this.getStatus();
  }

  // POST /initialization/datasets/:entity/upload
  async uploadDataset(
    entity: EntityKey,
    file: {
      buffer: Buffer;
      size: number;
      mimetype: string;
      originalname: string;
    },
  ) {
    const run = await this.currentEditableRun();
    const parsed =
      entity === 'students'
        ? await parseStudentWorkbook(file, await this.batchNamesFor(run))
        : await parseUpload(file);
    if (parsed.rows.length > MAX_FILE_ROWS) {
      throw new BadRequestException(
        `The file contains ${parsed.rows.length} rows; split it into files of at most ${MAX_FILE_ROWS}.`,
      );
    }
    const mapping = this.autoMapFor(entity, parsed.headers);
    const missing = ENTITY_DEFINITIONS[entity].fields
      .filter((field) => field.required && !mapping[field.key])
      .map((field) => field.label);
    if (missing.length > 0) {
      throw new BadRequestException(
        `The file is missing required column(s): ${missing.join(', ')}. Download the template and keep its column headers.`,
      );
    }

    const store: DatasetStore = {
      headers: parsed.headers,
      rows: parsed.rows,
      mapping,
      fileName: file.originalname,
      uploadedAt: new Date().toISOString(),
    };
    await this.saveDataset(run, entity, store);
    return this.preview(entity);
  }

  // DELETE /initialization/datasets/:entity
  async deleteDataset(entity: EntityKey) {
    const run = await this.currentEditableRun();
    const datasets = this.datasetsOf(run);
    delete datasets[entity];
    await this.prisma.initializationRun.update({
      where: { id: run.id },
      data: {
        datasets: datasets as unknown as Prisma.InputJsonValue,
        validation: Prisma.DbNull,
        validatedAt: null,
        status: run.status === 'READY' ? 'IN_PROGRESS' : run.status,
      },
    });
    return this.getStatus();
  }

  // GET /initialization/preview/:entity
  async preview(entity: EntityKey): Promise<EntityPreviewResponse> {
    const run = await this.currentRun();
    const definition = ENTITY_DEFINITIONS[entity];
    const store = this.datasetsOf(run)[entity];
    const diagnostics = datasetDiagnostics(definition, store);
    const rows: RowValidation[] = buildMappedRows(definition, store).map(
      (row) => {
        const coerced = coerceRow(definition, row.values);
        return {
          id: row.id,
          label: row.label,
          values: coerced.values,
          errors: coerced.errors,
          warnings: [],
          valid: coerced.errors.length === 0,
        };
      },
    );

    return {
      entity,
      label: definition.label,
      headerLabels: Object.fromEntries(
        definition.fields.map((field) => [field.key, field.label]),
      ),
      headers: store?.headers ?? [],
      unmappedHeaders: diagnostics.unmappedHeaders,
      fileRowCount: store?.rows.length ?? 0,
      rowCount: rows.length,
      datasetErrors: diagnostics.datasetErrors,
      datasetWarnings: diagnostics.datasetWarnings,
      rows,
    };
  }

  // POST /initialization/validate
  async validate() {
    const run = await this.currentRun();
    if (run.status === 'COMPLETED') {
      throw new ConflictException('Initialization has already been completed.');
    }
    if (run.status === 'RUNNING') {
      throw new ConflictException('Initialization is currently running.');
    }
    const summary = await this.validation.validate(
      this.datasetsOf(run),
      this.academicOf(run),
    );
    await this.prisma.initializationRun.update({
      where: { id: run.id },
      data: {
        status: summary.canCommit ? 'READY' : 'IN_PROGRESS',
        validation: summary as unknown as never,
        validatedAt: new Date(),
        lastError: null,
      },
    });
    return summary;
  }

  // POST /initialization/commit
  /** First passwords of the accounts the import created, for a private handover. */
  credentials() {
    return this.importer.importedCredentials();
  }

  async commit() {
    const run = await this.currentRun();
    if (run.status === 'COMPLETED') {
      throw new ConflictException('Initialization has already been completed.');
    }
    if (run.status === 'RUNNING') {
      throw new ConflictException('Initialization is already running.');
    }
    const summary = await this.validation.validate(
      this.datasetsOf(run),
      this.academicOf(run),
    );
    if (!summary.canCommit) {
      await this.prisma.initializationRun.update({
        where: { id: run.id },
        data: {
          status: 'IN_PROGRESS',
          validation: summary as unknown as never,
          validatedAt: new Date(),
        },
      });
      throw new BadRequestException(
        `Initialization cannot start until validation passes: ${summary.blockingReasons
          .slice(0, 3)
          .join(' ')}`,
      );
    }

    await this.prisma.initializationRun.update({
      where: { id: run.id },
      data: {
        status: 'RUNNING',
        validation: summary as unknown as never,
        validatedAt: new Date(),
        lastError: null,
        progress: {},
        importResult: Prisma.DbNull,
      },
    });

    void this.importer
      .run(run.id, this.datasetsOf(run), this.academicOf(run))
      .catch(() => undefined);

    return { id: run.id, status: 'RUNNING' };
  }

  // GET /initialization/templates/:entity
  async template(entity: EntityKey): Promise<Buffer> {
    if (entity !== 'students') return buildEntityTemplate(entity);
    const run = await this.currentRun();
    const batches = this.academicOf(run).map((entry) => ({
      name: entry.name,
      currentSemester: entry.batch.currentSemester,
    }));
    if (batches.length === 0) {
      throw new BadRequestException(
        'Add academic years in the Academic Structure step first: the student template has one sheet per batch.',
      );
    }
    const semesters = await this.prisma.semester.findMany({
      select: { number: true },
      orderBy: { number: 'asc' },
    });
    return buildStudentTemplate(
      batches,
      semesters.map((semester) => semester.number),
    );
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async currentRun(): Promise<RunRow> {
    const run = await this.prisma.initializationRun.findFirst({
      orderBy: { startedAt: 'desc' },
    });
    if (!run) {
      throw new BadRequestException(
        'Start the initialization process before managing datasets.',
      );
    }
    return run;
  }

  private async currentEditableRun(): Promise<RunRow> {
    const run = await this.currentRun();
    if (run.status === 'COMPLETED') {
      throw new ConflictException('Initialization has already been completed.');
    }
    if (run.status === 'RUNNING') {
      throw new ConflictException(
        'Initialization is running; wait for it to finish before editing data.',
      );
    }
    return run;
  }

  private async saveDataset(
    run: RunRow,
    entity: EntityKey,
    store: DatasetStore,
  ) {
    const datasets = { ...this.datasetsOf(run), [entity]: store };
    await this.prisma.initializationRun.update({
      where: { id: run.id },
      data: {
        datasets: datasets as unknown as Prisma.InputJsonValue,
        activeStep: ENTITY_DEFINITIONS[entity].step,
        status: run.status === 'READY' ? 'IN_PROGRESS' : run.status,
        validation: Prisma.DbNull,
        validatedAt: null,
      },
    });
  }

  private datasetsOf(run: RunRow | null): DatasetMap {
    const value = run?.datasets;
    if (!value || typeof value !== 'object') return {};
    return value;
  }

  private jsonOf<T>(value: unknown): T | null {
    if (value === null || value === undefined) return null;
    return value as T;
  }

  private autoMapFor(entity: EntityKey, headers: string[]) {
    const definition = ENTITY_DEFINITIONS[entity];
    const mapping: Record<string, string> = {};
    const used = new Set<string>();
    for (const field of definition.fields) {
      const candidates = [field.key, field.label, ...(field.aliases ?? [])].map(
        (candidate) => candidate.toLowerCase().replace(/[^a-z0-9]/g, ''),
      );
      const match = headers.find(
        (header) =>
          !used.has(header) &&
          candidates.includes(header.toLowerCase().replace(/[^a-z0-9]/g, '')),
      );
      if (match) {
        mapping[field.key] = match;
        used.add(match);
      }
    }
    return mapping;
  }

  private buildSteps(
    run: RunRow | null,
    datasets: DatasetMap,
    academic: AcademicYearEntry[],
  ): StepStatus[] {
    const completed = run?.status === 'COMPLETED';
    const rowsOf = (entity: EntityKey) => datasets[entity]?.rows.length ?? 0;

    return STEP_ORDER.map((step) => {
      const entities = STEP_ENTITIES[step].map((entity) => ({
        entity,
        label: ENTITY_DEFINITIONS[entity].label,
        rows: rowsOf(entity),
      }));
      const stepComplete =
        step === 'academic'
          ? academic.length > 0
          : step === 'courses'
            ? rowsOf('courses') > 0
            : REQUIRED_ENTITY_BY_STEP[step].every((entity) => rowsOf(entity) > 0);
      return {
        key: step,
        label: STEP_LABELS[step],
        required: REQUIRED_STEPS[step],
        skipped: false,
        complete: completed || stepComplete,
        entities,
      };
    });
  }

  /** Batches a student sheet may name: staged years plus existing batches. */
  private async batchNamesFor(run: RunRow): Promise<string[]> {
    const existing = await this.prisma.batch.findMany({ select: { name: true } });
    return [
      ...this.academicOf(run).map((entry) => entry.name),
      ...existing.map((batch) => batch.name),
    ];
  }

  private academicOf(run: RunRow | null): AcademicYearEntry[] {
    const value = run?.academic;
    if (!Array.isArray(value)) return [];
    return value as AcademicYearEntry[];
  }

  private buildAcademicEntry(
    dto: AcademicYearDto,
    id: string,
  ): AcademicYearEntry {
    return {
      id,
      name: dto.name.trim(),
      startDate: dto.startDate.slice(0, 10),
      endDate: dto.endDate.slice(0, 10),
      status: dto.status,
      batch: {
        currentSemester: dto.batch.currentSemester,
        status: dto.batch.status,
      },
      sessions: dto.sessions.map((session) => ({
        id: randomUUID(),
        name: session.name.trim(),
        startDate: session.startDate.slice(0, 10),
        endDate: session.endDate.slice(0, 10),
        status: session.status,
      })),
    };
  }

  private assertAcademicEntry(
    entry: AcademicYearEntry,
    entries: AcademicYearEntry[],
    ignoreId?: string,
  ): void {
    const nameKey = entry.name.toLowerCase();
    if (
      entries.some(
        (other) =>
          other.id !== ignoreId && other.name.toLowerCase() === nameKey,
      )
    ) {
      throw new BadRequestException(
        `Academic year "${entry.name}" is already staged.`,
      );
    }
    if (entry.endDate <= entry.startDate) {
      throw new BadRequestException(
        'Academic year end date must be after the start date.',
      );
    }
    const sessionNames = new Set<string>();
    for (const session of entry.sessions) {
      const sessionKey = session.name.toLowerCase();
      if (sessionNames.has(sessionKey)) {
        throw new BadRequestException(
          `Session "${session.name}" appears more than once in this academic year.`,
        );
      }
      sessionNames.add(sessionKey);
      if (session.endDate <= session.startDate) {
        throw new BadRequestException(
          `Session "${session.name}" end date must be after its start date.`,
        );
      }
      if (
        session.startDate < entry.startDate ||
        session.endDate > entry.endDate
      ) {
        throw new BadRequestException(
          `Session "${session.name}" dates must fall within the academic year.`,
        );
      }
    }
    for (let index = 0; index < entry.sessions.length; index += 1) {
      for (let other = index + 1; other < entry.sessions.length; other += 1) {
        const first = entry.sessions[index];
        const second = entry.sessions[other];
        if (
          first.startDate < second.endDate &&
          second.startDate < first.endDate
        ) {
          throw new BadRequestException(
            `Sessions "${first.name}" and "${second.name}" overlap.`,
          );
        }
      }
    }
  }

  private async saveAcademic(
    run: RunRow,
    entries: AcademicYearEntry[],
  ): Promise<void> {
    await this.prisma.initializationRun.update({
      where: { id: run.id },
      data: {
        academic: entries as unknown as Prisma.InputJsonValue,
        activeStep: 'academic',
        status: run.status === 'READY' ? 'IN_PROGRESS' : run.status,
        validation: Prisma.DbNull,
        validatedAt: null,
      },
    });
  }

  private async countExistingData() {
    const [
      academicYears,
      sessions,
      batches,
      sections,
      faculty,
      courses,
      students,
      academicRecords,
    ] = await Promise.all([
      this.prisma.academicYear.count(),
      this.prisma.academicSession.count(),
      this.prisma.batch.count(),
      this.prisma.section.count(),
      this.prisma.faculty.count(),
      this.prisma.course.count(),
      this.prisma.student.count(),
      this.prisma.studentAcademicRecord.count(),
    ]);
    return {
      academicYears,
      sessions,
      batches,
      sections,
      faculty,
      courses,
      students,
      academicRecords,
    };
  }
}
