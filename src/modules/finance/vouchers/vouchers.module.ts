import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { VoucherExpiryService } from '../common/voucher-expiry.service';
import { VouchersController } from './vouchers.controller';
import { VouchersService } from './vouchers.service';

@Module({
  imports: [DatabaseModule],
  controllers: [VouchersController],
  providers: [VouchersService, VoucherExpiryService],
  exports: [VouchersService],
})
export class VouchersModule {}
