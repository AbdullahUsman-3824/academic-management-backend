import {
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsEnum,
  Min,
  Max,
  IsArray,
  ValidateNested,
  IsDateString,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FeePlanStatus } from '../../../../generated/prisma/enums';
import { FeeComponentDto } from './create-fee-plan.dto';

/**
 * Update a fee plan. The identity of a plan (batch + session + semester) is
 * immutable — to change those, create a new plan (or copy). Editing amounts
 * here never affects already-assigned StudentFeeRecords (they hold snapshots).
 */
export class UpdateFeePlanDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  totalAmount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  installmentCount?: number;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  graceDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  dailyFineAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fineCap?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  components?: FeeComponentDto[];

  @IsOptional()
  @IsEnum(FeePlanStatus)
  status?: FeePlanStatus;
}
