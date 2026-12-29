import {
  IsUUID,
  IsString,
  IsOptional,
  IsNumber,
  IsEnum,
  IsBoolean,
  Min,
  MaxLength,
  Max,
} from 'class-validator';
import {
  ScholarshipType,
  ScholarshipScope,
} from '../../../../generated/prisma/enums';

/**
 * Grant a scholarship / discount to a student. When `recurring` (the default)
 * it waits for a second person's approval, then is auto-applied to every new fee assignment while active — matching the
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

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  value!: number;

  @IsOptional()
  @IsEnum(ScholarshipScope)
  scope?: ScholarshipScope;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  componentCode?: string;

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
  @IsString()
  @MaxLength(500)
  reason?: string;
}
