import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * A challan for exactly `amount`, for a student who cannot pay the planned
 * installment. The rest of the fee moves to the other installments.
 */
export class IssueCustomVoucherDto {
  @IsUUID()
  studentFeeRecordId!: string;

  /** The installment to change; the earliest unpaid one when left out. */
  @IsOptional()
  @IsUUID()
  installmentId?: string;

  /** What the student pays with this challan, any late fine included. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9_999_999_999.99)
  amount!: number;

  @IsDateString()
  dueDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
