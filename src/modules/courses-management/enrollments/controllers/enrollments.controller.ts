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
import { RequirePermission } from '../../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('course-enrollments')
@UseGuards(JwtAuthGuard)
export class CourseEnrollmentsController {
  constructor(private readonly enrollmentsService: EnrollmentsService) {}

  // Create Manual Enrollment
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_CREATE)
  @Post()
  async createManualEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createAdminEnrollment(dto);
    return { success: true, data };
  }

  // Synchronize Enrollments
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_CREATE)
  @Post('sync')
  async synchronizeEnrollments(@Body() dto: SyncEnrollmentsDto) {
    const data = await this.enrollmentsService.synchronizeEnrollments(dto);
    return { success: true, data };
  }

  // List Course Enrollments
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_READ)
  @Get()
  async listCourseEnrollments(@Query() query: CourseEnrollmentListQueryDto) {
    const result = await this.enrollmentsService.listCourseEnrollments(
      query.academicSessionId,
      query.sectionId,
    );
    return { success: true, ...result };
  }

  // Get Allocation Students
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_READ)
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
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.enrollmentsService.findOne(id);
    return { success: true, data };
  }

  // Drop Enrollment
  @RequirePermission(PERMISSIONS.COURSE_ENROLLMENT_UPDATE)
  @Patch(':id/drop')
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
