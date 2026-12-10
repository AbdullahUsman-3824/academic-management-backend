import { Module } from '@nestjs/common';
import { AcademicController } from './controllers/academic.controller';
import { AcademicYearController } from './controllers/academic-years.controller';
import { AcademicSessionController } from './controllers/academic-sessions.controller';
import { AcademicBatchController } from './controllers/academic-batches.controller';
import { AcademicProgressionController } from './controllers/academic-progression.controller';
import { AcademicService } from './services/academic.service';
import { AcademicYearsService } from './services/academic-years.service';
import { AcademicSessionsService } from './services/academic-sessions.service';
import { BatchService } from './services/batch.service';
import { AcademicProgressionService } from './services/academic-progression.service';
import { SectionService } from './services/section.service';
import { StudentAcademicRecordService } from './services/student-academic-record.service';
import { SemesterService } from './services/semester.service';
import { DatabaseModule } from '../../database/database.module';
import { SectionController } from './controllers/batch-sections.controller';
import { AdminDashboardController } from './controllers/admin-dashboard.controller';
import { AdminDashboardService } from './services/admin-dashboard.service';
import { EnrollmentsModule } from '../courses-management/enrollments/enrollments.module';
import { SystemSettingsModule } from '../system-settings/system-settings.module';

@Module({
  imports: [DatabaseModule, EnrollmentsModule, SystemSettingsModule],
  controllers: [
    AcademicController,
    AcademicYearController,
    AcademicSessionController,
    AcademicBatchController,
    AcademicProgressionController,
    SectionController,
    AdminDashboardController,
  ],
  providers: [
    AcademicService,
    AcademicYearsService,
    AcademicSessionsService,
    BatchService,
    AcademicProgressionService,
    SectionService,
    StudentAcademicRecordService,
    SemesterService,
    AdminDashboardService,
  ],
  exports: [
    AcademicService,
    AcademicYearsService,
    AcademicSessionsService,
    BatchService,
    AcademicProgressionService,
    SectionService,
    StudentAcademicRecordService,
    SemesterService,
    AdminDashboardService,
  ],
})
export class AcademicModule {}
