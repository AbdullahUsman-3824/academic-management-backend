import {
  IsUUID,
  IsOptional,
  IsNumber,
  IsEnum,
  IsString,
  IsUrl,
  IsDateString,
  Min,
  MaxLength,
  Max,
} from 'class-validator';
import { PaymentMethod } from '../../../../generated/prisma/enums';

/**
 * Record a payment against a fee record — optionally tied to a specific challan
 * (voucher) and/or installment. Every payment starts PENDING and reaches the
 * balance only when someone other than the recorder verifies it.
 */
export class RecordPaymentDto {
  @IsUUID()
  studentFeeRecordId!: string;

  @IsOptional()
  @IsUUID()
  voucherId?: string;

  @IsOptional()
  @IsUUID()
  installmentId?: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9_999_999_999.99)
  amount!: number;

  /**
   * Optional late fine the finance desk adds while recording this payment.
   * It is kept on the payment and charged (up to the plan's cap) only when a
   * second person verifies it; the payment itself may already cover it.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  fineAmount?: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  /** Required for every method except cash; one transfer is credited once. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionRef?: string;

  /** Unique per submitted form, so a double click records one payment. */
  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  bankName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  attachmentUrl?: string;

  @IsDateString()
  paidAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}
