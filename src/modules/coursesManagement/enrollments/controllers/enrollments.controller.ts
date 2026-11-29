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
  AvailableAllocationsQueryDto,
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

  @Post('extra')
  @UseGuards(AdminGuard)
  async createExtraEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createExtraEnrollment(dto);
    return { success: true, data };
  }

  @Post('reappear')
  @UseGuards(AdminGuard)
  async createReappearEnrollment(@Body() dto: ManualEnrollmentDto) {
    const data = await this.enrollmentsService.createReappearEnrollment(dto);
    return { success: true, data };
  }

  @Post('sync')
  @UseGuards(AdminGuard)
  async synchronizeEnrollments(@Body() dto: SyncEnrollmentsDto) {
    const data = await this.enrollmentsService.synchronizeEnrollments(dto);
    return { success: true, data };
  }

  @Get()
  async listCourseEnrollments(@Query() query: CourseEnrollmentListQueryDto) {
    const result = await this.enrollmentsService.listCourseEnrollments(query);
    return { success: true, ...result };
  }

  @Get('available-allocations/:recordId')
  async getAvailableAllocationsForRecord(
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Query() query: AvailableAllocationsQueryDto,
  ) {
    const result =
      await this.enrollmentsService.getAvailableAllocationsForRecord(
        recordId,
        query,
      );
    return { success: true, ...result };
  }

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

  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.enrollmentsService.findOne(id);
    return { success: true, data };
  }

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
