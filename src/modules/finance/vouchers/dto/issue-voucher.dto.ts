import {
  IsUUID,
  IsOptional,
  IsNumber,
  IsDateString,
  Min,
  Max,
} from 'class-validator';

/**
 * Issue a challan (fee voucher) for a student fee record — either the whole
 * outstanding balance or a specific installment. `dueDate` is the payment
 * deadline stored on this challan; once it passes the challan expires. The
 * bank account it prints comes from System Settings and cannot be sent here.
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
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  fineAmount?: number;
}
