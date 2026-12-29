import { IsEmail, MaxLength } from 'class-validator';

export class FindByEmailDto {
  @IsEmail()
  @MaxLength(255)
  email!: string;
}
