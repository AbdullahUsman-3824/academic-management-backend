import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { FeeRecordsController } from './fee-records.controller';
import { FeeRecordsService } from './fee-records.service';

@Module({
  imports: [DatabaseModule],
  controllers: [FeeRecordsController],
  providers: [FeeRecordsService],
  exports: [FeeRecordsService],
})
export class FeeRecordsModule {}
