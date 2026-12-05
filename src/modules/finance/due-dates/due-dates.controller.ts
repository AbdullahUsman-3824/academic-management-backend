import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { DueDatesService } from './due-dates.service';
import { SetSemesterDueDateDto } from './dto/set-semester-due-date.dto';

@Controller('finance/semester-due-dates')
@UseGuards(JwtAuthGuard)
export class DueDatesController {
  constructor(private readonly service: DueDatesService) {}

  // Semesters of a batch with their finance-set payment due dates
  @RequirePermissions(PERMISSIONS.SEMESTER_DUE_DATE_READ)
  @Get()
  async list(@Query('batchId') batchId: string) {
    return this.service.listForBatch(batchId);
  }

  // Set / update the due date for one semester
  @RequirePermissions(PERMISSIONS.SEMESTER_DUE_DATE_UPDATE)
  @Put()
  async set(@Body() dto: SetSemesterDueDateDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.set(dto, user.id);
    return { success: true, message: 'Semester due date saved', data };
  }
}
