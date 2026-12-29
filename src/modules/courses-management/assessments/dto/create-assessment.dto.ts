import {
  IsString,
  IsUUID,
  IsNumber,
  IsOptional,
  IsDateString,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateAssessmentDto {
  @IsUUID()
  courseAllocationId: string;

  @IsUUID()
  assessmentCategoryId: string;

  @IsString()
  @MaxLength(200)
  title: string;

  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(1_000)
  totalMarks: number;

  @IsOptional()
  @IsDateString()
  assessmentDate?: string;
}

export class UpdateAssessmentDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(1_000)
  totalMarks?: number;

  @IsOptional()
  @IsDateString()
  assessmentDate?: string;
}

export class SubmitAssessmentDto {
  @IsUUID()
  assessmentId: string;
}
