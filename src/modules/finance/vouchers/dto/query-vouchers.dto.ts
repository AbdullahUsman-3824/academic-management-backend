import { IsOptional, IsInt, IsEnum, IsUUID, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { VoucherStatus } from '../../../../generated/prisma/enums';

export class QueryVouchersDto {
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

  /** Every challan belonging to one student, across their fee records. */
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @IsOptional()
  @IsUUID()
  installmentId?: string;

  @IsOptional()
  @IsEnum(VoucherStatus)
  status?: VoucherStatus;
}
