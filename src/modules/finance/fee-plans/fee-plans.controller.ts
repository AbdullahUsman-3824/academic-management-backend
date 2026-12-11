import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { FeePlansService } from './fee-plans.service';
import { UpsertFeeStructureDto } from './dto/create-fee-plan.dto';

@Controller('finance/fee-plans')
@UseGuards(JwtAuthGuard)
export class FeePlansController {
  constructor(private readonly service: FeePlansService) {}

  // Get All Fee Plans
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_READ)
  @Get()
  async findAll() {
    const data = await this.service.listStructures();
    return { success: true, data };
  }

  // Get Fee Plan By Batch
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_READ)
  @Get('batch/:batchId')
  async findByBatch(@Param('batchId', ParseUUIDPipe) batchId: string) {
    const data = await this.service.getByBatch(batchId);
    return { success: true, data };
  }

  // Save Batch Fee Plan
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_UPDATE)
  @Put('batch/:batchId')
  async upsert(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: UpsertFeeStructureDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.upsert(batchId, dto, user.id);
    return { success: true, message: 'Fee structure saved', data };
  }
}
