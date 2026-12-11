import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { VoucherExpiryService } from '../common/voucher-expiry.service';
import { StudentFeesController } from './student-fees.controller';
import { StudentFeesService } from './student-fees.service';

@Module({
  imports: [DatabaseModule],
  controllers: [StudentFeesController],
  providers: [StudentFeesService, VoucherExpiryService],
  exports: [StudentFeesService],
})
export class StudentFeesModule {}
