import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { CreateBatchDto, UpdateBatchDto } from '../dto/batch.dto';
import { BatchStatus } from '../../../generated/prisma/enums';
import { Prisma } from '../../../generated/prisma/client';
import { MappedBatchResponse } from '../types/academic.types';
import { SystemSettingsService } from '../../system-settings/system-settings.service';
import { SETTING_KEYS } from '../../system-settings/settings.registry';

type TxClient = Prisma.TransactionClient;

const BATCH_WITH_RELATIONS = {
  entryYear: true,
  _count: {
    select: { students: true, sections: true },
  },
} as const;

type BatchWithRelations = Prisma.BatchGetPayload<{
  include: {
    entryYear: true;
    _count: { select: { students: true; sections: true } };
  };
}>;

@Injectable()
export class BatchService {
  constructor(private readonly prisma: PrismaService, private readonly systemSettings: SystemSettingsService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /academics/batches
  async findAll(status?: BatchStatus): Promise<MappedBatchResponse[]> {
    this.validateStatus(status);

    const batches = await this.prisma.batch.findMany({
      where: {
        ...(status && { status }),
      },
      orderBy: {
        createdAt: 'desc',
      },
      include: BATCH_WITH_RELATIONS,
    });

    return batches.map((batch) => this.toBatchResponse(batch));
  }

  // GET /academics/batches/:id
  async findOne(id: string): Promise<MappedBatchResponse> {
    const batch = await this.prisma.batch.findUnique({
      where: { id },
      include: BATCH_WITH_RELATIONS,
    });

    if (!batch) {
      throw new NotFoundException(`Batch with ID "${id}" not found`);
    }

    return this.toBatchResponse(batch);
  }

  // PATCH /academics/batches/:id
  async update(id: string, dto: UpdateBatchDto): Promise<MappedBatchResponse> {
    await this.findOne(id);

    // Name uniqueness check
    if (dto.name) {
      const existing = await this.prisma.batch.findUnique({
        where: { name: dto.name },
      });
      if (existing && existing.id !== id) {
        throw new ConflictException(`Batch "${dto.name}" already exists`);
      }
    }

    // Validate entryYearId if provided
    if (dto.entryYearId) {
      const entryYear = await this.prisma.academicYear.findUnique({
        where: { id: dto.entryYearId },
      });
      if (!entryYear) {
        throw new NotFoundException(
          `AcademicYear with ID "${dto.entryYearId}" not found`,
        );
      }
    }

    const data: Prisma.BatchUpdateInput = {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.entryYearId !== undefined && {
        entryYear: { connect: { id: dto.entryYearId } },
      }),
      ...(dto.programDuration !== undefined && {
        programDuration: dto.programDuration,
      }),
      ...(dto.sectionCapacity !== undefined && {
        sectionCapacity: dto.sectionCapacity,
      }),
      ...(dto.status !== undefined && { status: dto.status }),
    };

    const updated = await this.prisma.batch.update({
      where: { id },
      data,
      include: BATCH_WITH_RELATIONS,
    });

    return this.toBatchResponse(updated);
  }

  // GET /academics/batches/list
  async listForSelect(
    status?: BatchStatus,
  ): Promise<{ id: string; name: string }[]> {
    this.validateStatus(status);

    return this.prisma.batch.findMany({
      where: {
        ...(status && { status }),
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
      },
    });
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async create(createBatchDto: CreateBatchDto, tx?: TxClient) {
    const { name, entryYearId, programDuration, sectionCapacity } =
      createBatchDto;

    const client = tx ?? this.prisma;
    const [defaultDuration, defaultCapacity] = await Promise.all([
      this.systemSettings.getValue<number>(SETTING_KEYS.programDuration, client),
      this.systemSettings.getValue<number>(SETTING_KEYS.sectionCapacity, client),
    ]);

    // Ensure the referenced AcademicYear exists
    const entryYear = await client.academicYear.findUnique({
      where: { id: entryYearId },
    });
    if (!entryYear) {
      throw new NotFoundException(
        `AcademicYear with ID "${entryYearId}" not found`,
      );
    }

    const firstSemester = await client.semester.findUnique({
      where: { number: 1 },
    });
    if (!firstSemester) {
      throw new NotFoundException('Semester 1 not configured');
    }

    try {
      return await client.batch.create({
        data: {
          name,
          entryYearId,
          currentSemesterId: firstSemester.id,
          programDuration: programDuration ?? defaultDuration,
          sectionCapacity: sectionCapacity ?? defaultCapacity,
          status: BatchStatus.ACTIVE,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(`Batch "${name}" already exists`);
      }
      throw err;
    }
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private validateStatus(status?: BatchStatus) {
    if (status && !Object.values(BatchStatus).includes(status)) {
      throw new BadRequestException(
        `Invalid status "${status}". Allowed values: ${Object.values(BatchStatus).join(', ')}`,
      );
    }
  }

  /**
   * Maps a Batch (with entryYear) → MappedBatchResponse
   * startDate = entryYear.startDate
   * endDate   = entryYear.startDate + programDuration years
   */
  private toBatchResponse(batch: BatchWithRelations): MappedBatchResponse {
    const startDate = batch.entryYear.startDate;

    const endDate = new Date(startDate);
    endDate.setFullYear(endDate.getFullYear() + batch.programDuration);

    return {
      id: batch.id,
      name: batch.name,
      entryYearId: batch.entryYearId,
      startDate,
      endDate,
      status: batch.status,
      counts: batch._count,
    };
  }
}
