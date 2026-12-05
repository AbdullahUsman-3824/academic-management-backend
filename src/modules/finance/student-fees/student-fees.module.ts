import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module';
import { StudentFeesController } from './student-fees.controller';
import { StudentFeesService } from './student-fees.service';

@Module({
  imports: [DatabaseModule],
  controllers: [StudentFeesController],
  providers: [StudentFeesService],
  exports: [StudentFeesService],
})
export class StudentFeesModule {}
