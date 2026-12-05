import {
  IsUUID,
  IsOptional,
  IsNumber,
  IsEnum,
  IsString,
  IsDateString,
  Min,
  MaxLength,
} from 'class-validator';
import { PaymentMethod } from '../../../../generated/prisma/enums';

/**
 * Record a payment against a fee record — optionally tied to a specific challan
 * (voucher) and/or installment. Cash payments are auto-verified (applied to the
 * balance); bank / wallet / online payments start PENDING until reconciled.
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

  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionRef?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  bankName?: string;

  @IsDateString()
  paidAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}
