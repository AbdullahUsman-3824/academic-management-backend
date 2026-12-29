import {
  IsOptional,
  IsInt,
  IsEnum,
  IsUUID,
  IsBooleanString,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ScholarshipStatus } from '../../../../generated/prisma/enums';

export class QueryScholarshipsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000)
  limit?: number = 20;

  @IsOptional()
  @IsUUID()
  studentId?: string;

  @IsOptional()
  @IsEnum(ScholarshipStatus)
  status?: ScholarshipStatus;

  @IsOptional()
  @IsBooleanString()
  @Type(() => Boolean)
  recurring?: boolean;
}
