import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PERMISSIONS } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { SafeUser } from '../../common/types/user';
import { AnnouncementsService } from './announcements.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import {
  AnnouncementFeedDto,
  QueryAnnouncementsDto,
} from './dto/query-announcements.dto';
import { UpdateAnnouncementDto } from './dto/update-announcement.dto';

@Controller('announcements')
@UseGuards(JwtAuthGuard)
export class AnnouncementsController {
  constructor(private readonly service: AnnouncementsService) {}

  // Create Announcement
  @RequirePermissions(PERMISSIONS.ANNOUNCEMENT_CREATE)
  @Post()
  async create(
    @Body() dto: CreateAnnouncementDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.create(dto, user.id);
    return { success: true, message: 'Announcement published', data };
  }

  // Get All Announcements
  @RequirePermissions(PERMISSIONS.ANNOUNCEMENT_READ)
  @Get()
  async findAll(@Query() query: QueryAnnouncementsDto) {
    const result = await this.service.findAll(query);
    return { success: true, ...result };
  }

  // Get Announcement Feed For Current User
  @RequirePermissions(PERMISSIONS.ANNOUNCEMENT_SELF_READ)
  @Get('feed')
  async feed(
    @Query() query: AnnouncementFeedDto,
    @CurrentUser() user: SafeUser,
  ) {
    const result = await this.service.feed(user.roleId, query);
    return { success: true, ...result };
  }

  // Update Announcement
  @RequirePermissions(PERMISSIONS.ANNOUNCEMENT_UPDATE)
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAnnouncementDto,
  ) {
    const data = await this.service.update(id, dto);
    return { success: true, message: 'Announcement updated', data };
  }

  // Delete Announcement
  @RequirePermissions(PERMISSIONS.ANNOUNCEMENT_DELETE)
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.remove(id);
    return { success: true, message: 'Announcement deleted' };
  }
}
