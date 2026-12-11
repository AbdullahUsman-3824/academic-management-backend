import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { VoucherStatus } from '../../../generated/prisma/enums';
import { startOfInstitutionDay } from '../../system-settings/institution-config.util';

/**
 * Lazy challan expiry. There is deliberately no timer or cron: every API that
 * returns vouchers sweeps first, so the persisted status is current whenever
 * someone looks at it, and a longer quiet period costs nothing.
 *
 * A challan is overdue once its due date is before today's local midnight.
 * PAID / CANCELLED / REISSUED rows are terminal and never touched.
 */
@Injectable()
export class VoucherExpiryService {
  private readonly logger = new Logger(VoucherExpiryService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  // dueDate is date-only (@db.Date, read back at UTC midnight), so anchor
  // today's calendar date at UTC midnight to compare dates exactly in any
  // server timezone: due today is payable, due yesterday is expired.
  startOfToday(): Promise<Date> {
    return startOfInstitutionDay(this.prisma);
  }

  /**
   * Stop being payable once the due date has passed. Persisting the transition
   * keeps the student page, defaulters list and status filters in agreement.
   */
  async expireOverdueVouchers(): Promise<number> {
    const res = await this.prisma.feeVoucher.updateMany({
      where: {
        status: VoucherStatus.ISSUED,
        dueDate: { lt: await this.startOfToday() },
      },
      data: { status: VoucherStatus.EXPIRED },
    });
    if (res.count > 0) {
      this.logger.log(`Marked ${res.count} challan(s) expired`);
    }
    return res.count;
  }

  /** Read-time fallback for rows a concurrent sweep has not persisted yet. */
  effectiveStatus(
    v: { status: VoucherStatus; dueDate: Date },
    today: Date,
  ): VoucherStatus {
    return v.status === VoucherStatus.ISSUED &&
      v.dueDate.getTime() < today.getTime()
      ? VoucherStatus.EXPIRED
      : v.status;
  }
}
