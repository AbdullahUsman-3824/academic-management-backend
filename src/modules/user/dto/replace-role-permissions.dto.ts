import { ArrayUnique, IsArray, IsUUID, ArrayMaxSize } from 'class-validator';

export class ReplaceRolePermissionsDto {
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  @ArrayMaxSize(1_000)
  permissionIds!: string[];
}
