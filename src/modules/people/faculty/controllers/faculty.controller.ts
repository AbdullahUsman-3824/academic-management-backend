import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FacultyService } from '../services/faculty.service';
import { CreateFacultyDto } from '../dto/create-faculty.dto';
import { UpdateFacultyDto } from '../dto/update-faculty.dto';
import { QueryFacultyDto } from '../dto/query-faculty.dto';
import { UpdateFacultyStatusDto } from '../dto/update-faculty-status.dto';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../../common/types/user';
import { RequirePermissions } from '../../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('faculty')
@UseGuards(JwtAuthGuard)
export class FacultyController {
  constructor(private readonly facultyService: FacultyService) {}

  // Create Faculty
  @Post()
  @RequirePermissions(PERMISSIONS.FACULTY_CREATE)
  async create(@Body() createFacultyDto: CreateFacultyDto) {
    const data = await this.facultyService.create(createFacultyDto);
    return { success: true, data };
  }

  // Get All Faculty
  @Get()
  @RequirePermissions(PERMISSIONS.FACULTY_READ)
  async findAll(@Query() query: QueryFacultyDto) {
    const result = await this.facultyService.findAll(query);
    return { success: true, ...result };
  }

  // Preview Faculty Username
  @Get('username-preview')
  @RequirePermissions(PERMISSIONS.FACULTY_CREATE)
  async previewUsername(
    @Query('firstName') firstName: string,
    @Query('lastName') lastName?: string,
    @Query('username') username?: string,
  ) {
    const data = await this.facultyService.previewUsername(firstName ?? '', lastName, username);
    return { success: true, data };
  }

  // Get My Faculty Profile
  @Get('me')
  @RequirePermissions(PERMISSIONS.FACULTY_SELF_READ)
  async getMyProfile(@CurrentUser() user: SafeUser) {
    const data = await this.facultyService.findByUserId(user.id);
    return { success: true, data };
  }

  // Get Faculty By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.FACULTY_READ)
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.facultyService.findOne(id);
    return { success: true, data };
  }

  // Update Faculty
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.FACULTY_UPDATE)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateFacultyDto: UpdateFacultyDto,
  ) {
    const data = await this.facultyService.update(id, updateFacultyDto);
    return { success: true, data };
  }

  // Delete Faculty
  @Delete(':id')
  @RequirePermissions(PERMISSIONS.FACULTY_DELETE)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.facultyService.remove(id);
    return { success: true, ...data };
  }

  // Get My Teaching Load
  @Get('me/teaching-load')
  @RequirePermissions(
    PERMISSIONS.FACULTY_SELF_READ,
    PERMISSIONS.COURSE_ALLOCATION_SELF_READ,
  )
  async getMyTeachingLoad(
    @CurrentUser() user: SafeUser,
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId?: string,
  ) {
    const faculty = await this.facultyService.findByUserId(user.id);
    const data = await this.facultyService.getTeachingLoad(
      faculty.id,
      academicSessionId,
    );
    return { success: true, data };
  }

  // Get My Allocation Details
  @Get('me/allocations/:allocationId')
  @RequirePermissions(
    PERMISSIONS.FACULTY_SELF_READ,
    PERMISSIONS.COURSE_ALLOCATION_SELF_READ,
  )
  async getMyAllocationDetails(
    @CurrentUser() user: SafeUser,
    @Param('allocationId', ParseUUIDPipe) allocationId: string,
  ) {
    const faculty = await this.facultyService.findByUserId(user.id);
    const data = await this.facultyService.getAllocationDetails(
      faculty.id,
      allocationId,
    );
    return { success: true, data };
  }

  // Get My Allocation Students
  @Get('me/allocations/:allocationId/students')
  @RequirePermissions(
    PERMISSIONS.FACULTY_SELF_READ,
    PERMISSIONS.COURSE_ALLOCATION_SELF_READ,
  )
  async getMyAllocationStudents(
    @CurrentUser() user: SafeUser,
    @Param('allocationId', ParseUUIDPipe) allocationId: string,
  ) {
    const faculty = await this.facultyService.findByUserId(user.id);
    const data = await this.facultyService.getAllocationStudents(
      faculty.id,
      allocationId,
    );
    return { success: true, data };
  }

  // Get Faculty Teaching Load
  @Get(':id/teaching-load')
  @RequirePermissions(PERMISSIONS.FACULTY_READ)
  async getTeachingLoad(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId?: string,
  ) {
    const data = await this.facultyService.getTeachingLoad(
      id,
      academicSessionId,
    );
    return { success: true, data };
  }

  // Update Faculty Status
  @Patch(':id/status')
  @RequirePermissions(PERMISSIONS.FACULTY_UPDATE)
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateStatusDto: UpdateFacultyStatusDto,
  ) {
    const data = await this.facultyService.updateStatus(id, updateStatusDto);
    return { success: true, data };
  }
}
