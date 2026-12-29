import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../common/types/user';
import {
  ENTITY_DEFINITIONS,
  ENTITY_KEYS,
  ENTITY_ORDER,
  ACADEMIC_BATCH_STATUSES,
  ACADEMIC_SESSION_STATUSES,
  ACADEMIC_YEAR_STATUSES,
  STEP_ENTITIES,
  STEP_LABELS,
  type EntityKey,
  type InitializationStepKey,
} from '../constants/entity-definitions';
import { InitializationService } from '../services/initialization.service';
import { PrismaService } from '../../../database/prisma.service';
import { AcademicYearDto } from '../dto/initialization.dto';

@Controller('initialization')
@RequirePermissions(PERMISSIONS.INITIALIZATION_MANAGE)
export class InitializationController {
  constructor(
    private readonly initialization: InitializationService,
    private readonly prisma: PrismaService,
  ) {}

  // Get Initialization Status
  @Get('status')
  @RequirePermissions(PERMISSIONS.INITIALIZATION_READ)
  status() {
    return this.initialization.getStatus();
  }

  // Get Initialization Schema
  @Get('schema')
  @RequirePermissions(PERMISSIONS.INITIALIZATION_READ)
  async schema() {
    const semesters = await this.prisma.semester.findMany({
      select: { id: true, number: true },
      orderBy: { number: 'asc' },
    });
    return {
      academic: {
        yearStatuses: ACADEMIC_YEAR_STATUSES,
        sessionStatuses: ACADEMIC_SESSION_STATUSES,
        batchStatuses: ACADEMIC_BATCH_STATUSES,
        semesters,
      },
      entities: ENTITY_ORDER.map((entity) => {
        const definition = ENTITY_DEFINITIONS[entity];
        return {
          key: definition.key,
          label: definition.label,
          singular: definition.singular,
          step: definition.step,
          purpose: definition.purpose,
          fields: definition.fields.map((field) => ({
            key: field.key,
            label: field.label,
            type: field.type,
            required: Boolean(field.required),
            enumValues: field.enumValues ?? null,
            min: field.min ?? null,
            max: field.max ?? null,
            hint: field.hint ?? null,
          })),
        };
      }),
      steps: (Object.keys(STEP_LABELS) as InitializationStepKey[]).map(
        (step) => ({
          key: step,
          label: STEP_LABELS[step],
          entities: STEP_ENTITIES[step],
        }),
      ),
    };
  }

  // Start Initialization
  @Post('start')
  @RequirePermissions(PERMISSIONS.INITIALIZATION_MANAGE)
  async start(@CurrentUser() user: SafeUser) {
    await this.initialization.start(user.id);
    return this.initialization.getStatus();
  }

  // Add Academic Year
  @Post('academic')
  addAcademicYear(@Body() dto: AcademicYearDto) {
    return this.initialization.addAcademicYear(dto);
  }

  // Update Academic Year
  @Patch('academic/:id')
  updateAcademicYear(@Param('id') id: string, @Body() dto: AcademicYearDto) {
    return this.initialization.updateAcademicYear(id, dto);
  }

  // Delete Academic Year
  @Delete('academic/:id')
  deleteAcademicYear(@Param('id') id: string) {
    return this.initialization.deleteAcademicYear(id);
  }

  // Upload Dataset
  @Post('datasets/:entity/upload')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  upload(
    @Param('entity') entity: string,
    @UploadedFile()
    file:
      | {
          buffer: Buffer;
          size: number;
          mimetype: string;
          originalname: string;
        }
      | undefined,
  ) {
    if (!file) throw new BadRequestException('A file is required.');
    return this.initialization.uploadDataset(
      this.entityOf(entity),
      file,
    );
  }

  // Delete Dataset
  @Delete('datasets/:entity')
  deleteDataset(@Param('entity') entity: string) {
    return this.initialization.deleteDataset(this.entityOf(entity));
  }

  // Preview Dataset
  @Get('preview/:entity')
  preview(@Param('entity') entity: string) {
    return this.initialization.preview(this.entityOf(entity));
  }

  // Validate Initialization Data
  @Post('validate')
  validate() {
    return this.initialization.validate();
  }

  // Commit Initialization
  @Post('commit')
  commit() {
    return this.initialization.commit();
  }

  // Get First Passwords Of Imported Accounts
  @Get('credentials')
  credentials() {
    return this.initialization.credentials();
  }

  // Download Dataset Template
  @Get('templates/:entity')
  @RequirePermissions(PERMISSIONS.INITIALIZATION_READ)
  async template(@Param('entity') entity: string, @Res() res: Response) {
    const key = this.entityOf(entity);
    const buffer = await this.initialization.template(key);
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="initialization_${key}_template.xlsx"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  private entityOf(value: string): EntityKey {
    if (!(ENTITY_KEYS as readonly string[]).includes(value)) {
      throw new BadRequestException(`Unknown dataset "${value}".`);
    }
    return value as EntityKey;
  }
}
