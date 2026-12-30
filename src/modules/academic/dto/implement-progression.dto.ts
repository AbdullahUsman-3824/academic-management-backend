// dto/implement-progression.dto.ts
import {
  IsUUID,
  IsOptional,
  IsArray,
  ValidateNested,
  IsInt,
  Min,
  Max,
  ArrayMinSize,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';

class ProgressionAdjustmentDto {
  @IsUUID()
  studentId!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  targetSemester!: number;
}

class ExcludedGroupDto {
  @IsUUID() batchId!: string;
  
  @Max(20)
  @IsInt() fromSemester!: number;

  @Max(20)
  @IsInt() toSemester!: number;
}

class SectionAssignmentDto {
  @IsUUID()
  studentId!: string;

  @IsUUID()
  targetSectionId!: string;
}

export class ImplementProgressionDto {
  @IsUUID()
  academicSessionId!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProgressionAdjustmentDto)
  @ArrayMinSize(0)
  @ArrayMaxSize(1_000)
  adjustments?: ProgressionAdjustmentDto[];

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  @ArrayMaxSize(1_000)
  excludedStudentIds?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExcludedGroupDto)
  @ArrayMaxSize(1_000)
  excludedGroups?: ExcludedGroupDto[];

  /**
   * Admin-assigned target section per student. Students without an entry keep
   * the section of their latest academic record.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SectionAssignmentDto)
  @ArrayMaxSize(1_000)
  sectionAssignments?: SectionAssignmentDto[];
}
