import { Allow, IsArray, IsNotEmpty, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class SettingEntryDto {
  @IsString() @IsNotEmpty() key!: string;
  @Allow()
  value!: unknown;
}

export class UpdateSettingDto extends SettingEntryDto {}

export class BulkUpdateSettingsDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => SettingEntryDto)
  settings!: SettingEntryDto[];
}
