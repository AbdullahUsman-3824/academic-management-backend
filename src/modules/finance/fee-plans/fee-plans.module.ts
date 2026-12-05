import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { FeePlansController } from './fee-plans.controller';
import { FeePlansService } from './fee-plans.service';

@Module({
  imports: [DatabaseModule],
  controllers: [FeePlansController],
  providers: [FeePlansService],
  exports: [FeePlansService],
})
export class FeePlansModule {}
