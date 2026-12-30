import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsUUID,
  Min,
  ValidateNested,
  IsOptional,
  ArrayMaxSize,
  Max,
} from 'class-validator';

export class CurriculumCourseDto {
  @IsUUID()
  courseId!: string;

  @IsInt()
  @Min(1)
  @Max(1_000)
  displayOrder!: number;
}

export class CurriculumSemesterDto {
  @IsUUID()
  semesterId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CurriculumCourseDto)
  @ArrayMaxSize(1_000)
  courses!: CurriculumCourseDto[];
}

export class SaveCurriculumDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CurriculumSemesterDto)
  @ArrayMaxSize(1_000)
  semesters!: CurriculumSemesterDto[];
}

export class CopyCurriculumPreviewQueryDto {
  @IsUUID()
  sourceBatchId!: string;

  @IsUUID()
  @IsOptional()
  semesterId?: string;
}
