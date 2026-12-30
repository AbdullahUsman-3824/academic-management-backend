import { IsDateString, IsOptional, IsString, MaxLength } from 'class-validator';

/** `updatedAt` of the scholarship as the approver saw it. */
export class ApproveScholarshipDto {
  @IsDateString()
  updatedAt!: string;
}

export class RevokeScholarshipDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
