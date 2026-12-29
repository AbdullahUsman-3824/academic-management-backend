import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsInt,
  IsUUID,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { BatchStatus } from '../../../generated/prisma/enums';
import { PartialType } from '@nestjs/mapped-types';

export class CreateBatchDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsUUID()
  @IsNotEmpty()
  entryYearId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  programDuration?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000)
  sectionCapacity?: number;
}

export class UpdateBatchDto extends PartialType(CreateBatchDto) {
  @IsString()
  @IsOptional()
  @IsEnum(BatchStatus)
  @MaxLength(100)
  status?: BatchStatus;
}
