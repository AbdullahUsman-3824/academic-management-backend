import { IsArray, IsEnum, IsOptional, IsUUID, ValidateNested } from 'class-validator';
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
  changes?: BatchResultChangeDto[];
}
