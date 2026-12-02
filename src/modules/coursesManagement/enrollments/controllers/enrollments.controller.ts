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

  // GET /course-enrollments?academicSessionId=...&sectionId=...
  @Get()
  async listCourseEnrollments(@Query() query: CourseEnrollmentListQueryDto) {
    const result = await this.enrollmentsService.listCourseEnrollments(
      query.academicSessionId,
      query.sectionId,
    );
    return { success: true, ...result };
  }

  // GET /course-enrollments/:allocationId/students?search=...&enrollmentType=...&page=...&limit=...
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

  // GET /course-enrollments/:id
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.enrollmentsService.findOne(id);
    return { success: true, data };
  }

  // POST /course-enrollments
  @Post()
  @UseGuards(AdminGuard)
  async createExtraEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createAdminEnrollment(dto);
    return { success: true, data };
  }

  // POST /course-enrollments/sync
  @Post('sync')
  @UseGuards(AdminGuard)
  async synchronizeEnrollments(@Body() dto: SyncEnrollmentsDto) {
    const data = await this.enrollmentsService.synchronizeEnrollments(dto);
    return { success: true, data };
  }

  // PATCH /course-enrollments/:id/drop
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
