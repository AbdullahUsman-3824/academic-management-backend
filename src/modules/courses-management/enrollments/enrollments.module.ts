import { Module } from '@nestjs/common';
import { CourseEnrollmentsController } from './controllers/enrollments.controller';
import { EnrollmentsService } from './services/enrollments.service';
import { DatabaseModule } from '../../../database/database.module';
import { SystemSettingsModule } from '../../system-settings/system-settings.module';

@Module({
  imports: [DatabaseModule, SystemSettingsModule],
  controllers: [CourseEnrollmentsController],
  providers: [EnrollmentsService],
  exports: [EnrollmentsService],
})
export class EnrollmentsModule {}
