import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
  IsIn,
} from 'class-validator';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  username!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(12)
  password!: string;

  @IsUUID()
  roleId!: string;

  @IsString()
  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: string;
}
