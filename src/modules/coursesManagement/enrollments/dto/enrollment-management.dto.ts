import { Type } from 'class-transformer';
import {
  IsOptional,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ManualEnrollmentDto {
  @IsUUID('4')
  studentAcademicRecordId!: string;

  @IsUUID('4')
  allocationId!: string;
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
  semesterNumber!: number;
}

export class AvailableAllocationsQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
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

export interface AvailableAllocationResponseDto {
  id: string;
  course: {
    id: string;
    name: string;
    code: string;
    creditHours: number;
  };
  creditHours: number;
  faculty: {
    id: string;
    employeeNumber: string;
    name: string;
  };
  academicSession: { id: string; name: string };
  section: {
    id: string;
    name: string;
    batch: { id: string; name: string };
  };
  semesterNumber: number;
}

export interface AvailableAllocationsResponseDto {
  data: AvailableAllocationResponseDto[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface EnrollmentSyncSummaryDto {
  totalExpected: number;
  created: number;
  alreadyExisting: number;
  failed: number;
}
