import { Controller, Get } from '@nestjs/common';
import { RoleService } from './role.service';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('roles')
export class RoleController {
  constructor(private readonly roleService: RoleService) {}

  // List roles (admin only) — used by the user-management UI to resolve the
  // Finance role id without hardcoding it on the frontend.
  @RequirePermission(PERMISSIONS.USER_READ)
  @Get()
  findAll() {
    return this.roleService.findAll();
  }
}
