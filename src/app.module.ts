import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { StudentsModule } from './modules/people/students/students.module';
import { FacultyModule } from './modules/people/faculty/faculty.module';
import { CoursesModule } from './modules/courses-management/courses/courses.module';
import { EnrollmentsModule } from './modules/courses-management/enrollments/enrollments.module';
import { AllocationsModule } from './modules/courses-management/allocations/allocations.module';
import { BatchCurriculumModule } from './modules/courses-management/batch-curriculum/batch-curriculum.module';
import { AssessmentsModule } from './modules/courses-management/assessments/assessments.module';
import { AcademicModule } from './modules/academic/academic.module';
import { ResultsModule } from './modules/courses-management/results/results.module';
import { FinanceModule } from './modules/finance/finance.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { CsrfGuard } from './common/guards/csrf.guard';
import { SystemSettingsModule } from './modules/system-settings/system-settings.module';
import { AnnouncementsModule } from './modules/announcements/announcements.module';
import { InitializationModule } from './modules/initialization/initialization.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    UserModule,
    StudentsModule,
    FacultyModule,
    CoursesModule,
    EnrollmentsModule,
    AllocationsModule,
    BatchCurriculumModule,
    AssessmentsModule,
    AcademicModule,
    ResultsModule,
    FinanceModule,
    SystemSettingsModule,
    InitializationModule,
    AnnouncementsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
