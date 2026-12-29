import {
  IsOptional,
  IsString,
  IsInt,
  Min,
  IsIn,
  Max,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

export class QueryFacultyDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' || typeof value === 'number'
      ? parseInt(String(value), 10)
      : undefined,
  )
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number = 1;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' || typeof value === 'number'
      ? parseInt(String(value), 10)
      : undefined,
  )
  @IsInt()
  @Min(1)
  @Max(1_000)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  designation?: string;
}
