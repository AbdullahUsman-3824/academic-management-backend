import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  MaxLength,
} from 'class-validator';
import { CourseEnrollmentStatus } from '../../../../generated/prisma/enums';

export class CourseEnrollmentListQueryDto {
  @IsUUID('4')
  academicSessionId!: string;

  @IsUUID('4')
  sectionId!: string;
}

export class EnrollmentRosterQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(['regular', 'extra', 'reappear'])
  enrollmentType?: 'regular' | 'extra' | 'reappear';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  @Max(100_000)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class StudentCourseEnrollmentsQueryDto {
  @IsOptional()
  @IsUUID('4')
  academicSessionId?: string;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  allSessions?: boolean;

  @IsOptional()
  @IsEnum(CourseEnrollmentStatus)
  status?: CourseEnrollmentStatus;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  @Max(100_000)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsIn(['courseName', 'enrolledAt'])
  sortBy?: 'courseName' | 'enrolledAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
