import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UploadedFile,
  UseInterceptors,
  ParseUUIDPipe,
  Res,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { StudentsService } from '../services/students.service';
import { EnrollmentsService } from '../../../courses-management/enrollments/services/enrollments.service';
import { StudentCourseEnrollmentsQueryDto } from '../../../courses-management/enrollments/dto/course-enrollment-query.dto';
import { CreateStudentDto } from '../dto/create-student.dto';
import { UpdateStudentDto } from '../dto/update-student.dto';
import { UpdateStudentStatusDto } from '../dto/update-student-status.dto';
import { QueryStudentsDto } from '../dto/query-students.dto';
import { QueryStudentMarksDto } from '../dto/query-student-marks.dto';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import type { SafeUser } from '../../../../common/types/user';
import { CurrentUser } from '../../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('students')
@UseGuards(JwtAuthGuard)
export class StudentsController {
  constructor(
    private readonly studentsService: StudentsService,
    private readonly enrollmentsService: EnrollmentsService,
  ) {}

  // Create Student
  @Post()
  @RequirePermissions(PERMISSIONS.STUDENT_CREATE)
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateStudentDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.studentsService.create(dto, user.id);
    return {
      success: true,
      message: 'Student enrolled successfully',
      data,
    };
  }

  // Bulk Enroll Students
  @Post('bulk')
  @RequirePermissions(PERMISSIONS.STUDENT_CREATE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
    }),
  )
  async bulkCreate(
    @UploadedFile()
    file: {
      buffer: Buffer;
      size: number;
      mimetype: string;
      originalname: string;
    },
    @Query('dryRun') dryRun?: string,
  ) {
    const result = await this.studentsService.bulkCreate(
      file,
      dryRun === 'true',
    );

    return {
      success: true,
      message: 'Bulk enrollment completed',
      data: result,
    };
  }

  // Get All Students
  @Get()
  @RequirePermissions(PERMISSIONS.STUDENT_READ)
  async findAll(@Query() query: QueryStudentsDto) {
    const result = await this.studentsService.list(query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  // Get Student Options
  @Get('options')
  @RequirePermissions(PERMISSIONS.STUDENT_READ)
  async getStudentOptions() {
    const data = await this.studentsService.listOptions();
    return { success: true, data };
  }

  // Download Bulk Enrollment Template
  @Get('bulk/template')
  @RequirePermissions(PERMISSIONS.STUDENT_READ)
  async downloadTemplate(@Res() res: Response) {
    const buffer = await this.studentsService.getBulkTemplate();

    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition':
        'attachment; filename="student_bulk_enrollment_template.xlsx"',
      'Content-Length': buffer.length,
    });

    res.end(buffer);
  }

  // Get My Student Info
  @Get('me')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  async getMe(@CurrentUser() user: SafeUser) {
    const data = await this.studentsService.getMe(user.id);
    return { success: true, data };
  }

  // Get My Dashboard
  @Get('me/dashboard')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  async getMyDashboard(@CurrentUser() user: SafeUser) {
    const data = await this.studentsService.getMyDashboard(user.id);
    return { success: true, data };
  }

  // Get My Course Options
  @Get('me/course-options')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  async getMyCoursesOptions(@CurrentUser() user: SafeUser) {
    const data = await this.studentsService.getMyCourseOptions(user.id);
    return { success: true, data };
  }

  // Get My Marks
  @Get('me/marks')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ, PERMISSIONS.STUDENT_MARK_READ)
  async getMyMarks(
    @CurrentUser() user: SafeUser,
    @Query() query: QueryStudentMarksDto,
  ) {
    const data = await this.studentsService.getMyMarks(user.id, query);
    return { success: true, data };
  }

  // Get My Results
  @Get('me/results')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  async getMyResults(@CurrentUser() user: SafeUser) {
    const data = await this.studentsService.getMyResults(user.id);
    return { success: true, data };
  }

  // Get My Profile
  @Get('me/profile')
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  async getMyProfile(@CurrentUser() user: SafeUser) {
    const data = await this.studentsService.getMyProfile(user.id);
    return { success: true, data };
  }

  // Get Student By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.STUDENT_READ)
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.studentsService.findOne(id);
    return {
      success: true,
      data,
    };
  }

  // Get Student Academic History (all semesters)
  @Get(':id/academic-history')
  @RequirePermissions(
    PERMISSIONS.STUDENT_READ,
    PERMISSIONS.STUDENT_ACADEMIC_RECORD_READ,
  )
  async getAcademicHistory(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.studentsService.getAcademicHistory(id);
    return { success: true, data };
  }

  // Get Student Course Enrollments
  @Get(':studentId/course-enrollments')
  @RequirePermissions(PERMISSIONS.STUDENT_READ, PERMISSIONS.COURSE_ENROLLMENT_READ)
  async getCourseEnrollments(
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Query() query: StudentCourseEnrollmentsQueryDto,
  ) {
    const result = await this.enrollmentsService.getStudentCourseEnrollments(
      studentId,
      query,
    );
    return { success: true, ...result };
  }

  // Update Student
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.STUDENT_UPDATE)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStudentDto,
  ) {
    const data = await this.studentsService.update(id, dto);
    return {
      success: true,
      message: 'Student updated successfully',
      data,
    };
  }

  // Update Student Status
  @Patch(':id/status')
  @RequirePermissions(PERMISSIONS.STUDENT_UPDATE)
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStudentStatusDto,
  ) {
    const data = await this.studentsService.updateStatus(id, dto);
    return {
      success: true,
      message: 'Student status updated successfully',
      data,
    };
  }
}
