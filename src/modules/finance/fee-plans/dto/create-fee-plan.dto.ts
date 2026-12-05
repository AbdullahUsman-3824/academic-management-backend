import {
  IsUUID,
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsEnum,
  Min,
  Max,
  IsArray,
  ValidateNested,
  IsDateString,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FeePlanStatus } from '../../../../generated/prisma/enums';

export class FeeComponentDto {
  @IsString()
  name!: string;

  @IsNumber()
  @Min(0)
  amount!: number;
}

export class CreateFeePlanDto {
  @IsUUID()
  batchId!: string;

  // Optional: when omitted the service resolves the active academic session.
  @IsOptional()
  @IsUUID()
  academicSessionId?: string;

  // Optional: when omitted the service resolves the batch's current semester.
  @IsOptional()
  @IsUUID()
  semesterId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsNumber()
  @Min(0)
  totalAmount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currency?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  installmentCount?: number;

  // Legacy/optional: due dates are set per semester by the finance portal
  // (SemesterDueDate), not on the degree-wide plan.
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  graceDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  dailyFineAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fineCap?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  components?: FeeComponentDto[];

  @IsOptional()
  @IsEnum(FeePlanStatus)
  status?: FeePlanStatus;
}
