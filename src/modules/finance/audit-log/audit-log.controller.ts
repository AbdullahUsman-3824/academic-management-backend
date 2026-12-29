import { Controller, Get, Query } from '@nestjs/common';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import type { SafeUser } from '../../../common/types/user';
import { AuditLogService } from './audit-log.service';
import { QueryAuditLogDto } from './query-audit-log.dto';

@Controller('finance/audit-log')
export class AuditLogController {
  constructor(private readonly service: AuditLogService) {}

  // Get Audit Log
  @RequirePermissions(PERMISSIONS.AUDIT_LOG_READ)
  @Get()
  async list(@Query() query: QueryAuditLogDto, @CurrentUser() user: SafeUser) {
    return { success: true, data: await this.service.list(query, user) };
  }
}
