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
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import {
  CreateSectionDto,
  UpdateSectionDto,
  MoveStudentsSectionDto,
} from '../dto/section.dto';

@Controller('academics/batches/:batchId/sections')
export class SectionController {
  constructor(private readonly sectionService: SectionService) {}

  // Create Section
  @Post()
  @RequirePermissions(PERMISSIONS.SECTION_CREATE)
  create(
    @Body() dto: CreateSectionDto,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.sectionService.createSection(dto, batchId);
  }

  // Get All Sections
  @Get()
  @RequirePermissions(PERMISSIONS.SECTION_READ)
  findAll(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.sectionService.listSections(batchId);
  }

  // Update Section
  @Patch(':sectionId')
  @RequirePermissions(PERMISSIONS.SECTION_UPDATE)
  update(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: UpdateSectionDto,
  ) {
    return this.sectionService.updateSection(batchId, sectionId, dto);
  }

  // Delete Section
  @Delete(':sectionId')
  @RequirePermissions(PERMISSIONS.SECTION_DELETE)
  deleteSection(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
  ) {
    return this.sectionService.deleteSection(batchId, sectionId);
  }

  // Move Students Between Sections
  @Post('move-students')
  @RequirePermissions(PERMISSIONS.STUDENT_ACADEMIC_RECORD_UPDATE)
  moveStudents(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: MoveStudentsSectionDto,
  ) {
    return this.sectionService.moveStudents(batchId, dto);
  }
}
