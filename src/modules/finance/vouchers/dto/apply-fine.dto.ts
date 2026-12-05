import { IsOptional, IsNumber, IsString, Min, MaxLength } from 'class-validator';

/**
 * Apply a late fine to an (unpaid) challan. If `fineAmount` is omitted the fine
 * is auto-computed from the target installment/record due date + grace days +
 * daily fine + cap.
 */
export class ApplyFineDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  fineAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}
