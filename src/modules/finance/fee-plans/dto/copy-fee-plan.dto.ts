import {
  IsUUID,
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsArray,
  Min,
  Max,
  IsDateString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FeeComponentDto } from './create-fee-plan.dto';

/**
 * Copy an existing fee plan to a new batch + session + semester (the "Copy
 * Existing Structure" flow). Amounts/terms are copied and may be overridden
 * before saving. The source plan is never modified.
 */
export class CopyFeePlanDto {
  @IsUUID()
  sourcePlanId!: string;

  @IsUUID()
  batchId!: string;

  // Optional: when omitted the service resolves the target batch's active
  // session and current semester.
  @IsOptional()
  @IsUUID()
  academicSessionId?: string;

  @IsOptional()
  @IsUUID()
  semesterId?: string;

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

  /** Overrides the source plan's challan description rows when provided. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  components?: FeeComponentDto[];
}
