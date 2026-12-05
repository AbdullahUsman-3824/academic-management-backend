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
import { PrismaService } from '../../../database/prisma.service';
import { AcademicSessionStatus } from '../../../generated/prisma/enums';
import { ACADEMIC_SESSION_STATUS } from '../../../common/constants/status.constants';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics')
export class AcademicController {
  constructor(
    private readonly academicService: AcademicService,
    private readonly semesterService: SemesterService,
    private readonly prisma: PrismaService,
  ) {}

  // Set Up Academic Structure
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_CREATE)
  @Post('setup')
  createSetup(@Body() dto: AcademicSetupDto) {
    return this.academicService.setup(dto);
  }

  // Get Academic Overview
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_READ)
  @Get('overview')
  getOverview() {
    return this.academicService.getOverview();
  }

  // Get All Semesters
  @RequirePermission(PERMISSIONS.SEMESTER_READ)
  @Get('semesters')
  async getSemesters() {
    const semesters = await this.semesterService.findAll();
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Semesters For Batch
  @RequirePermission(PERMISSIONS.SEMESTER_READ)
  @Get('batches/:batchId/semesters')
  async getBatchSemesters(@Param('batchId', ParseUUIDPipe) batchId: string) {
    const semesters = await this.semesterService.findForBatch(batchId);
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Section Semester
  @RequirePermission(PERMISSIONS.SEMESTER_READ)
  @Get('sections/:id/semester')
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
