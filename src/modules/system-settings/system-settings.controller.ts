import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../common/constants/permissions';
import type { SafeUser } from '../../common/types/user';
import { BulkUpdateSettingsDto, UpdateSettingDto } from './dto/update-setting.dto';
import { SystemSettingsService } from './system-settings.service';
import { PrismaService } from '../../database/prisma.service';
import { ForbiddenException } from '@nestjs/common';
import { ROLES } from '../../common/constants/roles';
import { settingDefinition } from './settings.registry';
import { Public } from '../../common/decorators/public.decorator';

@Controller('system-settings')
export class SystemSettingsController {
  constructor(private readonly settings: SystemSettingsService, private readonly prisma: PrismaService) {}

  // Get All System Settings
  @Get()
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_READ)
  async list(@CurrentUser() user: SafeUser) {
    const admin = await this.prisma.role.findUnique({ where: { id: user.roleId }, select: { name: true } });
    return this.settings.list(undefined, admin?.name === ROLES.ADMIN);
  }

  // Get System Settings Audit Logs
  @Get('audit-logs')
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_READ)
  async auditLogs(@CurrentUser() user: SafeUser) { await this.assertAdmin(user); return this.settings.auditLogs(); }

  // Get System Setting By Key
  @Get(':key')
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_READ)
  async get(@Param('key') key: string, @CurrentUser() user: SafeUser) {
    if (settingDefinition(key)?.secret) {
      await this.assertAdmin(user);
      return this.settings.getAdminValue(key);
    }
    return this.settings.getPublic(key);
  }

  // Bulk Update System Settings
  @Patch('bulk')
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_UPDATE)
  async bulk(@Body() dto: BulkUpdateSettingsDto, @CurrentUser() user: SafeUser) {
    await this.assertAdmin(user);
    return this.settings.bulkUpdate(dto.settings, user.id);
  }

  // Update System Setting
  @Patch(':key')
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_UPDATE)
  async update(@Param('key') key: string, @Body() dto: UpdateSettingDto, @CurrentUser() user: SafeUser) {
    await this.assertAdmin(user);
    return this.settings.update(key, dto.value, user.id);
  }

  // Get Public Institution Settings
  @Get('public/institution')
  @Public()
  institutionConfig() { return this.settings.getInstitutionConfig(); }

  // Get System Settings By Category
  @Get('category/:category')
  @RequirePermissions(PERMISSIONS.SYSTEM_SETTINGS_READ)
  async listCategory(@Param('category') category: string, @CurrentUser() user: SafeUser) {
    const admin = await this.prisma.role.findUnique({ where: { id: user.roleId }, select: { name: true } });
    return this.settings.list(category, admin?.name === ROLES.ADMIN);
  }

  private async assertAdmin(user: SafeUser) {
    const role = await this.prisma.role.findUnique({ where: { id: user.roleId }, select: { name: true } });
    if (role?.name !== ROLES.ADMIN) throw new ForbiddenException('System Settings are restricted to administrators');
  }
}
