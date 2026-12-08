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
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { AcademicSessionStatus } from '../../../generated/prisma/enums';
import { UpdateAcademicSessionDto } from '../dto/academic-session.dto';

@Controller('academics/sessions')
export class AcademicSessionController {
  constructor(private readonly sessionService: AcademicSessionsService) {}

  // Get All Academic Sessions
  @Get()
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_READ)
  findAllSessions(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.findAll({ status, academicYearId });
  }

  // List Sessions For Selection
  @Get('list')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_READ)
  listForSelect(
    @Query('academicYearId', new ParseUUIDPipe({ optional: true }))
    academicYearId?: string,
    @Query('status') status?: AcademicSessionStatus,
  ) {
    return this.sessionService.listForSelect({ academicYearId, status });
  }

  // Get the ACTIVE Academic Session (operational context for other modules)
  @Get('active')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_READ)
  findActiveSession() {
    return this.sessionService.findActive();
  }

  // Get Academic Session By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_READ)
  findOneSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.findOne(id);
  }

  // Update Academic Session
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  updateSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcademicSessionDto,
  ) {
    return this.sessionService.update(id, dto);
  }

  // Activate Academic Session
  @Post(':id/activate')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  activateSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.activate(id);
  }

  // Complete Academic Session
  @Post(':id/complete')
  @RequirePermissions(PERMISSIONS.ACADEMIC_SESSION_UPDATE)
  completeSession(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionService.complete(id);
  }
}
