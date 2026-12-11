import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AllocationsService } from '../services/allocations.service';
import {
  CreateAllocationDto,
  BulkAllocationDto,
  UpdateAllocationDto,
  GetAllocationsQueryDto,
} from '../dto';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('allocations')
@UseGuards(JwtAuthGuard)
export class AllocationsController {
  constructor(private readonly allocationsService: AllocationsService) {}

  // Create Allocation
  @Post()
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_CREATE)
  async create(@Body() dto: CreateAllocationDto) {
    const data = await this.allocationsService.create(dto);
    return {
      success: true,
      message: 'Allocation created successfully',
      data,
    };
  }

  // Get All Allocations
  @Get()
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  async findAll(@Query() query: GetAllocationsQueryDto) {
    const result = await this.allocationsService.findAll(query);
    return {
      success: true,
      data: result.data,
      pagination: result.pagination,
    };
  }

  // Get Faculty Options
  @Get('faculty-options')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  async getFacultyOptions() {
    const data = await this.allocationsService.getFacultyOptions();
    return {
      success: true,
      data,
    };
  }

  // Get Allocation By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.allocationsService.findOne(id);
    return { success: true, data };
  }

  // Update Allocation
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_UPDATE)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAllocationDto,
  ) {
    const data = await this.allocationsService.update(id, dto);
    return {
      success: true,
      message: 'Allocation faculty updated successfully',
      data,
    };
  }

  // Delete Allocation
  @Delete(':id')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_DELETE)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const result = await this.allocationsService.remove(id);
    return {
      success: true,
      message: result.message,
    };
  }

  // Bulk Create Allocations
  @Post('bulk')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_CREATE)
  async bulkCreate(@Body() dto: BulkAllocationDto) {
    const data = await this.allocationsService.bulkCreate(dto);
    return {
      success: true,
      message: 'Bulk allocations processed',
      data,
    };
  }

  // Get Current Session Groups
  @Get('groups/current')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  getCurrentSessionGroups() {
    return this.allocationsService.getCurrentSessionGroups();
  }

  // Get Current Section Allocations
  @Get('current/:sectionId')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  getCurrent(@Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.allocationsService.getCurrentSectionAllocations(sectionId);
  }

  // Get Section Allocation History
  @Get('history/:sectionId')
  @RequirePermissions(PERMISSIONS.COURSE_ALLOCATION_READ)
  getHistory(@Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.allocationsService.getSectionAllocationHistory(sectionId);
  }
}
