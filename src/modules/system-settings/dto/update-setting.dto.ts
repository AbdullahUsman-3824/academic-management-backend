import {
  Allow,
  IsArray,
  IsNotEmpty,
  IsString,
  ValidateNested,
  ArrayMaxSize,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SettingEntryDto {
  @MaxLength(100)
  @IsString() @IsNotEmpty() key!: string;
  @Allow()
  value!: unknown;
}

export class UpdateSettingDto extends SettingEntryDto {}

export class BulkUpdateSettingsDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => SettingEntryDto)
  @ArrayMaxSize(100)
  settings!: SettingEntryDto[];
}
