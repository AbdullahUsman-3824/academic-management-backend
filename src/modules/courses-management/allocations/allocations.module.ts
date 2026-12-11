import { DatabaseModule } from '../../../database/database.module';
import { Module } from '@nestjs/common';
import { AllocationsController } from './controllers/allocations.controller';
import { AllocationsService } from './services/allocations.service';
import { EnrollmentsModule } from '../enrollments/enrollments.module';
import { SystemSettingsModule } from '../../system-settings/system-settings.module';

@Module({
  imports: [DatabaseModule, EnrollmentsModule, SystemSettingsModule],
  controllers: [AllocationsController],
  providers: [AllocationsService],
  exports: [AllocationsService],
})
export class AllocationsModule {}
