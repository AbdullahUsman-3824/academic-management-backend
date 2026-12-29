import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Reversing takes verified money back, so it always needs a reason. */
export class ReversePaymentDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class PaymentActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
