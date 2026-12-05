import {
  IsOptional,
  IsInt,
  IsEnum,
  IsUUID,
  IsBooleanString,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ScholarshipStatus } from '../../../../generated/prisma/enums';

export class QueryScholarshipsDto {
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
  @IsEnum(ScholarshipStatus)
  status?: ScholarshipStatus;

  @IsOptional()
  @IsBooleanString()
  @Type(() => Boolean)
  recurring?: boolean;
}
