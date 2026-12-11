import { PrismaService } from '../../../database/prisma.service';
import { ConflictException } from '@nestjs/common/exceptions/conflict.exception';

import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { AcademicYearResponse } from '../types/academic.types';
import {
  CreateAcademicYearDto,
  UpdateAcademicYearDto,
} from '../dto/academic-year.dto';
import { AcademicYearStatus } from '../../../generated/prisma/client';
import { Prisma } from '../../../generated/prisma/client';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class AcademicYearsService {
  constructor(private prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /academics/years
  async findAll(status?: AcademicYearStatus) {
    if (status && !Object.values(AcademicYearStatus).includes(status)) {
      throw new BadRequestException(
        `Invalid status "${status}". Allowed values: ${Object.values(AcademicYearStatus).join(', ')}`,
      );
    }

    return this.prisma.academicYear.findMany({
      where: {
        ...(status && { status }),
      },
      orderBy: {
        startDate: 'desc',
      },
    });
  }

  // GET /academics/years/:id
  async findOne(id: string) {
    const year = await this.prisma.academicYear.findUnique({
      where: { id },
      include: {
        academicSessions: {
          orderBy: {
            startDate: 'asc',
          },
        },
      },
    });

    if (!year) {
      throw new NotFoundException(`Academic Year with ID "${id}" not found`);
    }

    return year;
  }

  // PATCH /academics/years/:id
  async update(id: string, dto: UpdateAcademicYearDto) {
    const year = await this.findOne(id);

    const isActive = year.status === AcademicYearStatus.ACTIVE;
    const isCompleted = year.status === AcademicYearStatus.COMPLETED;

    if (isCompleted) {
      throw new BadRequestException('Cannot edit a completed academic year');
    }

    // Once active, dates cannot be changed
    if (
      isActive &&
      (dto.startDate !== undefined || dto.endDate !== undefined)
    ) {
      throw new BadRequestException(
        'Cannot change dates of an active academic year. Only name can be updated.',
      );
    }

    const data: Prisma.AcademicYearUpdateInput = {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.startDate !== undefined && {
        startDate: new Date(dto.startDate),
      }),
      ...(dto.endDate !== undefined && { endDate: new Date(dto.endDate) }),
    };

    const updated = await this.prisma.academicYear.update({
      where: { id },
      data,
      include: {
        academicSessions: {
          orderBy: { startDate: 'asc' },
        },
      },
    });
    return updated;
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async create(
    data: CreateAcademicYearDto,
    tx?: TxClient,
  ): Promise<AcademicYearResponse> {
    const run = async (client: TxClient | PrismaService) => {
      try {
        return await client.academicYear.create({
          data: {
            name: data.name,
            startDate: new Date(data.startDate),
            endDate: new Date(data.endDate),
            status: AcademicYearStatus.INACTIVE,
          },
        });
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          throw new ConflictException(
            `Academic Year "${data.name}" already exists`,
          );
        }
        throw err;
      }
    };

    // If we're already inside an outer transaction (setup flow), reuse it —
    // don't nest another $transaction. Otherwise wrap standalone calls atomically.
    const academicYear = tx
      ? await run(tx)
      : await this.prisma.$transaction(async (trx) => run(trx), {
          maxWait: 10000, // 10 seconds max wait to acquire connection
          timeout: 20000, // 20 seconds transaction timeout
        });

    return {
      ...academicYear,
      status: academicYear.status,
    };
  }

  async remove(id: string) {
    await this.findOne(id);

    const [sessions, batches] = await Promise.all([
      this.prisma.academicSession.count({ where: { academicYearId: id } }),
      this.prisma.batch.count({ where: { entryYearId: id } }),
    ]);

    if (sessions > 0 || batches > 0) {
      throw new BadRequestException(
        `Cannot delete this academic year: ${sessions} session(s) and ${batches} batch(es) depend on it.`,
      );
    }

    return this.prisma.academicYear.delete({
      where: { id },
    });
  }
}
