import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { VouchersModule } from '../vouchers/vouchers.module';
import { FeeRecordsController } from './fee-records.controller';
import { FeeRecordsService } from './fee-records.service';

@Module({
  imports: [DatabaseModule, VouchersModule],
  controllers: [FeeRecordsController],
  providers: [FeeRecordsService],
  exports: [FeeRecordsService],
})
export class FeeRecordsModule {}
