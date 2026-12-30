import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  IsEnum,
  IsOptional,
  Max,
} from 'class-validator';

export class ManualEnrollmentDto {
  @IsUUID('4')
  studentId!: string;

  @IsOptional()
  @IsUUID('4')
  studentAcademicRecordId?: string;

  @IsUUID('4')
  allocationId!: string;

  @IsEnum(['EXTRA', 'REAPPEAR'])
  enrollmentType!: 'EXTRA' | 'REAPPEAR';
}

export class DropEnrollmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class SyncEnrollmentsDto {
  @IsUUID('4')
  academicSessionId!: string;

  @IsUUID('4')
  sectionId!: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  @Max(12)
  semesterNumber!: number;
}

export interface EnrollmentResponseDto {
  id: string;
  studentAcademicRecordId: string;
  allocationId: string;
  attemptNumber: number;
  status: string;
  isExtra: boolean;
  enrolledAt: Date;
  droppedAt: Date | null;
  droppedReason: string | null;
}

export interface EnrollmentSyncSummaryDto {
  totalExpected: number;
  created: number;
  alreadyExisting: number;
  failed: number;
}
