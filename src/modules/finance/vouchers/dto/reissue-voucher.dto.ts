import {
  IsOptional,
  IsString,
  IsNumber,
  IsBoolean,
  IsDateString,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Reissue a challan after it expired (or was cancelled): a brand-new voucherNo,
 * a fresh due date supplied by finance, an optional late fine, and a reissue
 * chain back to the original. A PAID voucher cannot be reissued.
 */
export class ReissueVoucherDto {
  /** New payment deadline for the reissued challan. */
  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsBoolean()
  includeFine?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fineAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentChannel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  bankName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  bankBranch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  iban?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
