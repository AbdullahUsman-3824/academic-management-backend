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
import { RequirePermission } from '../../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';
import { CurrentUser } from '../../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../../common/types/user';

@Controller('faculty')
@UseGuards(JwtAuthGuard)
export class FacultyController {
  constructor(private readonly facultyService: FacultyService) {}

  // Create Faculty
  @RequirePermission(PERMISSIONS.FACULTY_CREATE)
  @Post()
  async create(@Body() createFacultyDto: CreateFacultyDto) {
    const data = await this.facultyService.create(createFacultyDto);
    return { success: true, data };
  }

  // Get All Faculty
  @RequirePermission(PERMISSIONS.FACULTY_READ)
  @Get()
  async findAll(@Query() query: QueryFacultyDto) {
    const result = await this.facultyService.findAll(query);
    return { success: true, ...result };
  }

  // Get My Faculty Profile
  @RequirePermission(PERMISSIONS.FACULTY_ME_READ)
  @Get('me')
  async getMyProfile(@CurrentUser() user: SafeUser) {
    const data = await this.facultyService.findByUserId(user.id);
    return { success: true, data };
  }

  // Get My Teaching Load
  @RequirePermission(PERMISSIONS.FACULTY_ME_READ)
  @Get('me/teaching-load')
  async getMyTeachingLoad(
    @CurrentUser() user: SafeUser,
    @Query('academicSessionId') academicSessionId?: string,
  ) {
    const faculty = await this.facultyService.findByUserId(user.id);
    const data = await this.facultyService.getTeachingLoad(
      faculty.id,
      academicSessionId,
    );
    return { success: true, data };
  }

  // Get My Allocation Details
  @RequirePermission(PERMISSIONS.FACULTY_ME_READ)
  @Get('me/allocations/:allocationId')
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
  @RequirePermission(PERMISSIONS.FACULTY_ME_READ)
  @Get('me/allocations/:allocationId/students')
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

  // Get Faculty By ID
  @RequirePermission(PERMISSIONS.FACULTY_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.facultyService.findOne(id);
    return { success: true, data };
  }

  // Get Faculty Teaching Load
  @RequirePermission(PERMISSIONS.FACULTY_READ)
  @Get(':id/teaching-load')
  async getTeachingLoad(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('academicSessionId') academicSessionId?: string,
  ) {
    const data = await this.facultyService.getTeachingLoad(
      id,
      academicSessionId,
    );
    return { success: true, data };
  }

  // Update Faculty
  @RequirePermission(PERMISSIONS.FACULTY_UPDATE)
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateFacultyDto: UpdateFacultyDto,
  ) {
    const data = await this.facultyService.update(id, updateFacultyDto);
    return { success: true, data };
  }

  // Update Faculty Status
  @RequirePermission(PERMISSIONS.FACULTY_UPDATE)
  @Patch(':id/status')
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateStatusDto: UpdateFacultyStatusDto,
  ) {
    const data = await this.facultyService.updateStatus(id, updateStatusDto);
    return { success: true, data };
  }

  // Delete Faculty
  @RequirePermission(PERMISSIONS.FACULTY_DELETE)
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.facultyService.remove(id);
    return { success: true, ...data };
  }
}
