import {
  IsUUID,
  IsArray,
  IsOptional,
  IsBoolean,
  IsInt,
  Min,
  Max,
} from 'class-validator';

/**
 * Assign a batch fee plan to students. Provide either an explicit list of
 * student academic record IDs, or set `assignAllInBatch` to derive them from the
 * plan's batch + session + semester. Idempotent: students who already have a
 * record for this plan are skipped, never duplicated.
 */
export class AssignFeeDto {
  @IsUUID()
  feePlanId!: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  studentAcademicRecordIds?: string[];

  @IsOptional()
  @IsBoolean()
  assignAllInBatch?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  installmentCount?: number;
}
