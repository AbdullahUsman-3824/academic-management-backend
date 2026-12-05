import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { FeePlansService } from './fee-plans.service';
import { CreateFeePlanDto } from './dto/create-fee-plan.dto';
import { UpdateFeePlanDto } from './dto/update-fee-plan.dto';
import { CopyFeePlanDto } from './dto/copy-fee-plan.dto';
import { QueryFeePlansDto } from './dto/query-fee-plans.dto';

@Controller('finance/fee-plans')
@UseGuards(JwtAuthGuard)
export class FeePlansController {
  constructor(private readonly service: FeePlansService) {}

  // Create a fixed fee plan for a batch + session + semester (admin only)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_CREATE)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() dto: CreateFeePlanDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.create(dto, user.id);
    return { success: true, message: 'Fee plan created', data };
  }

  // Copy an existing plan to a new batch/session/semester (admin only)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_CREATE)
  @Post('copy')
  async copy(@Body() dto: CopyFeePlanDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.copy(dto, user.id);
    return { success: true, message: 'Fee plan copied', data };
  }

  // List fee plans (admin, finance)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_READ)
  @Get()
  async findAll(@Query() query: QueryFeePlansDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get one fee plan (admin, finance)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Update a fee plan (admin only)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_UPDATE)
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFeePlanDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.update(id, dto, user.id);
    return { success: true, message: 'Fee plan updated', data };
  }

  // Archive a fee plan (admin only)
  @RequirePermissions(PERMISSIONS.BATCH_FEE_PLAN_UPDATE)
  @Post(':id/archive')
  async archive(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.archive(id, user.id);
    return { success: true, message: 'Fee plan archived', data };
  }
}
