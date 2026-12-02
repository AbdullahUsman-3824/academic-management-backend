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
import { ACADEMIC_SESSION_STATUS } from '../../../common/constants/status.constants';

@Controller('academics')
export class AcademicController {
  constructor(
    private readonly academicService: AcademicService,
    private readonly semesterService: SemesterService,
    private readonly prisma: PrismaService,
  ) {}

  // Set Up Academic Structure
  @Post('setup')
  createSetup(@Body() dto: AcademicSetupDto) {
    return this.academicService.setup(dto);
  }

  // Get Academic Overview
  @Get('overview')
  getOverview() {
    return this.academicService.getOverview();
  }

  // Get All Semesters
  @Get('semesters')
  async getSemesters() {
    const semesters = await this.semesterService.findAll();
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Semesters For Batch
  @Get('batches/:batchId/semesters')
  async getBatchSemesters(@Param('batchId', ParseUUIDPipe) batchId: string) {
    const semesters = await this.semesterService.findForBatch(batchId);
    return {
      success: true,
      data: semesters,
    };
  }

  // Get Section Semester
  @Get('sections/:id/semester')
  async getSectionSemester(@Param('id') id: string) {
    const record = await this.prisma.studentAcademicRecord.findFirst({
      where: {
        sectionId: id,
        academicSession: {
          status: ACADEMIC_SESSION_STATUS.ACTIVE,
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
