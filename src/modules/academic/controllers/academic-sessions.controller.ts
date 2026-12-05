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
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics/sessions')
export class AcademicSessionController {
  constructor(private readonly sessionService: AcademicSessionsService) {}

  // Get All Academic Sessions
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_READ)
  @Get()
  findAllSessions(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.findAll({ status, academicYearId });
  }

  // List Sessions For Selection
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_READ)
  @Get('list')
  listForSelect(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.listForSelect({ academicYearId, status });
  }

  // Get Academic Session By ID
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_READ)
  @Get(':id')
  findOneSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.findOne(id);
  }

  // Update Academic Session
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  @Patch(':id')
  updateSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcademicSessionDto,
  ) {
    return this.sessionService.update(id, dto);
  }

  // Activate Academic Session
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  @Post(':id/activate')
  activateSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.activate(id);
  }

  // Complete Academic Session
  @RequirePermission(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  @Post(':id/complete')
  completeSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.complete(id);
  }
}
