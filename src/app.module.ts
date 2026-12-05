import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { StudentsModule } from './modules/people/students/students.module';
import { FacultyModule } from './modules/people/faculty/faculty.module';
import { CoursesModule } from './modules/courses-management/courses/courses.module';
import { EnrollmentsModule } from './modules/courses-management/enrollments/enrollments.module';
import { AllocationsModule } from './modules/courses-management/allocations/allocations.module';
import { BatchCurriculumModule } from './modules/courses-management/batch-curriculum/batch-curriculum.module';
import { CategoriesModule } from './modules/assessments/categories/categories.module';
import { AssessmentsModule } from './modules/assessments/assessments/assessments.module';
import { MarksModule } from './modules/assessments/marks/marks.module';
import { GradeScalesModule } from './modules/assessments/grade-scales/grade-scales.module';
import { AcademicModule } from './modules/academic/academic.module';
import { ResultsModule } from './modules/courses-management/results/results.module';
import { FinanceModule } from './modules/finance/finance.module';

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
    CategoriesModule,
    AssessmentsModule,
    MarksModule,
    GradeScalesModule,
    AcademicModule,
    ResultsModule,
    FinanceModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Global guards run in registration order: authenticate first, then
    // enforce fine-grained permissions. Routes opt out of auth with @Public()
    // and opt into permission checks with @RequirePermission(...).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
