import { IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateAdminAccountDto {
  @IsString()
  @IsNotEmpty()
  currentPassword!: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  newUsername?: string;

  @IsOptional()
  @IsString()
  newPassword?: string;
}
