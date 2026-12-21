import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { ReportsService } from './reports.service';
import { CollectionsReportDto } from './dto/collections-report.dto';
import { CollectionSummaryDto } from './dto/collection-summary.dto';

/**
 * Finance analytics. Read-only; guarded by `fee_report:read` (held by finance
 * and admin). The frontend renders these as the finance dashboard / reports and
 * the admin's finance-reports view.
 */
@Controller('finance/reports')
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  // Get Finance Dashboard
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('dashboard')
  async dashboard() {
    const data = await this.service.dashboard();
    return { success: true, data };
  }

  // Get Collection Summary
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('collection-summary')
  async collectionSummary(@Query() query: CollectionSummaryDto) {
    const data = await this.service.collectionSummary(query.from, query.to);
    return { success: true, data };
  }

  // Get Verified Payments in a Date Range
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('collections')
  async collections(@Query() query: CollectionsReportDto) {
    const data = await this.service.collections(query.from, query.to);
    return { success: true, data };
  }

  // Get Fee Status Per Student and Semester
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('fee-status')
  async feeStatus() {
    const data = await this.service.feeStatus();
    return { success: true, data };
  }

  // Get Dues Aging Report
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('dues-aging')
  async duesAging() {
    const data = await this.service.duesAging();
    return { success: true, data };
  }

  // Get Fee Defaulters
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('defaulters')
  async defaulters() {
    const data = await this.service.defaulters();
    return { success: true, data };
  }

  // Get Collection By Batch
  @RequirePermissions(PERMISSIONS.FEE_REPORT_READ)
  @Get('by-batch')
  async byBatch() {
    const data = await this.service.byBatch();
    return { success: true, data };
  }
}
