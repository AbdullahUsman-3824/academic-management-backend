import {
  IsUUID,
  IsString,
  IsOptional,
  IsNumber,
  IsEnum,
  IsBoolean,
  Min,
  MaxLength,
} from 'class-validator';
import {
  ScholarshipType,
  ScholarshipScope,
  ScholarshipStatus,
} from '../../../../generated/prisma/enums';

/**
 * Grant a scholarship / discount to a student. When `recurring` (the default)
 * it is auto-applied to every new fee assignment while active — matching the
 * rule that a scholarship applies every semester.
 */
export class GrantScholarshipDto {
  @IsUUID()
  studentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @IsEnum(ScholarshipType)
  type!: ScholarshipType;

  @IsNumber()
  @Min(0)
  value!: number;

  @IsOptional()
  @IsEnum(ScholarshipScope)
  scope?: ScholarshipScope;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  componentLabel?: string;

  @IsOptional()
  @IsBoolean()
  recurring?: boolean;

  @IsOptional()
  @IsUUID()
  effectiveFromSemesterId?: string;

  @IsOptional()
  @IsUUID()
  effectiveUntilSemesterId?: string;

  @IsOptional()
  @IsEnum(ScholarshipStatus)
  status?: ScholarshipStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
