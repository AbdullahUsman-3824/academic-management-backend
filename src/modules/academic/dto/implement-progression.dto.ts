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
  @IsInt() fromSemester!: number;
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
  adjustments?: ProgressionAdjustmentDto[];

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  excludedStudentIds?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExcludedGroupDto)
  excludedGroups?: ExcludedGroupDto[];

  /**
   * Admin-assigned target section per student. Students without an entry keep
   * the section of their latest academic record.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SectionAssignmentDto)
  sectionAssignments?: SectionAssignmentDto[];
}
