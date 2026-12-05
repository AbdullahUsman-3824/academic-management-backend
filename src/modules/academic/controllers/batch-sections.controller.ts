import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  Patch,
} from '@nestjs/common';
import { SectionService } from '../services/section.service';
import {
  CreateSectionDto,
  UpdateSectionDto,
  MoveStudentsSectionDto,
} from '../dto/section.dto';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics/batches/:batchId/sections')
export class SectionController {
  constructor(private readonly sectionService: SectionService) {}

  // Create Section
  @RequirePermission(PERMISSIONS.SECTION_CREATE)
  @Post()
  create(
    @Body() dto: CreateSectionDto,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.sectionService.createSection(dto, batchId);
  }

  // Get All Sections
  @RequirePermission(PERMISSIONS.SECTION_READ)
  @Get()
  findAll(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.sectionService.listSections(batchId);
  }

  // Update Section
  @RequirePermission(PERMISSIONS.SECTION_UPDATE)
  @Patch(':sectionId')
  update(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: UpdateSectionDto,
  ) {
    return this.sectionService.updateSection(batchId, sectionId, dto);
  }

  // Delete Section
  @RequirePermission(PERMISSIONS.SECTION_DELETE)
  @Delete(':sectionId')
  deleteSection(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
  ) {
    return this.sectionService.deleteSection(batchId, sectionId);
  }

  // Move Students Between Sections
  @RequirePermission(PERMISSIONS.SECTION_UPDATE)
  @Post('move-students')
  moveStudents(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: MoveStudentsSectionDto,
  ) {
    return this.sectionService.moveStudents(batchId, dto);
  }
}
