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
import { RequirePermission } from '../../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../../common/constants/permissions';

@Controller('allocations')
@UseGuards(JwtAuthGuard)
export class AllocationsController {
  constructor(private readonly allocationsService: AllocationsService) {}

  // Create Allocation
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_CREATE)
  @Post()
  async create(@Body() dto: CreateAllocationDto) {
    const data = await this.allocationsService.create(dto);
    return {
      success: true,
      message: 'Allocation created successfully',
      data,
    };
  }

  // Bulk Create Allocations
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_CREATE)
  @Post('bulk')
  async bulkCreate(@Body() dto: BulkAllocationDto) {
    const data = await this.allocationsService.bulkCreate(dto);
    return {
      success: true,
      message: 'Bulk allocations processed',
      data,
    };
  }

  // Get All Allocations
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get()
  async findAll(@Query() query: GetAllocationsQueryDto) {
    const result = await this.allocationsService.findAll(query);
    return {
      success: true,
      data: result.data,
      pagination: result.pagination,
    };
  }

  // Get Current Session Groups
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get('groups/current')
  getCurrentSessionGroups() {
    return this.allocationsService.getCurrentSessionGroups();
  }

  // Get Faculty Options
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get('faculty-options')
  async getFacultyOptions() {
    const data = await this.allocationsService.getFacultyOptions();
    return {
      success: true,
      data,
    };
  }

  // Get Current Section Allocations
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get('current/:sectionId')
  getCurrent(@Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.allocationsService.getCurrentSectionAllocations(sectionId);
  }

  // Get Section Allocation History
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get('history/:sectionId')
  getHistory(@Param('sectionId', ParseUUIDPipe) sectionId: string) {
    return this.allocationsService.getSectionAllocationHistory(sectionId);
  }

  // Get Allocation By ID
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.allocationsService.findOne(id);
    return { success: true, data };
  }

  // Update Allocation
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_UPDATE)
  @Patch(':id')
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
  @RequirePermission(PERMISSIONS.COURSE_ALLOCATION_DELETE)
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const result = await this.allocationsService.remove(id);
    return {
      success: true,
      message: result.message,
    };
  }
}
