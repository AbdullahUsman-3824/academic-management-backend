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

@Controller('academics/progression')
export class AcademicProgressionController {
  constructor(
    private readonly progressionService: AcademicProgressionService,
  ) {}

  // Preview Academic Progression
  @Get('preview')
  getPreview(
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId?: string,
  ) {
    return this.progressionService.getPreview(academicSessionId);
  }

  // Implement Academic Progression
  @Post('implement')
  implement(@Body() dto: ImplementProgressionDto) {
    return this.progressionService.implement(dto);
  }
}
