import { IsOptional, IsInt, IsEnum, IsUUID, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { FeePlanStatus } from '../../../../generated/prisma/enums';

export class QueryFeePlansDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsUUID()
  academicSessionId?: string;

  @IsOptional()
  @IsUUID()
  semesterId?: string;

  @IsOptional()
  @IsEnum(FeePlanStatus)
  status?: FeePlanStatus;
}
