import { IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

export class UpdatePasswordDto {
  @IsOptional()
  @IsUUID()
  targetUserId?: string;

  @IsOptional()
  @IsString()
  currentPassword?: string;

  @IsString()
  @MinLength(8)
  newPassword!: string;
}
