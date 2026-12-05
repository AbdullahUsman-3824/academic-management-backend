import {
  IsUUID,
  IsOptional,
  IsString,
  IsNumber,
  IsDateString,
  Min,
  MaxLength,
} from 'class-validator';

/**
 * Issue a challan (fee voucher) for a student fee record — either the whole
 * outstanding balance or a specific installment. The validity window
 * [validFrom, validUntil] controls when the student can see it in their portal.
 */
export class IssueVoucherDto {
  @IsUUID()
  studentFeeRecordId!: string;

  @IsOptional()
  @IsUUID()
  installmentId?: string;

  @IsDateString()
  validFrom!: string;

  @IsDateString()
  validUntil!: string;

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
}
