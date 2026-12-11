import { Controller, Get } from '@nestjs/common';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { AdminDashboardService } from '../services/admin-dashboard.service';

@Controller('dashboard')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  // Get Admin Dashboard
  @Get('admin')
  @RequirePermissions(
    PERMISSIONS.STUDENT_READ,
    PERMISSIONS.FACULTY_READ,
    PERMISSIONS.ACADEMIC_YEAR_READ,
    PERMISSIONS.ACADEMIC_SESSION_READ,
    PERMISSIONS.BATCH_READ,
    PERMISSIONS.RESULT_READ,
  )
  getAdminOverview() {
    return this.dashboard.getOverview();
  }
}
