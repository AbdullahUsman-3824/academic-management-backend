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
import { ScholarshipsService } from './scholarships.service';
import { GrantScholarshipDto } from './dto/grant-scholarship.dto';
import {
  ApproveScholarshipDto,
  RevokeScholarshipDto,
} from './dto/decide-scholarship.dto';
import { UpdateScholarshipDto } from './dto/update-scholarship.dto';
import { QueryScholarshipsDto } from './dto/query-scholarships.dto';

@Controller('finance/scholarships')
@UseGuards(JwtAuthGuard)
export class ScholarshipsController {
  constructor(private readonly service: ScholarshipsService) {}

  // Grant Scholarship
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_CREATE)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async grant(@Body() dto: GrantScholarshipDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.create(dto, user.id);
    return {
      success: true,
      message:
        data.status === 'ACTIVE'
          ? 'Scholarship granted'
          : 'Scholarship sent for approval',
      data,
    };
  }

  // Get All Scholarships
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_READ)
  @Get()
  async findAll(@Query() query: QueryScholarshipsDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get Student Current Fee
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_READ)
  @Get('current-fee')
  async currentFee(@Query('studentId', ParseUUIDPipe) studentId: string) {
    const data = await this.service.currentFee(studentId);
    return { success: true, data };
  }

  // Get Scholarship By ID
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Update Scholarship
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateScholarshipDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.update(id, dto, user.id);
    return { success: true, message: 'Scholarship updated', data };
  }

  // Approve Scholarship
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Post(':id/approve')
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveScholarshipDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.approve(id, dto.updatedAt, user.id);
    return { success: true, message: 'Scholarship approved', data };
  }

  // Reject Scholarship
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Post(':id/reject')
  async reject(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.reject(id, user.id);
    return { success: true, message: 'Scholarship rejected', data };
  }

  // Revoke Scholarship
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Post(':id/revoke')
  async revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeScholarshipDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.revoke(id, user.id, dto.reason);
    return {
      success: true,
      message: data.awaitingConfirmation
        ? 'Another person must confirm this revocation'
        : 'Scholarship revoked',
      data,
    };
  }

  // Keep Scholarship (turn down a revocation request)
  @RequirePermissions(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Post(':id/keep')
  async keep(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.keep(id, user.id);
    return { success: true, message: 'Scholarship kept', data };
  }
}
