import {
  IsUUID,
  IsOptional,
  IsString,
  IsNumber,
  IsDateString,
  Min,
  MaxLength,
  Max,
} from 'class-validator';

/**
 * Issue a challan (fee voucher) for a student fee record — either the whole
 * outstanding balance or a specific installment. `dueDate` is the payment
 * deadline stored on this challan; once it passes the challan expires.
 */
export class IssueVoucherDto {
  @IsUUID()
  studentFeeRecordId!: string;

  @IsOptional()
  @IsUUID()
  installmentId?: string;

  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9_999_999_999.99)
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
