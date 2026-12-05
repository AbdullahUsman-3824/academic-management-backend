import { Module } from '@nestjs/common';
import { FeePlansModule } from './fee-plans/fee-plans.module';
import { FeeRecordsModule } from './fee-records/fee-records.module';
import { DueDatesModule } from './due-dates/due-dates.module';
import { ScholarshipsModule } from './scholarships/scholarships.module';
import { VouchersModule } from './vouchers/vouchers.module';
import { PaymentsModule } from './payments/payments.module';
import { StudentFeesModule } from './student-fees/student-fees.module';
import { ReportsModule } from './reports/reports.module';

/**
 * Finance domain module. Wires fee-plans (fixed fee per batch + copy),
 * fee-records (bulk assignment with snapshots + installment split),
 * scholarships (admin-granted recurring discounts), vouchers (challans: issue,
 * validity window, reissue, late fine, printable challan) and payments
 * (record/verify/reject/reverse with balance settlement). Later phase adds
 * reports.
 */
@Module({
  imports: [
    FeePlansModule,
    FeeRecordsModule,
    DueDatesModule,
    ScholarshipsModule,
    VouchersModule,
    PaymentsModule,
    StudentFeesModule,
    ReportsModule,
  ],
  exports: [
    FeePlansModule,
    FeeRecordsModule,
    DueDatesModule,
    ScholarshipsModule,
    VouchersModule,
    PaymentsModule,
    StudentFeesModule,
    ReportsModule,
  ],
})
export class FinanceModule {}
