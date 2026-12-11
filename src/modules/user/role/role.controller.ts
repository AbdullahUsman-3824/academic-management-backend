import { Controller, Get } from '@nestjs/common';
import { RoleService } from './role.service';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('roles')
export class RoleController {
  constructor(private readonly roleService: RoleService) {}

  // Get All Roles
  @RequirePermissions(PERMISSIONS.USER_READ)
  @Get()
  findAll() {
    return this.roleService.findAll();
  }
}
