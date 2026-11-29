import { Module } from '@nestjs/common';
import { CourseEnrollmentsController } from './controllers/enrollments.controller';
import { EnrollmentsService } from './services/enrollments.service';
import { DatabaseModule } from '../../../database/database.module';
import { AdminGuard } from '../../../common/guards/admin.guard';

@Module({
  imports: [DatabaseModule],
  controllers: [CourseEnrollmentsController],
  providers: [EnrollmentsService, AdminGuard],
  exports: [EnrollmentsService],
})
export class EnrollmentsModule {}
