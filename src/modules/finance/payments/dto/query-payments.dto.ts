import { IsOptional, IsInt, IsEnum, IsUUID, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentStatus } from '../../../../generated/prisma/enums';

export class QueryPaymentsDto {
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
  studentFeeRecordId?: string;

  @IsOptional()
  @IsUUID()
  voucherId?: string;

  @IsOptional()
  @IsUUID()
  installmentId?: string;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;
}
