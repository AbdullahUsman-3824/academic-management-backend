import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
  ArrayMaxSize,
  MaxLength,
} from 'class-validator';
import {
  ACADEMIC_BATCH_STATUSES,
  ACADEMIC_SESSION_STATUSES,
  ACADEMIC_YEAR_STATUSES,
} from '../constants/entity-definitions';

export class AcademicSessionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsISO8601()
  startDate!: string;

  @IsISO8601()
  endDate!: string;

  @IsIn(ACADEMIC_SESSION_STATUSES)
  status!: string;
}

export class AcademicBatchDto {
  @IsInt()
  @Min(1)
  @Max(12)
  currentSemester!: number;

  @IsIn(ACADEMIC_BATCH_STATUSES)
  status!: string;
}

export class AcademicYearDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsISO8601()
  startDate!: string;

  @IsISO8601()
  endDate!: string;

  @IsIn(ACADEMIC_YEAR_STATUSES)
  status!: string;

  @ValidateNested()
  @Type(() => AcademicBatchDto)
  batch!: AcademicBatchDto;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AcademicSessionDto)
  @ArrayMaxSize(100)
  sessions!: AcademicSessionDto[];
}
