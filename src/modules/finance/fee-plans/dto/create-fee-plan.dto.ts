import {
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsEnum,
  Min,
  Max,
  IsArray,
  ArrayNotEmpty,
  ValidateNested,
  MaxLength,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  FeeComponentType,
  FeePlanStatus,
} from '../../../../generated/prisma/enums';

/**
 * One component of the batch's degree-wide structure. `code` is optional — a
 * stable code is derived from the name when omitted. Amounts must be positive.
 */
export class FeePlanComponentDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsString()
  @MaxLength(120)
  name!: string;

  @IsEnum(FeeComponentType)
  type!: FeeComponentType;

  @IsNumber()
  @Min(0.01)
  @Max(9_999_999_999.99)
  amount!: number;
}

/**
 * Replace a batch's fee structure. RECURRING components apply every semester;
 * ONE_TIME components are added only on the batch's first semester.
 */
export class UpsertFeeStructureDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => FeePlanComponentDto)
  @ArrayMaxSize(100)
  components!: FeePlanComponentDto[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  graceDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9_999_999_999.99)
  dailyFineAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9_999_999_999.99)
  fineCap?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  installmentCount?: number;

  @IsOptional()
  @IsEnum(FeePlanStatus)
  status?: FeePlanStatus;
}
