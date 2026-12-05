import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserService } from './user.service';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../common/constants/permissions';

@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  // Create User (admin only)
  @RequirePermission(PERMISSIONS.USER_CREATE)
  @Post()
  create(@Body() dto: CreateUserDto) {
    return this.userService.create(dto);
  }

  // Get All Users (admin only)
  @RequirePermission(PERMISSIONS.USER_READ)
  @Get()
  findAll() {
    return this.userService.findAll();
  }

  // Get User By Email (admin only)
  @RequirePermission(PERMISSIONS.USER_READ)
  @Get('by-email')
  findByEmail(@Query('email') email: string) {
    return this.userService.findByEmail(email);
  }

  // Get User By ID (admin only — self profile is served by GET /auth/me)
  @RequirePermission(PERMISSIONS.USER_READ)
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.userService.findById(id);
  }

  // Update User (admin only)
  @RequirePermission(PERMISSIONS.USER_UPDATE)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.userService.update(id, dto);
  }

  // Deactivate User (admin only)
  @RequirePermission(PERMISSIONS.USER_UPDATE)
  @Patch(':id/deactivate')
  deactivate(@Param('id') id: string) {
    return this.userService.deactivate(id);
  }

  // Activate User (admin only)
  @RequirePermission(PERMISSIONS.USER_UPDATE)
  @Patch(':id/activate')
  activate(@Param('id') id: string) {
    return this.userService.activate(id);
  }
}
