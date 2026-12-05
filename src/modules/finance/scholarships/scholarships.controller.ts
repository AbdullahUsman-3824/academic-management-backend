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
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { ScholarshipsService } from './scholarships.service';
import { GrantScholarshipDto } from './dto/grant-scholarship.dto';
import { UpdateScholarshipDto } from './dto/update-scholarship.dto';
import { QueryScholarshipsDto } from './dto/query-scholarships.dto';

@Controller('finance/scholarships')
@UseGuards(JwtAuthGuard)
export class ScholarshipsController {
  constructor(private readonly service: ScholarshipsService) {}

  // Grant a scholarship (admin only)
  @RequirePermission(PERMISSIONS.SCHOLARSHIP_CREATE)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async grant(
    @Body() dto: GrantScholarshipDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.create(dto, user.id);
    return { success: true, message: 'Scholarship granted', data };
  }

  // List scholarships (admin, finance)
  @RequirePermission(PERMISSIONS.SCHOLARSHIP_READ)
  @Get()
  async findAll(@Query() query: QueryScholarshipsDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get one scholarship (admin, finance)
  @RequirePermission(PERMISSIONS.SCHOLARSHIP_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Update a scholarship (admin only)
  @RequirePermission(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateScholarshipDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.update(id, dto, user.id);
    return { success: true, message: 'Scholarship updated', data };
  }

  // Revoke a scholarship (admin only)
  @RequirePermission(PERMISSIONS.SCHOLARSHIP_UPDATE)
  @Post(':id/revoke')
  async revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.revoke(id, user.id);
    return { success: true, message: 'Scholarship revoked', data };
  }
}
