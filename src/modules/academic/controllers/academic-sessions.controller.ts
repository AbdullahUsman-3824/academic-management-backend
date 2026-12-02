import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AcademicSessionsService } from '../services/academic-sessions.service';
import { AcademicSessionStatus } from '../../../generated/prisma/enums';
import { UpdateAcademicSessionDto } from '../dto/academic-session.dto';

@Controller('academics/sessions')
export class AcademicSessionController {
  constructor(private readonly sessionService: AcademicSessionsService) {}

  // Get All Academic Sessions
  @Get()
  findAllSessions(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.findAll({ status, academicYearId });
  }

  // List Sessions For Selection
  @Get('list')
  listForSelect(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.listForSelect({ academicYearId, status });
  }

  // Get Academic Session By ID
  @Get(':id')
  findOneSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.findOne(id);
  }

  // Update Academic Session
  @Patch(':id')
  updateSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcademicSessionDto,
  ) {
    return this.sessionService.update(id, dto);
  }

  // Activate Academic Session
  @Post(':id/activate')
  activateSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.activate(id);
  }

  // Complete Academic Session
  @Post(':id/complete')
  completeSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.complete(id);
  }
}
