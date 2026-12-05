import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import { RequirePermission } from '../../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';
import { CurrentUser } from '../../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../../common/types/user';
import { AssessmentService } from '../services/assessment.service';
import {
  CreateAssessmentDto,
  UpdateAssessmentDto,
} from '../dto/create-assessment.dto';
import {
  BulkMarkEntryDto,
  UpdateStudentMarkDto,
} from '../dto/student-marks.dto';

@Controller('faculty/assessments')
@UseGuards(JwtAuthGuard)
export class AssessmentController {
  constructor(private assessmentService: AssessmentService) {}

  // Create Assessment
  @RequirePermission(PERMISSIONS.ASSESSMENT_CREATE)
  @Post()
  async createAssessment(
    @Body() dto: CreateAssessmentDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.createAssessment(dto, user.id);
    return { success: true, data };
  }

  // Get All Assessment Categories
  @RequirePermission(PERMISSIONS.ASSESSMENT_READ)
  @Get('categories')
  async getCategories() {
    const data = await this.assessmentService.getAssessmentCategories();
    return { success: true, data };
  }

  // Get Assessments By Allocation
  @RequirePermission(PERMISSIONS.ASSESSMENT_READ)
  @Get('allocation/:allocationId')
  async getAssessmentsByAllocation(
    @Param('allocationId') allocationId: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.getAssessmentsByAllocation(
      allocationId,
      user.id,
    );
    return { success: true, data };
  }

  // Get Assessment Details
  @RequirePermission(PERMISSIONS.ASSESSMENT_READ)
  @Get(':id/details')
  async getAssessmentDetails(
    @Param('id') id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.getAssessmentDetails(id, user.id);
    return { success: true, data };
  }

  // Update Assessment
  @RequirePermission(PERMISSIONS.ASSESSMENT_UPDATE)
  @Put(':id')
  async updateAssessment(
    @Param('id') id: string,
    @Body() dto: UpdateAssessmentDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.updateAssessment(
      id,
      dto,
      user.id,
    );
    return { success: true, data };
  }

  // Delete Assessment
  @RequirePermission(PERMISSIONS.ASSESSMENT_DELETE)
  @Delete(':id')
  async deleteAssessment(
    @Param('id') id: string,
    @CurrentUser() user: SafeUser,
  ) {
    await this.assessmentService.deleteAssessment(id, user.id);
    return { success: true, message: 'Assessment deleted successfully' };
  }

  // Bulk Mark Entry
  @RequirePermission(PERMISSIONS.STUDENT_MARK_CREATE)
  @Post('marks/bulk')
  async bulkMarkEntry(
    @Body() dto: BulkMarkEntryDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.bulkMarkEntry(dto, user.id);
    return { success: true, data };
  }

  // Update Student Mark
  @RequirePermission(PERMISSIONS.STUDENT_MARK_UPDATE)
  @Put(':assessmentId/marks/:studentId')
  async updateStudentMark(
    @Param('assessmentId') assessmentId: string,
    @Param('studentId') studentId: string,
    @Body() dto: UpdateStudentMarkDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.updateStudentMark(
      assessmentId,
      studentId,
      dto,
      user.id,
    );
    return { success: true, data };
  }

  // Submit Assessment
  @RequirePermission(PERMISSIONS.ASSESSMENT_UPDATE)
  @Post(':id/submit')
  async submitAssessment(
    @Param('id') id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.assessmentService.submitAssessment(id, user.id);
    return { success: true, data };
  }
}
