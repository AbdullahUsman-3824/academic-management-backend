import {
  IsOptional,
  IsString,
  IsInt,
  Min,
  IsEnum,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CourseStatus } from '../enums/course-status.enum';

export class QueryCoursesDto {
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
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(CourseStatus)
  status?: CourseStatus;
}
