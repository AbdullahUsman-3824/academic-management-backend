import { Module } from '@nestjs/common';

import { StudentsController } from './controllers/students.controller';
import { StudentsService } from './services/students.service';
import { DatabaseModule } from '../../../database/database.module';
import { UserModule } from '../../user/user.module';
import { AcademicModule } from '../../academic/academic.module';
import { EnrollmentsModule } from '../../courses-management/enrollments/enrollments.module';
import { SystemSettingsModule } from '../../system-settings/system-settings.module';

@Module({
  imports: [DatabaseModule, UserModule, AcademicModule, EnrollmentsModule, SystemSettingsModule],
  controllers: [StudentsController],
  providers: [StudentsService],
  exports: [StudentsService],
})
export class StudentsModule {}
