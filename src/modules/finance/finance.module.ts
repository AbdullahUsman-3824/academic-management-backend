import { Module } from '@nestjs/common';
import { FeePlansModule } from './fee-plans/fee-plans.module';
import { FeeRecordsModule } from './fee-records/fee-records.module';
import { ScholarshipsModule } from './scholarships/scholarships.module';
import { VouchersModule } from './vouchers/vouchers.module';
import { PaymentsModule } from './payments/payments.module';
import { StudentFeesModule } from './student-fees/student-fees.module';
import { ReportsModule } from './reports/reports.module';
import { AuditLogModule } from './audit-log/audit-log.module';

/**
 * Finance domain module. Wires fee-plans (fixed fee per batch + copy),
 * fee-records (bulk assignment with snapshots + installment split),
 * scholarships (admin-granted recurring discounts), vouchers (challans: issue
 * with a due date, reissue, late fine, printable challan) and payments
 * (record/verify/reject/reverse with balance settlement), reports, and the
 * audit log of all of it.
 */
@Module({
  imports: [
    FeePlansModule,
    FeeRecordsModule,
    ScholarshipsModule,
    VouchersModule,
    PaymentsModule,
    StudentFeesModule,
    ReportsModule,
    AuditLogModule,
  ],
  exports: [
    FeePlansModule,
    FeeRecordsModule,
    ScholarshipsModule,
    VouchersModule,
    PaymentsModule,
    StudentFeesModule,
    ReportsModule,
  ],
})
export class FinanceModule {}
