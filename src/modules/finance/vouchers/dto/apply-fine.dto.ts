import {
  IsOptional,
  IsNumber,
  IsString,
  Min,
  MaxLength,
  Max,
} from 'class-validator';

/**
 * Set the late fine of an (unpaid) challan. If `fineAmount` is omitted, the late
 * days not charged yet are added (daily fine, grace days, cap). An amount below
 * the current fine becomes a waiver request and needs `remarks` as its reason.
 */
export class ApplyFineDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  fineAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

/** Names the amount being approved, so a changed request cannot slip through. */
export class DecideWaiverDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
  fineAmount!: number;
}
