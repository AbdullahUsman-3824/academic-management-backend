import {
  IsOptional,
  IsString,
  IsNumber,
  IsDateString,
  MaxLength,
  Min,
  Max,
} from 'class-validator';

/**
 * Reissue a challan after it expired (or was cancelled): a brand-new voucherNo,
 * a fresh due date supplied by finance, the late fine accrued so far, and a
 * reissue chain back to the original. A PAID voucher cannot be reissued.
 */
export class ReissueVoucherDto {
  /** New payment deadline for the reissued challan. */
  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  fineAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
