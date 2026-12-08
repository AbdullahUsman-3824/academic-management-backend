import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { FeeRecordsService } from './fee-records.service';
import {
  AssignSessionDto,
  AssignmentPreviewDto,
} from './dto/assign-session.dto';
import { QueryFeeRecordsDto } from './dto/query-fee-records.dto';
import { SplitInstallmentsDto } from './dto/split-installments.dto';

@Controller('finance/fee-records')
@UseGuards(JwtAuthGuard)
export class FeeRecordsController {
  constructor(private readonly service: FeeRecordsService) {}

  // What assigning a session would do, before anything is written
  @RequirePermissions(PERMISSIONS.FEE_RECORD_READ)
  @Get('assignment-preview')
  async assignmentPreview(@Query() query: AssignmentPreviewDto) {
    const data = await this.service.previewSession(query.academicSessionId);
    return { success: true, data };
  }

  // Assign the session's fee to EVERY student of EVERY batch at once
  @RequirePermissions(PERMISSIONS.FEE_RECORD_CREATE)
  @Post('assign-session')
  @HttpCode(HttpStatus.CREATED)
  async assignSession(
    @Body() dto: AssignSessionDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.assignSession(dto, user.id);
    return { success: true, message: 'Fee assignment completed', data };
  }

  // List fee records (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_RECORD_READ)
  @Get()
  async findAll(@Query() query: QueryFeeRecordsDto) {
    const result = await this.service.findAll(query);
    return {
      success: true,
      data: result.data,
      meta: result.meta,
      summary: result.summary,
    };
  }

  // One student's full fee picture + projection of unassigned semesters
  @RequirePermissions(PERMISSIONS.FEE_RECORD_READ)
  @Get('students/:studentId/overview')
  async studentOverview(@Param('studentId', ParseUUIDPipe) studentId: string) {
    const data = await this.service.studentOverview(studentId);
    return { success: true, data };
  }

  // Get one fee record (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_RECORD_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Get installments for a fee record (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_RECORD_READ)
  @Get(':id/installments')
  async installments(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.getInstallments(id);
    return { success: true, data };
  }

  // Split the outstanding fee into 2 or 3 installments (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_INSTALLMENT_UPDATE)
  @Post(':id/installments')
  @HttpCode(HttpStatus.OK)
  async split(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SplitInstallmentsDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.split(id, dto, user.id);
    return { success: true, message: 'Installment plan saved', data };
  }
}
