import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { StudentFeesService } from './student-fees.service';

/**
 * Student-facing finance self-service. Every route requires `student:read_own`
 * and derives the student from the authenticated user — there is no id
 * parameter a student could use to read someone else's fees (no IDOR).
 */
@Controller('finance/me')
@UseGuards(JwtAuthGuard)
export class StudentFeesController {
  constructor(private readonly service: StudentFeesService) {}

  // Get My Fee Status
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('fee-status')
  async feeStatus(@CurrentUser() user: SafeUser) {
    const data = await this.service.getFeeStatus(user.id);
    return { success: true, data };
  }

  // Get My Active Voucher
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('active-voucher')
  async activeVoucher(@CurrentUser() user: SafeUser) {
    const data = await this.service.getActiveVoucher(user.id);
    return { success: true, data };
  }

  // Get My Fee History
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('fee-history')
  async feeHistory(@CurrentUser() user: SafeUser) {
    const data = await this.service.getFeeHistory(user.id);
    return { success: true, data };
  }

  // Get My Vouchers
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('vouchers')
  async vouchers(@CurrentUser() user: SafeUser) {
    const data = await this.service.listMyVouchers(user.id);
    return { success: true, data };
  }

  // Get My Voucher By ID
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('vouchers/:id')
  async voucher(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.getMyVoucher(user.id, id);
    return { success: true, data };
  }

  // Print My Voucher
  @RequirePermissions(PERMISSIONS.STUDENT_SELF_READ)
  @Get('vouchers/:id/print')
  async print(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
  ) {
    const result = await this.service.printMyVoucher(user.id, id);
    if ('error' in result) {
      res.status(result.status).json({ success: false, message: result.error });
      return;
    }
    res.type('html').send(result.html);
  }
}
