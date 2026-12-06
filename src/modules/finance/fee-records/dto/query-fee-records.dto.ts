import {
  IsOptional,
  IsInt,
  IsEnum,
  IsUUID,
  IsString,
  IsDateString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FeeRecordStatus } from '../../../../generated/prisma/enums';

export class QueryFeeRecordsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;

  @IsOptional()
  @IsUUID()
  studentId?: string;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsUUID()
  semesterId?: string;

  @IsOptional()
  @IsEnum(FeeRecordStatus)
  status?: FeeRecordStatus;

  // Student name / registration number (same search semantics as the
  // student-management list).
  @IsOptional()
  @IsString()
  search?: string;

  /** Inclusive due-date window (YYYY-MM-DD) — both ends optional. */
  @IsOptional()
  @IsDateString()
  dueFrom?: string;

  @IsOptional()
  @IsDateString()
  dueTo?: string;
}
