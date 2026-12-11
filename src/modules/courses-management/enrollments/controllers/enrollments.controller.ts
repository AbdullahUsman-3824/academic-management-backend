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
import { RequirePermissions } from '../../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('course-enrollments')
@UseGuards(JwtAuthGuard)
export class CourseEnrollmentsController {
  constructor(private readonly enrollmentsService: EnrollmentsService) {}

  // Create Manual Enrollment
  @Post()
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_CREATE)
  async createManualEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createAdminEnrollment(dto);
    return { success: true, data };
  }

  // List Course Enrollments
  @Get()
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_READ)
  async listCourseEnrollments(@Query() query: CourseEnrollmentListQueryDto) {
    const result = await this.enrollmentsService.listCourseEnrollments(
      query.academicSessionId,
      query.sectionId,
    );
    return { success: true, ...result };
  }

  // Get Enrollment By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_READ)
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.enrollmentsService.findOne(id);
    return { success: true, data };
  }

  // Synchronize Enrollments
  @Post('sync')
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_CREATE)
  async synchronizeEnrollments(@Body() dto: SyncEnrollmentsDto) {
    const data = await this.enrollmentsService.synchronizeEnrollments(dto);
    return { success: true, data };
  }

  // Get Allocation Students
  @Get(':allocationId/students')
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_READ)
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

  // Drop Enrollment
  @Patch(':id/drop')
  @RequirePermissions(PERMISSIONS.COURSE_ENROLLMENT_UPDATE)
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
