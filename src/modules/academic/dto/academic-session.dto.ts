import {
  IsString,
  IsDateString,
  IsUUID,
  IsEnum,
  IsOptional,
  MaxLength,
} from 'class-validator';
import { AcademicSessionStatus } from '../../../generated/prisma/client';
import { PartialType } from '@nestjs/mapped-types';

export class CreateAcademicSessionDto {
  @IsUUID()
  academicYearId!: string;

  @IsString()
  @MaxLength(100)
  name!: string;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @IsOptional()
  @IsEnum(AcademicSessionStatus)
  status?: AcademicSessionStatus;
}

export class UpdateAcademicSessionDto extends PartialType(
  CreateAcademicSessionDto,
) {}
