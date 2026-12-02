import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { EnrollmentsService } from '../services/enrollments.service';
import {
  DropEnrollmentDto,
  ManualEnrollmentDto,
  SyncEnrollmentsDto,
} from '../dto/enrollment-management.dto';
import {
  CourseEnrollmentListQueryDto,
  EnrollmentRosterQueryDto,
} from '../dto/course-enrollment-query.dto';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import { AdminGuard } from '../../../../common/guards/admin.guard';

@Controller('course-enrollments')
@UseGuards(JwtAuthGuard)
export class CourseEnrollmentsController {
  constructor(private readonly enrollmentsService: EnrollmentsService) {}

  // Create Manual Enrollment
  @Post()
  @UseGuards(AdminGuard)
  async createManualEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createAdminEnrollment(dto);
    return { success: true, data };
  }

  // Synchronize Enrollments
  @Post('sync')
  @UseGuards(AdminGuard)
  async synchronizeEnrollments(@Body() dto: SyncEnrollmentsDto) {
    const data = await this.enrollmentsService.synchronizeEnrollments(dto);
    return { success: true, data };
  }

  // List Course Enrollments
  @Get()
  async listCourseEnrollments(@Query() query: CourseEnrollmentListQueryDto) {
    const result = await this.enrollmentsService.listCourseEnrollments(
      query.academicSessionId,
      query.sectionId,
    );
    return { success: true, ...result };
  }

  // Get Allocation Students
  @Get(':allocationId/students')
  async getAllocationStudents(
    @Param('allocationId', ParseUUIDPipe) allocationId: string,
    @Query() query: EnrollmentRosterQueryDto,
  ) {
    const result = await this.enrollmentsService.listAllocationStudents(
      allocationId,
      query,
    );
    return { success: true, ...result };
  }

  // Get Enrollment By ID
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.enrollmentsService.findOne(id);
    return { success: true, data };
  }

  // Drop Enrollment
  @Patch(':id/drop')
  @UseGuards(AdminGuard)
  async dropEnrollment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DropEnrollmentDto,
  ) {
    const data = await this.enrollmentsService.dropCourseEnrollment(
      id,
      dto.reason,
    );
    return { success: true, data };
  }
}
