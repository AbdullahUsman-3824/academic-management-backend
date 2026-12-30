import {
  Controller,
  Get,
  Post,
  Body,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { AcademicProgressionService } from '../services/academic-progression.service';
import { ImplementProgressionDto } from '../dto/implement-progression.dto';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics/progression')
export class AcademicProgressionController {
  constructor(
    private readonly progressionService: AcademicProgressionService,
  ) {}

  // Preview Academic Progression
  @Get('preview')
  @RequirePermissions(PERMISSIONS.STUDENT_ACADEMIC_RECORD_UPDATE)
  getPreview(
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId?: string,
  ) {
    return this.progressionService.getPreview(academicSessionId);
  }

  // Implement Academic Progression
  @Post('implement')
  @RequirePermissions(
    PERMISSIONS.STUDENT_ACADEMIC_RECORD_CREATE,
    PERMISSIONS.STUDENT_ACADEMIC_RECORD_UPDATE,
  )
  implement(@Body() dto: ImplementProgressionDto) {
    return this.progressionService.implement(dto);
  }
}
