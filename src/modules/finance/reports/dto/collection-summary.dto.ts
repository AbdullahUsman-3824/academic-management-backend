import { IsOptional, IsDateString } from 'class-validator';

export class CollectionSummaryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
