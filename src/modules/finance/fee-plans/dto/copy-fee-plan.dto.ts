import {
  IsUUID,
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  Min,
  Max,
  IsDateString,
  MaxLength,
} from 'class-validator';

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
}
