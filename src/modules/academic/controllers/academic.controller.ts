import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AcademicService } from '../services/academic.service';
import { SemesterService } from '../services/semester.service';
import { AcademicSetupDto } from '../dto/academic-setup.dto';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { PrismaService } from '../../../database/prisma.service';
import { AcademicSessionStatus } from '../../../generated/prisma/enums';

@Controller('academics')
export class AcademicController {
  constructor(
    private readonly academicService: AcademicService,
    private readonly semesterService: SemesterService,
    private readonly prisma: PrismaService,
  ) {}

  // Set Up Academic Structure
  @Post('setup')
  @RequirePermissions(
    PERMISSIONS.ACADEMIC_YEAR_CREATE,
    PERMISSIONS.ACADEMIC_SESSION_CREATE,
    PERMISSIONS.BATCH_CREATE,
  )
  createSetup(@Body() dto: AcademicSetupDto) {
    return this.academicService.setup(dto);
  }

  // Get Academic Overview
  @Get('overview')
  @RequirePermissions(PERMISSIONS.ACADEMIC_YEAR_READ)
  getOverview() {
    return this.academicService.getOverview();
  }

  // Get All Semesters
  @Get('semesters')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_READ)
  async getSemesters() {
    const semesters = await this.semesterService.findAll();
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Semesters For Batch
  @Get('batches/:batchId/semesters')
  @RequirePermissions(PERMISSIONS.BATCH_READ)
  async getBatchSemesters(@Param('batchId', ParseUUIDPipe) batchId: string) {
    const semesters = await this.semesterService.findForBatch(batchId);
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Section Semester
  @Get('sections/:id/semester')
  @RequirePermissions(PERMISSIONS.SECTION_READ)
  async getSectionSemester(@Param('id') id: string) {
    const record = await this.prisma.studentAcademicRecord.findFirst({
      where: {
        sectionId: id,
        academicSession: {
          status: AcademicSessionStatus.ACTIVE,
        },
      },
      select: {
        semester: { select: { number: true } },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (!record) {
      throw new NotFoundException('No academic records found for this section');
    }

    return {
      success: true,
      data: {
        semesterNumber: record.semester.number,
      },
    };
  }
}
