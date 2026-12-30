import {
  IsArray,
  IsEnum,
  IsOptional,
  IsUUID,
  ValidateNested,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CourseResult } from '../../../generated/prisma/enums';

export class BatchResultChangeDto {
  @IsUUID('4')
  courseEnrollmentId!: string;

  @IsEnum(CourseResult)
  result!: CourseResult;
}

export class FinalizeBatchResultsDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchResultChangeDto)
  @ArrayMaxSize(1_000)
  changes?: BatchResultChangeDto[];
}
