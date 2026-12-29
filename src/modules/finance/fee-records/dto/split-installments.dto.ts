import {
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  Min,
  ArrayMaxSize,
  Max,
} from 'class-validator';

/**
 * Split a student's outstanding fee into installments. A student can only
 * promise two or three parts — never one more or fewer. Amounts may be given
 * explicitly (they must add up to the outstanding fee) or omitted, in which
 * case the fee is divided evenly and the last installment absorbs the
 * remainder so the whole amount is always covered.
 */
export class SplitInstallmentsDto {
  @IsIn([2, 3])
  count!: number;

  @IsOptional()
  @IsArray()
  @IsNumber({ maxDecimalPlaces: 2 }, { each: true })
  @Min(0, { each: true })
  @Max(9_999_999_999.99, { each: true })
  @ArrayMaxSize(3)
  amounts?: number[];
}
