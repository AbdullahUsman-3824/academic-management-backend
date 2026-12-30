import {
  IsString,
  IsUUID,
  IsNumber,
  IsOptional,
  IsArray,
  ValidateNested,
  Min,
  ArrayMaxSize,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class MarkEntryDto {
  @IsUUID()
  studentId!: string;

  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(1_000)
  marksObtained!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class BulkMarkEntryDto {
  @IsUUID()
  assessmentId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MarkEntryDto)
  @ArrayMaxSize(1_000)
  marks!: MarkEntryDto[];
}

export class UpdateStudentMarkDto {
  @IsNumber()
  @Type(() => Number)
  @Min(0)
  @Max(1_000)
  marksObtained!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}
